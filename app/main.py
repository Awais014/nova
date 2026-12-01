import os, time, sqlite3, secrets, base64, re, logging
from contextlib import asynccontextmanager
from typing import Literal, Optional
from dotenv import load_dotenv

BASE = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
load_dotenv(os.path.join(BASE, ".env"))

from fastapi import FastAPI, Depends, HTTPException, Request, Query
from fastapi.responses import FileResponse, JSONResponse, HTMLResponse
from fastapi.security import HTTPBearer
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field, field_validator
import jwt
import stripe

from .db import get_db, init_db, audit
from .security import (hash_pw, verify_pw, DUMMY_HASH, check_password_policy, make_token, decode_token,
                       clean, EMAIL_RE, limiter)
from .guardrails import check_input
from . import assistant, payments

PROD = os.getenv("ENV") == "production"
def _admin_path():
    p = os.getenv("ADMIN_PATH")
    if p: return "/" + p.strip("/")
    if PROD: raise RuntimeError("Set ADMIN_PATH to a long random value in production")
    if not os.path.exists(".admin_path"):
        with open(".admin_path", "w") as f: f.write("/staff-" + secrets.token_urlsafe(12))
    return open(".admin_path").read().strip()

ADMIN_PATH = _admin_path()
ADMIN_HOST = os.getenv("ADMIN_HOST", "").lower()                       # e.g. admin.yourstore.com (recommended)
ADMIN_IPS = {i.strip() for i in os.getenv("ADMIN_ALLOWED_IPS", "").split(",") if i.strip()}
STATIC = os.path.join(BASE, "static")                                  # public: storefront + account only
ADMIN_STATIC = os.path.join(BASE, "admin_static")                      # private: never under /static

def admin_allowed(request: Request) -> bool:
    if ADMIN_HOST and request.headers.get("host", "").split(":")[0].lower() != ADMIN_HOST: return False
    if ADMIN_IPS and (request.client.host if request.client else "") not in ADMIN_IPS: return False
    return True
MAX_FAILED, LOCK_SECONDS = 5, 15 * 60
STAFF = ("admin", "support")

@asynccontextmanager
async def lifespan(app):
    init_db(hash_pw)
    if PROD:
        print("Admin panel is enabled.")
    else:
        print(f"Admin panel path: {ADMIN_PATH}" + (f" on host {ADMIN_HOST}" if ADMIN_HOST else ""))
    yield

app = FastAPI(title="NØVA API", lifespan=lifespan,
              docs_url=None if PROD else "/docs", redoc_url=None, openapi_url=None if PROD else "/openapi.json")
if os.getenv("ALLOWED_HOSTS"):
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=os.environ["ALLOWED_HOSTS"].split(","))

AUTH_PATHS = {"/api/auth/login", "/api/auth/signup", "/api/admin/login"}
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
       "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

@app.middleware("http")
async def security_layer(request: Request, call_next):
    ip = request.client.host if request.client else "?"
    path = request.url.path
    if (path == ADMIN_PATH or path.startswith(ADMIN_PATH + "/") or path.startswith("/api/admin/")) and not admin_allowed(request):
        return JSONResponse({"detail": "Not Found"}, 404)             # admin surface simply doesn't exist for the public
    cl = request.headers.get("content-length")
    limit = 3_000_000 if path.startswith("/api/admin/products/") and path.endswith("/images") else 1_000_000 if path == "/api/payments/stripe/webhook" else 65536
    if cl and cl.isdigit() and int(cl) > limit:
        return JSONResponse({"detail": "Request too large"}, 413)
    if path.startswith("/api/"):
        if path in AUTH_PATHS and not limiter.allow(f"auth:{ip}", 10, 60):
            return JSONResponse({"detail": "Too many attempts. Try again in a minute."}, 429)
        if not limiter.allow(f"all:{ip}", 150, 60):
            return JSONResponse({"detail": "Too many requests"}, 429)
    resp = await call_next(request)
    resp.headers.update({
        "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer", "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Cross-Origin-Opener-Policy": "same-origin"})
    if PROD: resp.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    if path.startswith("/api/") or path == ADMIN_PATH: resp.headers["Cache-Control"] = "no-store"
    if path == ADMIN_PATH: resp.headers["X-Robots-Tag"] = "noindex, nofollow"
    return resp

# ------------------------------------------------------------------ auth helpers
bearer = HTTPBearer(auto_error=False)
def ip_of(r: Request): return r.client.host if r.client else "?"

def user_dep(aud: str, roles: tuple = ()):
    def dep(creds=Depends(bearer), db=Depends(get_db)):
        if not creds: raise HTTPException(401, "Please sign in")
        try: payload = decode_token(creds.credentials, aud)
        except jwt.PyJWTError: raise HTTPException(401, "Session expired, please sign in again")
        u = db.execute("SELECT id,email,name,role,active,token_version FROM users WHERE id=?", (payload["sub"],)).fetchone()
        if not u or not u["active"] or u["token_version"] != payload["tv"] or u["role"] != payload["role"]:
            raise HTTPException(401, "Session expired, please sign in again")
        if roles and u["role"] not in roles: raise HTTPException(403, "You don't have access to this")
        return u
    return dep

store_user = user_dep("store")
staff_user = user_dep("admin", STAFF)
admin_only = user_dep("admin", ("admin",))

def public(u): return {"id": u["id"], "name": u["name"], "email": u["email"], "role": u["role"]}

# ------------------------------------------------------------------ schemas
class SignupIn(BaseModel):
    name: str = Field(max_length=60); email: str = Field(max_length=254); password: str = Field(max_length=128)
    @field_validator("name")
    def _n(cls, v):
        v = clean(v)
        if len(v) < 2: raise ValueError("Name is too short")
        return v
    @field_validator("email")
    def _e(cls, v):
        v = v.strip().lower()
        if not EMAIL_RE.match(v): raise ValueError("Enter a valid email")
        return v
    @field_validator("password")
    def _p(cls, v): check_password_policy(v); return v

class LoginIn(BaseModel):
    email: str = Field(max_length=254); password: str = Field(max_length=128)

class Item(BaseModel): variant_id: int; qty: int = Field(ge=1, le=10)
class OrderIn(BaseModel):
    items: list[Item] = Field(min_length=1, max_length=20); address: str = Field(min_length=8, max_length=300)
    payment_method: Literal["cod"]
    @field_validator("address")
    def _a(cls, v): return clean(v)

class TicketIn(BaseModel):
    subject: str = Field(min_length=3, max_length=120); message: str = Field(min_length=5, max_length=2000)
    order_id: Optional[int] = None
class ReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=2000); close: bool = False
class AssistIn(BaseModel):
    message: str = Field(max_length=2000); history: list[dict] = Field(default_factory=list, max_length=12)

class OrderPatch(BaseModel): status: Literal["pending_payment", "processing", "shipped", "delivered", "cancelled", "refunded"]
class TicketPatch(BaseModel):
    status: Optional[Literal["open", "answered", "closed"]] = None
    priority: Optional[Literal["low", "normal", "high"]] = None
    assignee_id: Optional[int] = None
class UserPatch(BaseModel):
    active: Optional[bool] = None; role: Optional[Literal["customer", "support", "admin"]] = None
HEX = r"^#[0-9a-fA-F]{6}$"
CATS = Literal["men", "women", "kids", "unisex"]
TYPES = Literal["sneakers", "running", "boots", "sandals", "formal", "casual", "sports"]
UPLOADS = os.getenv("UPLOAD_DIR", "uploads")
class ProductIn(BaseModel):
    name: str = Field(min_length=1, max_length=80); brand: str = Field("", max_length=40); tagline: str = Field("", max_length=120)
    description: str = Field("", max_length=1500); category: CATS = "unisex"; type: TYPES = "sneakers"; material: str = Field("", max_length=60)
    price_cents: int = Field(ge=0, le=10_000_000); old_price_cents: Optional[int] = Field(None, ge=0, le=10_000_000)
    badge: str = Field("", max_length=12); color: str = Field("#4aa8ff", pattern=HEX); active: bool = True
class ProductPatch(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=80); brand: Optional[str] = Field(None, max_length=40)
    tagline: Optional[str] = Field(None, max_length=120); description: Optional[str] = Field(None, max_length=1500)
    category: Optional[CATS] = None; type: Optional[TYPES] = None; material: Optional[str] = Field(None, max_length=60)
    price_cents: Optional[int] = Field(None, ge=0, le=10_000_000); old_price_cents: Optional[int] = Field(None, ge=0, le=10_000_000)
    badge: Optional[str] = Field(None, max_length=12); color: Optional[str] = Field(None, pattern=HEX); active: Optional[bool] = None
class VariantsIn(BaseModel):
    color_name: str = Field(min_length=1, max_length=30); color_hex: str = Field(pattern=HEX)
    sizes: list[str] = Field(min_length=1, max_length=30); stock: int = Field(0, ge=0, le=9999)
    @field_validator("sizes")
    def _s(cls, v):
        if not all(re.fullmatch(r"[0-9A-Za-z.\-/]{1,6}", x) for x in v): raise ValueError("Sizes must be short, e.g. 7, 7.5, M")
        return v
class StockIn(BaseModel): stock: int = Field(ge=0, le=9999)
class ImageIn(BaseModel): data: str = Field(max_length=2_500_000); color_name: Optional[str] = Field(None, max_length=30)

# ------------------------------------------------------------------ customer auth
def do_login(db, body: LoginIn, ip: str, aud: str):
    email = body.email.strip().lower()
    u = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    bad = HTTPException(401, "Incorrect email or password")
    if not u:
        verify_pw(body.password, DUMMY_HASH); audit(db, None, "login_fail", email, ip); db.commit(); raise bad
    if u["locked_until"] > time.time():
        audit(db, u["id"], "login_locked", "", ip); db.commit()
        raise HTTPException(423, "Account temporarily locked after too many attempts. Try again later.")
    if not verify_pw(body.password, u["pw_hash"]):
        failed = u["failed"] + 1
        lock = time.time() + LOCK_SECONDS if failed >= MAX_FAILED else 0
        db.execute("UPDATE users SET failed=?, locked_until=? WHERE id=?", (0 if lock else failed, lock, u["id"]))
        audit(db, u["id"], "login_fail", "", ip); db.commit(); raise bad
    if aud == "admin" and u["role"] not in STAFF:
        audit(db, u["id"], "admin_login_denied", "", ip); db.commit(); raise bad
    if not u["active"]: raise HTTPException(403, "This account has been disabled")
    db.execute("UPDATE users SET failed=0, locked_until=0 WHERE id=?", (u["id"],))
    audit(db, u["id"], f"login_ok_{aud}", "", ip); db.commit()
    return {"token": make_token(u, aud), "user": public(u)}

@app.post("/api/auth/signup", status_code=201)
def signup(body: SignupIn, request: Request, db=Depends(get_db)):
    try:
        cur = db.execute("INSERT INTO users(email,name,pw_hash,created) VALUES(?,?,?,?)",
                         (body.email, body.name, hash_pw(body.password), time.time()))
    except sqlite3.IntegrityError:
        raise HTTPException(409, "Unable to create an account with those details.")
    audit(db, cur.lastrowid, "signup", "", ip_of(request)); db.commit()
    return do_login(db, LoginIn(email=body.email, password=body.password), ip_of(request), "store")

@app.post("/api/auth/login")
def login(body: LoginIn, request: Request, db=Depends(get_db)):
    return do_login(db, body, ip_of(request), "store")

@app.get("/api/auth/me")
def me(u=Depends(store_user)): return public(u)

@app.post("/api/auth/logout")
def logout(u=Depends(store_user), db=Depends(get_db)):
    db.execute("UPDATE users SET token_version=token_version+1 WHERE id=?", (u["id"],)); db.commit()
    return {"ok": True}

# ------------------------------------------------------------------ shop
def restock(db, oid):
    for r in db.execute("SELECT variant_id,qty FROM order_items WHERE order_id=?", (oid,)).fetchall():
        db.execute("UPDATE variants SET stock=stock+? WHERE id=?", (r["qty"], r["variant_id"]))

def order_json(db, o):
    d = dict(o)
    d.pop("stripe_checkout_session_id", None)
    d.pop("stripe_payment_intent_id", None)
    d["items"] = [dict(i) for i in db.execute("SELECT product_id,name,color,size,qty,unit_cents FROM order_items WHERE order_id=?", (o["id"],))]
    return d

def release_pending_order(db, order_id: int, payment_status: str, audit_actor=None, ip=""):
    changed = db.execute(
        "UPDATE orders SET status='cancelled',payment_status=?,updated=? WHERE id=? AND status='pending_payment'",
        (payment_status, time.time(), order_id),
    ).rowcount
    if changed:
        restock(db, order_id)
        audit(db, audit_actor, "payment_order_cancelled", f"#{order_id} {payment_status}", ip)
        return True
    return False

def process_stripe_event(db, event):
    event_id = event.get("id")
    event_type = event.get("type")
    session = (event.get("data") or {}).get("object") or {}
    if not event_id:
        raise HTTPException(400, "Invalid payment event")

    db.execute("BEGIN IMMEDIATE")
    if db.execute("SELECT 1 FROM stripe_events WHERE id=?", (event_id,)).fetchone():
        db.commit()
        return
    db.execute("INSERT INTO stripe_events(id,received) VALUES(?,?)", (event_id, time.time()))

    if event_type in {
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
        "checkout.session.expired",
        "checkout.session.async_payment_failed",
    }:
        metadata = session.get("metadata") or {}
        order_id = metadata.get("order_id") or session.get("client_reference_id")
        try:
            order_id = int(order_id)
            user_id = int(metadata.get("user_id", ""))
        except (TypeError, ValueError):
            db.commit()
            return
        order = db.execute("SELECT * FROM orders WHERE id=? AND user_id=?", (order_id, user_id)).fetchone()
        if not order or order["payment_method"] != "card":
            db.commit()
            return
        session_id = session.get("id")
        if not session_id or session_id != order["stripe_checkout_session_id"]:
            db.commit()
            return

        if event_type in {"checkout.session.completed", "checkout.session.async_payment_succeeded"}:
            if session.get("payment_status") == "paid":
                if int(session.get("amount_total") or -1) != order["total_cents"] or session.get("currency") != "usd":
                    db.rollback()
                    raise HTTPException(400, "Payment amount or currency does not match the order")
                payment_intent = session.get("payment_intent")
                if isinstance(payment_intent, dict):
                    payment_intent = payment_intent.get("id")
                db.execute(
                    "UPDATE orders SET status='processing',payment_status='paid',stripe_payment_intent_id=?,updated=? "
                    "WHERE id=? AND status='pending_payment'",
                    (payment_intent, time.time(), order_id),
                )
                if db.execute("SELECT changes()").fetchone()[0]:
                    audit(db, None, "payment_succeeded", f"#{order_id}", "")
        elif order["status"] == "pending_payment":
            state = "expired" if event_type == "checkout.session.expired" else "failed"
            release_pending_order(db, order_id, state)
    elif event_type == "charge.refunded":
        payment_intent = session.get("payment_intent")
        if isinstance(payment_intent, dict):
            payment_intent = payment_intent.get("id")
        order = db.execute(
            "SELECT id,status,total_cents FROM orders WHERE stripe_payment_intent_id=? AND payment_method='card'",
            (payment_intent,),
        ).fetchone()
        refunded = int(session.get("amount_refunded") or 0)
        amount = int(session.get("amount") or 0)
        if order and amount > 0 and refunded >= amount:
            next_status = "cancelled" if order["status"] == "cancelled" else "refunded"
            db.execute(
                "UPDATE orders SET status=?,payment_status='refunded',updated=? WHERE id=?",
                (next_status, time.time(), order["id"]),
            )
            audit(db, None, "payment_refunded", f"#{order['id']}", "")

    db.commit()

def product_json(db, p):
    d = {k: p[k] for k in ("id", "name", "brand", "tagline", "description", "category", "type", "material", "price_cents", "old_price_cents", "badge", "color", "active")}
    d["images"] = [{"id": i["id"], "url": f"/media/{i['filename']}", "color": i["color_name"]}
                   for i in db.execute("SELECT id,filename,color_name FROM images WHERE product_id=? ORDER BY position,id", (p["id"],))]
    d["variants"] = [{"id": v["id"], "color": v["color_name"], "hex": v["color_hex"], "size": v["size"], "stock": v["stock"]}
                     for v in db.execute("SELECT * FROM variants WHERE product_id=? ORDER BY color_name, CAST(size AS REAL), size", (p["id"],))]
    d["total_stock"] = sum(v["stock"] for v in d["variants"])
    return d

@app.get("/api/products")
def products(db=Depends(get_db)):
    return [product_json(db, p) for p in db.execute("SELECT * FROM products WHERE active=1 ORDER BY id")]

@app.get("/media/{name}", include_in_schema=False)
def media(name: str, db=Depends(get_db)):
    row = db.execute("SELECT mime FROM images WHERE filename=?", (name,)).fetchone() if re.fullmatch(r"[0-9a-f]{32}\.(jpg|png|webp)", name) else None
    if not row: raise HTTPException(404, "Not found")
    return FileResponse(os.path.join(UPLOADS, name), media_type=row["mime"], headers={"Cache-Control": "public, max-age=31536000, immutable"})

@app.post("/api/orders", status_code=201)
def create_order(body: OrderIn, request: Request, u=Depends(store_user), db=Depends(get_db)):
    if not limiter.allow(f"order:{u['id']}", 10, 3600): raise HTTPException(429, "Too many orders, try later")
    want = {}
    for it in body.items: want[it.variant_id] = want.get(it.variant_id, 0) + it.qty
    if any(q > 10 for q in want.values()): raise HTTPException(400, "Maximum 10 pairs of one size per order")
    total, lines = 0, []
    try:
        db.execute("BEGIN IMMEDIATE")
        for vid, q in want.items():   # price and stock are always read from the DB, never from the client
            v = db.execute("SELECT v.*, p.name pname, p.price_cents, p.active FROM variants v JOIN products p ON p.id=v.product_id WHERE v.id=?", (vid,)).fetchone()
            if not v or not v["active"]: raise HTTPException(400, "An item in your cart is no longer available")
            if db.execute("UPDATE variants SET stock=stock-? WHERE id=? AND stock>=?", (q, vid, q)).rowcount == 0:
                raise HTTPException(409, f"Not enough stock for {v['pname']} ({v['color_name']}, size {v['size']})")
            total += v["price_cents"] * q; lines.append((v["product_id"], vid, v["pname"], v["color_name"], v["size"], q, v["price_cents"]))
        if total <= 0 or total > 99_999_999:
            raise HTTPException(400, "Order total is outside the supported payment range")
        now = time.time()
        oid = db.execute(
            "INSERT INTO orders(user_id,status,total_cents,address,created,updated,payment_method,payment_status) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (u["id"], "processing", total, body.address, now, now, "cod", "pending"),
        ).lastrowid
        db.executemany("INSERT INTO order_items(order_id,product_id,variant_id,name,color,size,qty,unit_cents) VALUES(?,?,?,?,?,?,?,?)",
                       [(oid, *l) for l in lines])
        audit(db, u["id"], "order_created", f"#{oid} {total}c cod", ip_of(request))
        db.commit()
    except Exception:
        db.rollback(); raise

    return {
        "id": oid,
        "total_cents": total,
        "status": "processing",
        "payment_method": "cod",
        "payment_status": "pending",
    }

@app.post("/api/payments/stripe/webhook")
async def stripe_webhook(request: Request, db=Depends(get_db)):
    payload = await request.body()
    if len(payload) > 1_000_000:
        raise HTTPException(413, "Webhook payload too large")
    try:
        event = payments.parse_webhook(payload, request.headers.get("stripe-signature"))
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc
    except (ValueError, stripe.SignatureVerificationError) as exc:
        raise HTTPException(400, "Invalid payment webhook signature") from exc
    process_stripe_event(db, event)
    return {"received": True}

@app.get("/api/orders")
def my_orders(u=Depends(store_user), db=Depends(get_db)):
    rows = db.execute("SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 50", (u["id"],)).fetchall()
    return [order_json(db, o) for o in rows]

@app.post("/api/orders/{oid}/cancel")
def cancel_order(oid: int, request: Request, u=Depends(store_user), db=Depends(get_db)):
    o = db.execute("SELECT * FROM orders WHERE id=? AND user_id=?", (oid, u["id"])).fetchone()   # ownership check
    if not o: raise HTTPException(404, "Order not found")
    if o["status"] == "pending_payment" and o["payment_method"] == "card":
        if not o["stripe_checkout_session_id"]:
            raise HTTPException(409, "Checkout is still being prepared. Try again shortly.")
        try:
            payments.expire_checkout_session(o["stripe_checkout_session_id"])
        except stripe.StripeError as exc:
            raise HTTPException(409, "This checkout can no longer be cancelled. Refresh your orders.") from exc
        db.execute("BEGIN IMMEDIATE")
        cancelled = release_pending_order(db, oid, "cancelled", u["id"], ip_of(request))
        current = db.execute("SELECT status FROM orders WHERE id=? AND user_id=?", (oid, u["id"])).fetchone()
        db.commit()
        if not cancelled and (not current or current["status"] != "cancelled"):
            raise HTTPException(409, "This order is no longer awaiting payment.")
        return {"ok": True}
    if o["status"] != "processing": raise HTTPException(409, "Only orders still processing can be cancelled. Contact support.")
    if o["payment_method"] == "card" and o["payment_status"] == "paid":
        raise HTTPException(409, "Paid card orders must be cancelled by support.")
    payment_status = "cancelled" if o["payment_method"] == "cod" and o["payment_status"] == "pending" else o["payment_status"]
    db.execute("BEGIN IMMEDIATE")
    changed = db.execute(
        "UPDATE orders SET status='cancelled',payment_status=?,updated=? WHERE id=? AND user_id=? AND status='processing'",
        (payment_status, time.time(), oid, u["id"]),
    ).rowcount
    if not changed:
        db.rollback()
        raise HTTPException(409, "This order is no longer eligible for cancellation.")
    restock(db, oid); audit(db, u["id"], "order_cancelled", f"#{oid}", ip_of(request)); db.commit()
    return {"ok": True}

# ------------------------------------------------------------------ customer support
def add_msg(db, tid, uid, role, body):
    db.execute("INSERT INTO ticket_messages(ticket_id,author_id,author_role,body,created) VALUES(?,?,?,?,?)",
               (tid, uid, role, body, time.time()))

def ticket_detail(db, t):
    d = dict(t)
    d["messages"] = [dict(m) for m in db.execute("SELECT author_role,body,created FROM ticket_messages WHERE ticket_id=? ORDER BY id", (t["id"],))]
    return d

def safe_text(text, label="message"):
    g = check_input(text, check_injection=False)   # blocks card numbers/CVV/secrets; injection filter is for the AI only
    if not g.ok and g.reason in ("card",): raise HTTPException(400, g.message)
    return clean(text)

def assistant_private_context(db, user):
    orders = []
    for row in db.execute(
        "SELECT id,status,total_cents,address,payment_method,payment_status FROM orders "
        "WHERE user_id=? ORDER BY created DESC,id DESC LIMIT 10",
        (user["id"],),
    ):
        order = dict(row)
        order["items"] = [dict(item) for item in db.execute(
            "SELECT name,color,size,qty FROM order_items WHERE order_id=? ORDER BY id",
            (order["id"],),
        )]
        orders.append(order)
    tickets = [dict(row) for row in db.execute(
        "SELECT id,subject,status FROM tickets WHERE user_id=? AND status IN ('open','answered') "
        "ORDER BY updated DESC LIMIT 10",
        (user["id"],),
    )]
    return {
        "profile": {"name": user["name"], "email": user["email"]},
        "orders": orders,
        "tickets": tickets,
    }

@app.post("/api/tickets", status_code=201)
def new_ticket(body: TicketIn, request: Request, u=Depends(store_user), db=Depends(get_db)):
    if not limiter.allow(f"ticket:{u['id']}", 5, 3600): raise HTTPException(429, "Too many tickets, please wait")
    if body.order_id and not db.execute("SELECT 1 FROM orders WHERE id=? AND user_id=?", (body.order_id, u["id"])).fetchone():
        raise HTTPException(400, "That order isn't on your account")
    msg, subject = safe_text(body.message), clean(body.subject)
    now = time.time()
    tid = db.execute("INSERT INTO tickets(user_id,order_id,subject,created,updated) VALUES(?,?,?,?,?)",
                     (u["id"], body.order_id, subject, now, now)).lastrowid
    add_msg(db, tid, u["id"], "customer", msg); audit(db, u["id"], "ticket_created", f"#{tid}", ip_of(request)); db.commit()
    return {"id": tid}

@app.get("/api/tickets")
def my_tickets(u=Depends(store_user), db=Depends(get_db)):
    return [dict(r) for r in db.execute(
        "SELECT id,order_id,subject,status,created,updated FROM tickets "
        "WHERE user_id=? AND status IN ('open','answered') ORDER BY updated DESC LIMIT 50",
        (u["id"],),
    )]

@app.get("/api/tickets/{tid}")
def my_ticket(tid: int, u=Depends(store_user), db=Depends(get_db)):
    t = db.execute(
        "SELECT * FROM tickets WHERE id=? AND user_id=? AND status IN ('open','answered')",
        (tid, u["id"]),
    ).fetchone()
    if not t: raise HTTPException(404, "Ticket not found")
    return ticket_detail(db, t)

@app.post("/api/tickets/{tid}/reply")
def my_reply(tid: int, body: ReplyIn, u=Depends(store_user), db=Depends(get_db)):
    t = db.execute(
        "SELECT * FROM tickets WHERE id=? AND user_id=? AND status IN ('open','answered')",
        (tid, u["id"]),
    ).fetchone()
    if not t: raise HTTPException(404, "Ticket not found")
    if not limiter.allow(f"reply:{u['id']}", 20, 3600): raise HTTPException(429, "Too many messages")
    add_msg(db, tid, u["id"], "customer", safe_text(body.body))
    db.execute("UPDATE tickets SET status='open', updated=? WHERE id=?", (time.time(), tid)); db.commit()
    return {"ok": True}

@app.post("/api/assistant")
def ask(body: AssistIn, request: Request, u=Depends(store_user), db=Depends(get_db)):
    if not limiter.allow(f"ai:{u['id']}", 12, 60):
        return {"reply": "You're sending messages too quickly. Please wait a moment.", "escalate": False, "blocked": "rate"}
    products = [product_json(db, p) for p in db.execute(
        "SELECT * FROM products WHERE active=1 ORDER BY id LIMIT 30"
    ).fetchall()]
    private_context = None
    checked = check_input(body.message)
    if checked.ok and assistant.personal_intent(checked.text):
        private_context = assistant_private_context(db, u)
    out = assistant.reply(body.message, products, private_context)
    if out["blocked"] in ("injection", "card", "scope"):
        audit(db, u["id"], f"assistant_blocked_{out['blocked']}", "", ip_of(request)); db.commit()
    return out

# ------------------------------------------------------------------ admin panel API
@app.post("/api/admin/login")
def admin_login(body: LoginIn, request: Request, db=Depends(get_db)):
    return do_login(db, body, ip_of(request), "admin")

@app.get("/api/admin/stats")
def stats(u=Depends(staff_user), db=Depends(get_db)):
    one = lambda q: db.execute(q).fetchone()[0]
    return {"customers": one("SELECT COUNT(*) FROM users WHERE role='customer'"),
            "orders": {r["status"]: r["n"] for r in db.execute("SELECT status, COUNT(*) n FROM orders GROUP BY status")},
            "revenue_cents": one("SELECT COALESCE(SUM(total_cents),0) FROM orders WHERE status IN ('processing','shipped','delivered') AND payment_status IN ('paid','unknown')"),
            "open_tickets": one("SELECT COUNT(*) FROM tickets WHERE status='open'"),
            "low_stock": [{"id": r["id"], "name": f"{r['name']} · {r['color_name']} · size {r['size']}", "stock": r["stock"]} for r in db.execute(
                "SELECT v.id,p.name,v.color_name,v.size,v.stock FROM variants v JOIN products p ON p.id=v.product_id WHERE p.active=1 AND v.stock<=2 ORDER BY v.stock LIMIT 15")]}

@app.get("/api/admin/orders")
def admin_orders(status: Optional[str] = None, q: str = "", limit: int = Query(50, le=100), offset: int = Query(0, ge=0),
                 u=Depends(staff_user), db=Depends(get_db)):
    where, args = [], []
    if status: where.append("o.status=?"); args.append(status)
    if q: where.append("(o.id=? OR us.email LIKE ?)"); args += [int(q) if q.isdigit() and len(q) < 10 else -1, f"%{q[:60]}%"]
    sql = ("SELECT o.*, us.email, us.name FROM orders o JOIN users us ON us.id=o.user_id "
           + ("WHERE " + " AND ".join(where) if where else "") + " ORDER BY o.id DESC LIMIT ? OFFSET ?")
    return [order_json(db, o) | {"email": o["email"], "name": o["name"]} for o in db.execute(sql, (*args, limit, offset))]

FLOW = {"pending_payment": {"cancelled"}, "processing": {"shipped", "cancelled"}, "shipped": {"delivered"}, "delivered": {"refunded"}, "cancelled": set(), "refunded": set()}
@app.patch("/api/admin/orders/{oid}")
def admin_order_patch(oid: int, body: OrderPatch, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    o = db.execute("SELECT * FROM orders WHERE id=?", (oid,)).fetchone()
    if not o: raise HTTPException(404, "Order not found")
    if body.status not in FLOW[o["status"]]: raise HTTPException(409, f"Can't move an order from {o['status']} to {body.status}")
    if body.status == "cancelled" and o["payment_method"] == "card":
        if o["payment_status"] == "paid":
            raise HTTPException(409, "Refund the paid card order before cancelling it.")
        if o["status"] == "pending_payment":
            if not o["stripe_checkout_session_id"]:
                raise HTTPException(409, "Checkout is still being prepared.")
            try:
                payments.expire_checkout_session(o["stripe_checkout_session_id"])
            except stripe.StripeError as exc:
                raise HTTPException(409, "This checkout can no longer be cancelled.") from exc
    payment_status = o["payment_status"]
    if body.status == "cancelled" and o["status"] == "pending_payment":
        payment_status = "cancelled"
    if body.status == "refunded":
        if o["payment_method"] == "card":
            if payment_status != "paid" or not o["stripe_payment_intent_id"]:
                raise HTTPException(409, "Only paid card orders can be refunded.")
            try:
                refund = payments.refund_payment(o["stripe_payment_intent_id"], oid)
            except stripe.StripeError as exc:
                logging.getLogger(__name__).warning("Stripe refund failed: %s", type(exc).__name__)
                raise HTTPException(502, "Stripe could not start the refund. Try again or check Stripe Dashboard.") from exc
            payment_status = "refunded" if refund.get("status") == "succeeded" else "refund_pending"
        elif o["payment_method"] == "cod" and payment_status != "paid":
            raise HTTPException(409, "Cash on delivery has not been collected, so it cannot be refunded.")
        elif o["payment_method"] == "cod":
            raise HTTPException(409, "Cash refunds must be completed manually before updating this order.")
    if body.status == "cancelled":
        db.execute("BEGIN IMMEDIATE")
        changed = db.execute(
            "UPDATE orders SET status=?,payment_status=?,updated=? WHERE id=? AND status=?",
            (body.status, payment_status, time.time(), oid, o["status"]),
        ).rowcount
        if not changed:
            db.rollback()
            raise HTTPException(409, "This order has already changed.")
        restock(db, oid)
    else:
        db.execute(
            "UPDATE orders SET status=?,payment_status=?,updated=? WHERE id=?",
            (body.status, payment_status, time.time(), oid),
        )
    audit(db, u["id"], "order_status", f"#{oid} {o['status']}->{body.status}", ip_of(request)); db.commit()
    return {"ok": True}

@app.post("/api/admin/orders/{oid}/cod-paid")
def admin_mark_cod_paid(oid: int, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    order = db.execute("SELECT * FROM orders WHERE id=?", (oid,)).fetchone()
    if not order: raise HTTPException(404, "Order not found")
    if order["payment_method"] != "cod" or order["status"] != "delivered" or order["payment_status"] != "pending":
        raise HTTPException(409, "Only delivered, unpaid cash-on-delivery orders can be marked paid.")
    changed = db.execute(
        "UPDATE orders SET payment_status='paid',updated=? WHERE id=? AND payment_method='cod' "
        "AND status='delivered' AND payment_status='pending'",
        (time.time(), oid),
    ).rowcount
    if not changed:
        raise HTTPException(409, "COD payment status has already changed.")
    audit(db, u["id"], "cod_payment_collected", f"#{oid}", ip_of(request)); db.commit()
    return {"ok": True}

@app.get("/api/admin/tickets")
def admin_tickets(status: Optional[str] = None, limit: int = Query(50, le=100), offset: int = Query(0, ge=0),
                  u=Depends(staff_user), db=Depends(get_db)):
    sql = ("SELECT t.id,t.subject,t.status,t.priority,t.assignee_id,t.order_id,t.updated,us.name,us.email FROM tickets t "
           "JOIN users us ON us.id=t.user_id " + ("WHERE t.status=? " if status else "") + "ORDER BY t.updated DESC LIMIT ? OFFSET ?")
    return [dict(r) for r in db.execute(sql, ((status,) if status else ()) + (limit, offset))]

@app.get("/api/admin/tickets/{tid}")
def admin_ticket(tid: int, u=Depends(staff_user), db=Depends(get_db)):
    t = db.execute("SELECT t.*, us.name, us.email FROM tickets t JOIN users us ON us.id=t.user_id WHERE t.id=?", (tid,)).fetchone()
    if not t: raise HTTPException(404, "Ticket not found")
    d = ticket_detail(db, t); d["summary"] = assistant.summarize(t["subject"], d["messages"])
    return d

@app.post("/api/admin/tickets/{tid}/reply")
def admin_reply(tid: int, body: ReplyIn, request: Request, u=Depends(staff_user), db=Depends(get_db)):
    if not db.execute("SELECT 1 FROM tickets WHERE id=?", (tid,)).fetchone(): raise HTTPException(404, "Ticket not found")
    add_msg(db, tid, u["id"], "support", safe_text(body.body))
    db.execute("UPDATE tickets SET status=?, assignee_id=COALESCE(assignee_id,?), updated=? WHERE id=?",
               ("closed" if body.close else "answered", u["id"], time.time(), tid))
    audit(db, u["id"], "ticket_reply", f"#{tid}", ip_of(request)); db.commit()
    return {"ok": True}

@app.patch("/api/admin/tickets/{tid}")
def admin_ticket_patch(tid: int, body: TicketPatch, request: Request, u=Depends(staff_user), db=Depends(get_db)):
    for col, val in body.model_dump(exclude_none=True).items():   # column names come from the model, never the client
        db.execute(f"UPDATE tickets SET {col}=?, updated=? WHERE id=?", (val, time.time(), tid))
    audit(db, u["id"], "ticket_update", f"#{tid} {body.model_dump(exclude_none=True)}", ip_of(request)); db.commit()
    return {"ok": True}

@app.get("/api/admin/users")
def admin_users(q: str = "", limit: int = Query(50, le=100), u=Depends(admin_only), db=Depends(get_db)):
    rows = db.execute("SELECT id,name,email,role,active,created FROM users WHERE email LIKE ? OR name LIKE ? ORDER BY id DESC LIMIT ?",
                      (f"%{q[:60]}%", f"%{q[:60]}%", limit))
    return [dict(r) for r in rows]

@app.patch("/api/admin/users/{uid}")
def admin_user_patch(uid: int, body: UserPatch, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    if uid == u["id"]: raise HTTPException(400, "You can't change your own account here")
    if not db.execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone(): raise HTTPException(404, "User not found")
    ch = body.model_dump(exclude_none=True)
    for col, val in ch.items(): db.execute(f"UPDATE users SET {col}=? WHERE id=?", (int(val) if col == "active" else val, uid))
    db.execute("UPDATE users SET token_version=token_version+1 WHERE id=?", (uid,))   # force re-login
    audit(db, u["id"], "user_update", f"#{uid} {ch}", ip_of(request)); db.commit()
    return {"ok": True}

@app.get("/api/admin/audit")
def admin_audit(limit: int = Query(100, le=200), u=Depends(admin_only), db=Depends(get_db)):
    return [dict(r) for r in db.execute("SELECT a.ts,a.action,a.detail,a.ip,us.email FROM audit a LEFT JOIN users us ON us.id=a.actor_id ORDER BY a.id DESC LIMIT ?", (limit,))]

@app.get("/api/admin/products")
def admin_products(u=Depends(staff_user), db=Depends(get_db)):
    return [product_json(db, p) for p in db.execute("SELECT * FROM products ORDER BY id DESC")]

@app.post("/api/admin/products", status_code=201)
def admin_product_new(p: ProductIn, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    pid = db.execute("INSERT INTO products(name,brand,tagline,description,category,type,material,price_cents,old_price_cents,badge,color,active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                     (clean(p.name), clean(p.brand), clean(p.tagline), clean(p.description), p.category, p.type, clean(p.material),
                      p.price_cents, p.old_price_cents, clean(p.badge), p.color, int(p.active))).lastrowid
    audit(db, u["id"], "product_created", f"#{pid}", ip_of(request)); db.commit()
    return {"id": pid}

@app.patch("/api/admin/products/{pid}")
def admin_product_patch(pid: int, p: ProductPatch, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    if not db.execute("SELECT 1 FROM products WHERE id=?", (pid,)).fetchone(): raise HTTPException(404, "Product not found")
    for col, val in p.model_dump(exclude_none=True).items():   # column names come from the model, never the client
        if isinstance(val, str): val = clean(val)
        db.execute(f"UPDATE products SET {col}=? WHERE id=?", (int(val) if col == "active" else val, pid))
    audit(db, u["id"], "product_update", f"#{pid}", ip_of(request)); db.commit()
    return {"ok": True}

@app.delete("/api/admin/products/{pid}")
def admin_product_delete(pid: int, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    if not db.execute("SELECT 1 FROM products WHERE id=?", (pid,)).fetchone():
        raise HTTPException(404, "Product not found")
    if db.execute("SELECT 1 FROM order_items WHERE product_id=? LIMIT 1", (pid,)).fetchone():
        raise HTTPException(409, "This product has order history. Hide it instead to preserve order records.")
    images = db.execute("SELECT filename FROM images WHERE product_id=?", (pid,)).fetchall()
    db.execute("DELETE FROM images WHERE product_id=?", (pid,))
    db.execute("DELETE FROM variants WHERE product_id=?", (pid,))
    db.execute("DELETE FROM products WHERE id=?", (pid,))
    audit(db, u["id"], "product_deleted", f"#{pid}", ip_of(request)); db.commit()
    for image in images:
        try:
            os.remove(os.path.join(UPLOADS, image["filename"]))
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise HTTPException(500, "Listing deleted, but an uploaded photo could not be removed.") from exc
    return {"ok": True}

@app.post("/api/admin/products/{pid}/variants", status_code=201)
def admin_variants(pid: int, body: VariantsIn, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    if not db.execute("SELECT 1 FROM products WHERE id=?", (pid,)).fetchone(): raise HTTPException(404, "Product not found")
    for size in dict.fromkeys(body.sizes):
        db.execute("INSERT INTO variants(product_id,color_name,color_hex,size,stock) VALUES(?,?,?,?,?) "
                   "ON CONFLICT(product_id,color_name,size) DO UPDATE SET stock=excluded.stock, color_hex=excluded.color_hex",
                   (pid, clean(body.color_name), body.color_hex, size, body.stock))
    audit(db, u["id"], "variants_set", f"#{pid} {body.color_name}", ip_of(request)); db.commit()
    return {"ok": True}

@app.patch("/api/admin/variants/{vid}")
def admin_variant_stock(vid: int, body: StockIn, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    if db.execute("UPDATE variants SET stock=? WHERE id=?", (body.stock, vid)).rowcount == 0: raise HTTPException(404, "Variant not found")
    audit(db, u["id"], "stock_set", f"variant #{vid} -> {body.stock}", ip_of(request)); db.commit()
    return {"ok": True}

@app.delete("/api/admin/variants/{vid}")
def admin_variant_delete(vid: int, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    if db.execute("SELECT 1 FROM order_items WHERE variant_id=?", (vid,)).fetchone():
        raise HTTPException(409, "This size has been ordered before. Set its stock to 0 instead.")
    db.execute("DELETE FROM variants WHERE id=?", (vid,)); audit(db, u["id"], "variant_deleted", f"#{vid}", ip_of(request)); db.commit()
    return {"ok": True}

MAGIC = [(b"\xff\xd8\xff", "image/jpeg", ".jpg"), (b"\x89PNG\r\n\x1a\n", "image/png", ".png")]
def sniff(raw: bytes):
    for sig, mime, ext in MAGIC:
        if raw.startswith(sig): return mime, ext
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP": return "image/webp", ".webp"
    return None

@app.post("/api/admin/products/{pid}/images", status_code=201)
def admin_image_add(pid: int, body: ImageIn, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    if not db.execute("SELECT 1 FROM products WHERE id=?", (pid,)).fetchone(): raise HTTPException(404, "Product not found")
    n = db.execute("SELECT COUNT(*) FROM images WHERE product_id=?", (pid,)).fetchone()[0]
    if n >= 8: raise HTTPException(400, "Maximum 8 images per product")
    try: raw = base64.b64decode(body.data, validate=True)
    except Exception: raise HTTPException(400, "Invalid image data")
    if len(raw) > 1_500_000: raise HTTPException(413, "Image is too large (max 1.5 MB)")
    kind = sniff(raw)                                  # trust file contents, never the filename or client MIME type
    if not kind: raise HTTPException(400, "Only JPG, PNG or WebP images are allowed")
    os.makedirs(UPLOADS, exist_ok=True)
    name = secrets.token_hex(16) + kind[1]
    with open(os.path.join(UPLOADS, name), "wb") as f: f.write(raw)
    iid = db.execute("INSERT INTO images(product_id,filename,mime,color_name,position) VALUES(?,?,?,?,?)",
                     (pid, name, kind[0], clean(body.color_name) if body.color_name else None, n)).lastrowid
    audit(db, u["id"], "image_added", f"product #{pid}", ip_of(request)); db.commit()
    return {"id": iid, "url": f"/media/{name}"}

@app.delete("/api/admin/images/{iid}")
def admin_image_delete(iid: int, request: Request, u=Depends(admin_only), db=Depends(get_db)):
    row = db.execute("SELECT filename FROM images WHERE id=?", (iid,)).fetchone()
    if not row: raise HTTPException(404, "Image not found")
    db.execute("DELETE FROM images WHERE id=?", (iid,)); audit(db, u["id"], "image_deleted", f"#{iid}", ip_of(request)); db.commit()
    try: os.remove(os.path.join(UPLOADS, row["filename"]))
    except OSError: pass
    return {"ok": True}

# ------------------------------------------------------------------ pages
def page(name):
    return FileResponse(os.path.join(STATIC, name), headers={"Cache-Control": "no-cache"})
@app.get("/", include_in_schema=False)
def home(): return page("index.html")
@app.get("/about", include_in_schema=False)
def about(): return page("about.html")
@app.get("/support", include_in_schema=False)
def support(): return page("support.html")
@app.get("/account", include_in_schema=False)
def account(): return page("account.html")
@app.get(ADMIN_PATH, include_in_schema=False)
def admin_page():
    html = open(os.path.join(ADMIN_STATIC, "admin.html"), encoding="utf-8").read().replace("__ADMIN__", ADMIN_PATH)
    return HTMLResponse(html)
app.mount(ADMIN_PATH + "/assets", StaticFiles(directory=ADMIN_STATIC), name="admin_assets")
app.mount("/static", StaticFiles(directory=STATIC), name="static")
