import re
from typing import Optional
from schemas import SupportedLanguage

STOP_PATTERNS = [
    re.compile(r"^\s*stop\s*[.!]*\s*$", re.IGNORECASE),
    re.compile(
        r"\b(stop messaging|stop messages|stop texting|unsubscribe|opt[\s-]?out|"
        r"do not message|don't message|dont message|do not contact|don't contact)\b",
        re.IGNORECASE,
    ),
    re.compile(r"\b(band karo|message mat karo|msg mat karo|mat bhejo|band kardo)\b", re.IGNORECASE),
    re.compile(r"(संदेश\s*बंद|मैसेज\s*मत|बंद\s*करो|रोको|संपर्क\s*मत)"),
    re.compile(r"(நிறுத்து|நிறுத்துங்கள்|செய்தி\s*வேண்டாம்|தொடர்பு\s*கொள்ள\s*வேண்டாம்)"),
]

ABUSE_PATTERNS = [
    re.compile(
        r"\b(fuck|fucking|shit|bitch|bastard|asshole|idiot|stupid|scammer|fraudster|"
        r"chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|bakwas|pagal|bewakoof)\b",
        re.IGNORECASE,
    ),
    re.compile(r"(बेवकूफ|चूतिया|हरामी|कमीना|मादरचोद|बहनचोद|बकवास|पागल|फर्जी)"),
    re.compile(r"(முட்டாள்|நாயே|கழுதை|திருடன்|பொய்யன்|ஏமாற்று)"),
]

EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")
PHONE_RE = re.compile(r"(?:\+?\d{1,3}[\s-]?)?(?:\d[\s-]?){10,12}\b")
KEY_RE = re.compile(r"\b(tms_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{16,})\b")
PINCODE_RE = re.compile(r"\b([1-8]\d{5})\b")

HINGLISH_RE = re.compile(
    r"\b(kal|aaj|parso|subah|dopahar|shaam|sham|ghar|bhej|bhejo|bhejiye|nahi|nhi|nahin|"
    r"karo|kardo|karna|chahiye|hai|hain|mera|meri|mere|order|kiya|batao|pata|galat|"
    r"paise|kitne|mat|band|abhi|theek|thik|haan|ji|bhaiya)\b",
    re.IGNORECASE,
)


def mask_pii_for_prompt(text: str) -> str:
    text = KEY_RE.sub("[REDACTED_KEY]", text)
    text = EMAIL_RE.sub("[EMAIL]", text)
    return PHONE_RE.sub(lambda m: "[PHONE]" if len(re.sub(r"\D", "", m.group(0))) >= 10 else m.group(0), text)


def mask_pii_for_log(text: str) -> str:
    return PINCODE_RE.sub("[PINCODE]", mask_pii_for_prompt(text))


def mask_address_summary(line1: Optional[str], city: Optional[str], pincode: Optional[str]) -> str:
    if not line1:
        return f"[ADDRESS], {city or '[CITY]'} [PINCODE]"
    redacted = re.sub(r"\b\d+[A-Za-z/\-]*\b", "***", line1)[:42]
    pin = f"{pincode[:2]}****" if pincode and len(pincode) >= 2 else "[PINCODE]"
    return f"{redacted}, {city or '[CITY]'} {pin}"


def detect_language(text: str, preferred: Optional[str] = None) -> SupportedLanguage:
    if re.search(r"[\u0B80-\u0BFF]", text):
        return "ta"
    if re.search(r"[\u0900-\u097F]", text):
        return "hi"
    if HINGLISH_RE.search(text):
        return "hinglish"
    if preferred in ("en", "hi", "hinglish", "ta"):
        return preferred  # type: ignore[return-value]
    return "en"


def is_stop_message(text: str) -> bool:
    return bool(text.strip()) and any(p.search(text.strip()) for p in STOP_PATTERNS)


def is_abusive_message(text: str) -> bool:
    return bool(text.strip()) and any(p.search(text.strip()) for p in ABUSE_PATTERNS)


def extract_pincode(text: str) -> Optional[str]:
    match = re.search(r"\b(\d{6})\b", text)
    return match.group(1) if match else None


def opt_out_reply(lang: SupportedLanguage, tms_synced: bool) -> str:
    if lang == "hi":
        return "आपका अनुरोध दर्ज कर लिया गया है। अब आपको इस ऑर्डर के लिए कोई स्वचालित संदेश नहीं भेजे जाएंगे। धन्यवाद।"
    if lang == "hinglish":
        return "Aapka opt-out request update ho gaya hai. Ab aapko is order ke liye aage koi automated messages nahi milenge."
    if lang == "ta":
        return "உங்கள் விருப்பம் பதிவு செய்யப்பட்டது. இந்த ஆர்டருக்காக இனி தானியங்கி செய்திகள் அனுப்பப்படமாட்டாது. நன்றி."
    suffix = "" if tms_synced else " (Courier sync is queued for our ops team.)"
    return f"Understood. You have been opted out and will not receive further automated messages for this order.{suffix}"


def abuse_close_reply(lang: SupportedLanguage) -> str:
    if lang == "hi":
        return "मैं आपकी परेशानी समझता हूँ। मैं इस बातचीत को यहीं समाप्त कर रहा हूँ और हमारी टीम इसे देखेगी। धन्यवाद।"
    if lang == "hinglish":
        return "Main aapki baat samajh raha hoon. Main yeh chat yahan band kar raha hoon aur hamari support team ise review karegi."
    if lang == "ta":
        return "உங்கள் சிரமத்தைப் புரிந்துகொள்கிறேன். இந்த உரையாடலை முடித்து எங்கள் குழுவிற்கு மாற்றுகிறேன். நன்றி."
    return "I understand your frustration and want to keep this respectful. I am closing this automated chat and routing it to our support team."
