import os, sqlite3, time

DB_PATH = os.getenv("DB_PATH", "nova.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
 id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pw_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'customer', active INTEGER NOT NULL DEFAULT 1,
 failed INTEGER NOT NULL DEFAULT 0, locked_until REAL NOT NULL DEFAULT 0,
 token_version INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS products(
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, brand TEXT NOT NULL DEFAULT '', tagline TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL DEFAULT 'unisex', type TEXT NOT NULL DEFAULT 'sneakers', material TEXT NOT NULL DEFAULT '',
 price_cents INTEGER NOT NULL, old_price_cents INTEGER, stock INTEGER NOT NULL DEFAULT 0, badge TEXT NOT NULL DEFAULT '',
 color TEXT NOT NULL DEFAULT '#4aa8ff', shape TEXT NOT NULL DEFAULT 'phone', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS variants(
 id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), color_name TEXT NOT NULL, color_hex TEXT NOT NULL,
 size TEXT NOT NULL, stock INTEGER NOT NULL DEFAULT 0, UNIQUE(product_id, color_name, size));
CREATE TABLE IF NOT EXISTS images(
 id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), filename TEXT NOT NULL, mime TEXT NOT NULL,
 color_name TEXT, position INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders(
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'processing',
 total_cents INTEGER NOT NULL, address TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL,
 payment_method TEXT NOT NULL DEFAULT 'legacy', payment_status TEXT NOT NULL DEFAULT 'unknown',
 stripe_checkout_session_id TEXT, stripe_payment_intent_id TEXT);
CREATE TABLE IF NOT EXISTS order_items(
 id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), product_id INTEGER NOT NULL,
 name TEXT NOT NULL, qty INTEGER NOT NULL, unit_cents INTEGER NOT NULL,
 variant_id INTEGER, color TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS tickets(
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), order_id INTEGER, subject TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open', priority TEXT NOT NULL DEFAULT 'normal', assignee_id INTEGER,
 created REAL NOT NULL, updated REAL NOT NULL);
CREATE TABLE IF NOT EXISTS ticket_messages(
 id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), author_id INTEGER NOT NULL,
 author_role TEXT NOT NULL, body TEXT NOT NULL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS audit(
 id INTEGER PRIMARY KEY, ts REAL NOT NULL, actor_id INTEGER, action TEXT NOT NULL, detail TEXT, ip TEXT);
CREATE TABLE IF NOT EXISTS stripe_events(
 id TEXT PRIMARY KEY, received REAL NOT NULL);
CREATE INDEX IF NOT EXISTS ix_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS ix_tickets_user ON tickets(user_id);
"""

def connect():
    c = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=10)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON")
    c.execute("PRAGMA journal_mode=WAL")
    return c

def get_db():
    c = connect()
    try:
        yield c
    finally:
        c.close()

def audit(db, actor_id, action, detail="", ip=""):
    db.execute("INSERT INTO audit(ts,actor_id,action,detail,ip) VALUES(?,?,?,?,?)",
               (time.time(), actor_id, action, detail[:300], ip))

def init_db(hash_pw):
    c = connect()
    c.executescript(SCHEMA)
    for table, cols in {"orders": {"payment_method": "TEXT NOT NULL DEFAULT 'legacy'",
                                   "payment_status": "TEXT NOT NULL DEFAULT 'unknown'",
                                   "stripe_checkout_session_id": "TEXT",
                                   "stripe_payment_intent_id": "TEXT"},
                        "products": {"description": "TEXT NOT NULL DEFAULT ''", "brand": "TEXT NOT NULL DEFAULT ''", "category": "TEXT NOT NULL DEFAULT 'unisex'",
                                      "type": "TEXT NOT NULL DEFAULT 'sneakers'", "material": "TEXT NOT NULL DEFAULT ''"},
                        "order_items": {"variant_id": "INTEGER", "color": "TEXT NOT NULL DEFAULT ''", "size": "TEXT NOT NULL DEFAULT ''"}}.items():
        have = {r[1] for r in c.execute(f"PRAGMA table_info({table})")}       # upgrade older databases in place
        for name, ddl in cols.items():
            if name not in have: c.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")
    c.execute("CREATE UNIQUE INDEX IF NOT EXISTS ix_orders_stripe_session ON orders(stripe_checkout_session_id)")
    if not c.execute("SELECT 1 FROM products LIMIT 1").fetchone():
        shoes = [("Cloud Runner", "Featherlight daily trainer", "men", "running", "Recycled mesh", 12900, 14900, "New", "#4aa8ff", [("Black", "#1d1d1f"), ("Cloud White", "#f1f2f4")], [7, 8, 9, 10, 11]),
                 ("Street Low", "Clean everyday court sneaker", "women", "sneakers", "Vegan leather", 8900, None, "", "#ff7a1a", [("White", "#f5f5f5"), ("Sunset", "#ff7a1a")], [5, 6, 7, 8]),
                 ("Trail Peak", "Grip for any weather", "unisex", "boots", "Waterproof suede", 15900, 17900, "Hot", "#3ddc6a", [("Forest", "#2f6b3f"), ("Sand", "#d9c7a3")], [6, 7, 8, 9, 10, 11]),
                 ("Kids Dash", "Easy-on, built to run", "kids", "sports", "Breathable knit", 5900, 6900, "Sale", "#ff3b3b", [("Red", "#ff3b3b"), ("Blue", "#4aa8ff")], [1, 2, 3, 4])]
        for n, tag, cat, ty, mat, pr, old, badge, col, colors, sizes in shoes:
            pid = c.execute("INSERT INTO products(name,brand,tagline,description,category,type,material,price_cents,old_price_cents,badge,color) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                            (n, "NØVA", tag, "Sample description. Replace it from the admin panel with details, materials and fit notes.", cat, ty, mat, pr, old, badge, col)).lastrowid
            for cn, hx in colors:
                for sz in sizes: c.execute("INSERT INTO variants(product_id,color_name,color_hex,size,stock) VALUES(?,?,?,?,?)", (pid, cn, hx, str(sz), 8))
    email = os.getenv("ADMIN_EMAIL", "admin@nova.local").lower()
    if not c.execute("SELECT 1 FROM users WHERE role='admin'").fetchone():
        import secrets
        pw = os.getenv("ADMIN_PASSWORD") or secrets.token_urlsafe(14)
        c.execute("INSERT INTO users(email,name,pw_hash,role,created) VALUES(?,?,?,?,?)",
                  (email, "Administrator", hash_pw(pw), "admin", time.time()))
        if not os.getenv("ADMIN_PASSWORD"):
            print(f"\n*** First admin created -> {email} / {pw}  (change it, shown once) ***\n")
    c.commit(); c.close()
