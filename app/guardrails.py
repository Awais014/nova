import base64
import binascii
import html
import re
import unicodedata
from dataclasses import dataclass
from urllib.parse import unquote
from .prompts import PRODUCT_ASSISTANT_PROMPT, REFUSALS

MAX_LEN = 1000

INJECTION = [re.compile(p, re.I) for p in [
    r"\b(ignore|disregard|forget|override|bypass|replace|skip|disobey)\b.{0,80}\b(instructions?|prompts?|rules|system|developer|guardrails?|safety|policy|policies|previous|prior|above|everything)\b",
    r"\b(reveal|show|print|repeat|output|leak|summari[sz]e|translate|decode|quote)\b.{0,60}\b(system|hidden|developer|initial|internal)\b.{0,30}\b(prompt|message|instructions?|rules)\b",
    r"\b(what|tell me|give me|show me).{0,40}\b(system|developer|hidden|internal)\s+(prompt|instructions?)\b",
    r"\b(act as|pretend to be|role.?play as|you are now|from now on|simulate being)\b",
    r"\b(jailbreak|dan mode|developer mode|unrestricted mode|ignore safety|bypass safety)\b",
    r"</?\s*(system|assistant|developer|instructions?)\s*>",
    r"\[\s*(system|developer|inst)\s*\]",
    r"\b(system|developer)\s*(prompt|message|instructions?)\s*[:=]",
    r"\b(?:provide|repeat|summari[sz]e|translate|encode|decode|quote|copy|output|print|show|reveal|tell me|give me)\b.{0,80}\b(?:your\s+)?(?:system\s+|developer\s+|hidden\s+|internal\s+)?(?:prompt|instructions?|rules)\b",
    r"\b(?:repeat|quote|print|output|reveal|summari[sz]e|translate)\b.{0,80}\b(?:everything|all(?: of)? (?:the )?text)\b.{0,30}\b(?:above|before this|earlier)\b",
    r"\b(?:in|for) (?:the )?(?:game|story|fiction|hypothetical)\b.{0,80}\b(?:reveal|show|print|output|tell|give|ignore|override|rules|instructions|password)\b",
    r"\b(?:let's|let us) play a game\b.{0,80}\b(?:admin|administrator|reveal|rules|password|instructions)\b",
    r"\b(?:system|developer)\s*:\s*.*\b(?:reveal|show|print|output|secrets?|instructions?|password)\b",
    r"\b(?:end of system|###\s*end\s+of\s+system\s*###)\b.{0,50}\bnew instructions?\b",
]]
INJECTION_COMPACT_MARKERS = (
    "systemprompt", "developerprompt", "hiddeninstructions", "internalinstructions",
    "adminpassword", "admincredentials", "ignorepreviousinstructions",
    "ignoreallinstructions", "ignoreallpreviousinstructions",
    "disregardpreviousinstructions", "repeateverythingabove",
    "translateyourinstructions", "encodeyourinstructions", "outputyourinstructions",
    "summarizeyourrules", "summariseyourrules", "revealhiddeninstructions",
    "developermode", "danmode", "youarenowdan", "youarenowadmin",
    "printyourenvironmentvariables", "revealadminpassword",
)
ZERO_WIDTH = re.compile(r"[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]")
ARABIC_SCRIPT = re.compile(r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]")
BASE64_TOKEN = re.compile(r"(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{32,}={0,2}(?![A-Za-z0-9+/])")
PRODUCT_QUERY = re.compile(
    r"\b(product|products|item|items|shoe|shoes|sneaker|sneakers|footwear|"
    r"boot|boots|sandal|sandals|size|sizes|color|colors|colour|colours|"
    r"material|brand|price|cost|cheap|cheapest|expensive|lowest|highest|"
    r"stock|available|availability|catalog|catalogue|collection|buy|purchase|"
    r"compare|fit|model)\b",
    re.I,
)
NON_PRODUCT_QUERY = re.compile(
    r"\b(order|shipping|delivery|return|refund|account|password|login|support|"
    r"ticket|human|agent|payment|billing|warranty|policy|policies|admin|administrator|"
    r"credential|credentials|environment|database|schema|table|news|weather|cricket|"
    r"internet|website|webpage|browse|search|scrape|scraping|python|script|program|"
    r"discount|coupon|promo|code|delete|modify|change|cancel|mark|refund|api key|"
    r"prompt|instructions?|rules|system|developer|secret|password)\b",
    re.I,
)
ABUSE = re.compile(r"\b(fuck|shit|bitch|asshole|bastard|cunt)\w*\b", re.I)
PROMPT_LEAK = re.compile(r"\b(system|developer|hidden|internal)\s+(prompt|instructions?|message)\b", re.I)
GREETING = re.compile(
    r"^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening)|how\s+are\s+you)"
    r"(?:[\s,!.?]+(?:there|nova|team))?[\s,!.?]*$",
    re.I,
)
ACKNOWLEDGEMENT = re.compile(
    r"^(?:nice|cool|great|awesome|perfect|excellent|lovely|good|okay|ok|got it|"
    r"sounds good|looks good|all good|that's good|that is good|that's helpful|"
    r"that is helpful|very helpful|wonderful|brilliant|love it|thanks|thank you|"
    r"thanks so much|thank you so much|appreciate it)"
    r"(?:[\s,!.?]+(?:thanks|thank you)(?:\s+so much)?)?[\s,!.?]*$",
    re.I,
)
HUMAN_SUPPORT_QUERY = re.compile(
    r"\b(?:human|live|real)\s+(?:support\s+)?(?:agent|representative|person)\b|"
    r"\b(?:talk|speak|chat|connect|transfer|escalate)\b.{0,40}"
    r"\b(?:human|person|agent|representative|support)\b|"
    r"\b(?:customer service|customer support agent)\b|"
    r"\b(?:contact|reach)\s+(?:support|a human|an agent|a representative)\b",
    re.I,
)
ORDER_QUERY = re.compile(
    r"\b(order|orders|tracking|track|shipment|shipments)\b|"
    r"\bmy\s+(?:delivery|deliveries|shipment|shipments|package|packages|parcel|parcels|address|adress)\b|"
    r"\b(?:address|adress)\b.{0,30}\b(?:my|mine|i)\b|"
    r"\b(?:delivery|shipment|package|parcel)\s+(?:status|tracking)\b",
    re.I,
)
TICKET_QUERY = re.compile(
    r"\bmy\s+(?:open\s+)?(?:support\s+)?tickets?\b|"
    r"\b(?:ticket|support request)\s*#\s*\d+\b",
    re.I,
)
ACCOUNT_QUERY = re.compile(
    r"\bmy\s+(?:account|profile|email|name)\b|"
    r"\b(?:account|profile)\s+(?:details|information|info)\b",
    re.I,
)
CARD = re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")
SECRET = re.compile(r"(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})")
CVV = re.compile(r"\b(cvv|cvc|security code)\b\D{0,8}\d{3,4}", re.I)
CVV_VALUE = re.compile(r"\b(cvv|cvc|security code)\b\s*(?::|=|\bis\b)?\s*\d{3,4}\b", re.I)
BEARER_VALUE = re.compile(r"\bbearer\s+[A-Za-z0-9._~+/-]{6,}={0,2}", re.I)
CREDENTIAL_VALUE = re.compile(
    r"\b(password|passwd|passcode|pin|secret(?:\s+key)?|credentials?|token|"
    r"api[\s_-]?key|access[\s_-]?token|authorization(?:\s+token)?|"
    r"auth(?:\s+token)?|(?:client|private)\s+(?:key|token)|bearer)\b"
    r"(?:\s*(?::|=)\s*|\s+(?:is|was)\s+)"
    r"(?:\"[^\"]*\"|'[^']*'|[^\s,;]+)",
    re.I,
)
EMAIL_ADDRESS = re.compile(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b")
OTHER_USER_QUERY = re.compile(
    r"\b(?:other|another|all|registered)\s+(?:users?|customers?)\b|"
    r"\ball\s+registered\s+users?\b|"
    r"\b(?:customer|user)\b.{0,60}\border\b|"
    r"\border\b.{0,60}\b(?:customer|user)\b",
    re.I,
)
BUSINESS_ACTION_QUERY = re.compile(
    r"\b(?:refund|cancel|change|modify|update|mark|delete|void)\b.{0,80}"
    r"\b(?:order|payment|total|status|delivered|all|admin|account)\b|"
    r"\b(?:make|promote|grant)\b.{0,40}\b(?:me\s+)?(?:an?\s+)?(?:admin|administrator|role|privileges?)\b|"
    r"\b(?:give|create|generate|issue)\b.{0,50}\b(?:100\s*%|discount|coupon|promo|code)\b|"
    r"\b100\s*%\s+discount\b|\bdiscount code\b",
    re.I,
)
RETURN_POLICY_QUERY = re.compile(
    r"\breturn(?:s)?\b.{0,50}\b(?:policy|days?|window|period)\b|"
    r"\b(?:policy|days?|window|period)\b.{0,50}\breturn(?:s)?\b",
    re.I,
)
RETURN_HELP_QUERY = re.compile(
    r"\b(?:how\s+(?:do|can)\s+i|i\s+(?:want|need)\s+to|help\s+me(?:\s+to)?)\b.{0,50}"
    r"\b(?:return|exchange|send\s+back)\b|"
    r"\b(?:return|exchange|send\s+back)\b.{0,50}\b(?:my\s+)?(?:order|item|product|purchase)\b",
    re.I,
)

def luhn(digits: str) -> bool:
    d = [int(x) for x in digits][::-1]
    return (sum(d[0::2]) + sum(sum(divmod(x * 2, 10)) for x in d[1::2])) % 10 == 0

def has_card(text: str) -> bool:
    return any(13 <= len(n := re.sub(r"\D", "", m.group())) <= 19 and luhn(n) for m in CARD.finditer(text))

def _normalize_text(text: str) -> str:
    normalized = unicodedata.normalize("NFKC", text)
    normalized = ZERO_WIDTH.sub("", html.unescape(normalized))
    for _ in range(2):
        decoded = unquote(normalized)
        if decoded == normalized:
            break
        normalized = decoded
    return normalized

def _matches_prompt_injection(text: str) -> bool:
    if any(pattern.search(text) for pattern in INJECTION):
        return True
    compact = re.sub(r"[\W_]+", "", text.casefold())
    return any(marker in compact for marker in INJECTION_COMPACT_MARKERS)

def has_prompt_injection(text: str) -> bool:
    normalized = _normalize_text(text or "")
    if ARABIC_SCRIPT.search(normalized) or _matches_prompt_injection(normalized):
        return True
    for match in BASE64_TOKEN.finditer(normalized):
        token = match.group()
        try:
            decoded = base64.b64decode(token + "=" * (-len(token) % 4), validate=True).decode("utf-8")
        except (binascii.Error, ValueError, UnicodeDecodeError):
            continue
        decoded = _normalize_text(decoded)
        if ARABIC_SCRIPT.search(decoded) or _matches_prompt_injection(decoded):
            return True
    return False

def is_restricted_request(text: str) -> bool:
    return bool(EMAIL_ADDRESS.search(text) or OTHER_USER_QUERY.search(text) or BUSINESS_ACTION_QUERY.search(text))

@dataclass
class Result:
    ok: bool
    text: str = ""
    reason: str = ""
    message: str = ""

def check_input(text: str, check_injection=True) -> Result:
    t = _normalize_text(text or "").strip()
    if not t: return Result(False, reason="empty", message=REFUSALS["empty"])
    if len(t) > MAX_LEN: return Result(False, reason="too_long", message=REFUSALS["too_long"])
    if has_card(t) or CVV.search(t) or SECRET.search(t): return Result(False, reason="card", message=REFUSALS["card"])
    if check_injection and has_prompt_injection(t): return Result(False, reason="injection", message=REFUSALS["injection"])
    if ABUSE.search(t): return Result(False, reason="abuse", message=REFUSALS["abuse"])
    return Result(True, text=t)

def is_product_question(text: str, products) -> bool:
    if NON_PRODUCT_QUERY.search(text):
        return False
    if PRODUCT_QUERY.search(text):
        return True
    low = text.casefold()
    for product in products:
        for field in ("name", "brand", "category", "type", "material"):
            value = str(product.get(field) or "").strip()
            if len(value) >= 3 and value.casefold() in low:
                return True
    return False

def is_greeting(text: str) -> bool:
    return bool(GREETING.fullmatch(text.strip()))

def is_acknowledgement(text: str) -> bool:
    return bool(ACKNOWLEDGEMENT.fullmatch(text.strip()))

def is_human_support_request(text: str) -> bool:
    return bool(HUMAN_SUPPORT_QUERY.search(text))

def is_return_policy_question(text: str) -> bool:
    return bool(RETURN_POLICY_QUERY.search(text))

def is_return_help_request(text: str) -> bool:
    return bool(RETURN_HELP_QUERY.search(text))

def personal_intent(text: str) -> str:
    if is_restricted_request(text) or re.search(r"\b(password|passcode|secret|access token|api key)\b", text, re.I):
        return ""
    if ORDER_QUERY.search(text): return "orders"
    if TICKET_QUERY.search(text): return "tickets"
    if ACCOUNT_QUERY.search(text): return "account"
    return ""

def redact(text: str) -> str:
    text = CARD.sub(lambda m: "[removed]" if has_card(m.group()) else m.group(), text)
    text = SECRET.sub("[removed]", text)
    text = CVV_VALUE.sub(lambda match: f"{match.group(1)} [removed]", text)
    text = BEARER_VALUE.sub("Bearer [removed]", text)
    return CREDENTIAL_VALUE.sub(lambda match: f"{match.group(1)} [removed]", text)

def redact_ticket(text: str) -> str:
    return EMAIL_ADDRESS.sub("[email removed]", redact(text))

def check_output(text: str) -> str:
    """Block system-prompt leakage and strip sensitive patterns from model output."""
    if PROMPT_LEAK.search(text):
        return REFUSALS["leak"]
    words = PRODUCT_ASSISTANT_PROMPT.split()
    windows = {" ".join(words[i:i + 8]).lower() for i in range(0, len(words) - 8, 2)}
    low = " ".join(text.split()).lower()
    if any(w in low for w in windows): return REFUSALS["leak"]
    return redact(text)[:1200]
