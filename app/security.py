import os, re, hmac, time, hashlib, secrets, uuid
from collections import defaultdict, deque
import jwt

def _secret():
    if os.getenv("SECRET_KEY"):
        return os.environ["SECRET_KEY"]
    if os.getenv("ENV") == "production":
        raise RuntimeError("SECRET_KEY must be set in production")
    path = ".secret"
    if not os.path.exists(path):
        with open(path, "w") as f: f.write(secrets.token_hex(32))
        os.chmod(path, 0o600)
    return open(path).read().strip()

SECRET = _secret()
TOKEN_TTL = {"store": 60 * 60 * 8, "admin": 60 * 60 * 2}   # admin sessions are shorter

# ---- passwords (scrypt, constant-time compare) ----
def hash_pw(pw: str) -> str:
    salt = os.urandom(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${h.hex()}"

def verify_pw(pw: str, stored: str) -> bool:
    try:
        _, salt, h = stored.split("$")
        calc = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1, dklen=32)
        return hmac.compare_digest(calc.hex(), h)
    except Exception:
        return False

DUMMY_HASH = hash_pw("dummy-password-for-timing")   # equalises timing for unknown emails

def check_password_policy(pw: str):
    if len(pw) < 10 or len(pw) > 128: raise ValueError("Password must be 10-128 characters")
    if not (re.search(r"[a-z]", pw) and re.search(r"[A-Z]", pw) and re.search(r"\d", pw)):
        raise ValueError("Password needs upper case, lower case and a number")
    if pw.lower() in {"password123", "qwerty12345", "1234567890"}: raise ValueError("Password is too common")

# ---- tokens ----
def make_token(user, aud="store") -> str:
    now = int(time.time())
    return jwt.encode({"sub": str(user["id"]), "role": user["role"], "tv": user["token_version"], "aud": aud,
                       "iat": now, "exp": now + TOKEN_TTL[aud], "jti": uuid.uuid4().hex}, SECRET, algorithm="HS256")

def decode_token(token: str, aud: str) -> dict:
    return jwt.decode(token, SECRET, algorithms=["HS256"], audience=aud, options={"require": ["exp", "sub", "aud"]})

# ---- sanitising ----
_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]")
def clean(s: str) -> str:
    return _CTRL.sub("", s).strip()

EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$")

# ---- in-memory sliding-window rate limiter (use Redis if you run several workers) ----
class RateLimiter:
    def __init__(self): self.hits = defaultdict(deque)
    def allow(self, key: str, limit: int, window: int) -> bool:
        now = time.time(); q = self.hits[key]
        while q and q[0] < now - window: q.popleft()
        if len(q) >= limit: return False
        q.append(now)
        if len(self.hits) > 50000: self.hits.clear()
        return True

limiter = RateLimiter()
