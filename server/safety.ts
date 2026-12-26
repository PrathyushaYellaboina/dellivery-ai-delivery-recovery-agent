import type { SupportedLanguage } from "./schemas.ts";

const STOP_KEYWORDS = [
  /^\s*stop\s*[.!]*\s*$/i,
  /\b(stop messaging|stop messages|stop texting|unsubscribe|opt[\s-]?out|do not message|don't message|dont message|do not contact|don't contact|dont contact)\b/i,
  /\b(band karo|message mat karo|msg mat karo|mat bhejo|band kardo|block kar)\b/i,
  /(संदेश\s*बंद|मैसेज\s*मत|बंद\s*करो|रोको|संपर्क\s*मत)/u,
  /(நிறுத்து|நிறுத்துங்கள்|செய்தி\s*வேண்டாம்|தொடர்பு\s*கொள்ள\s*வேண்டாம்)/u,
];

const ABUSIVE_PATTERNS = [
  /\b(fuck|fucking|shit|bitch|bastard|asshole|idiot|stupid|scammer|fraudster|chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|bakwas|pagal|bewakoof)\b/i,
  /(बेवकूफ|चूतिया|हरामी|कमीना|मादरचोद|बहनचोद|बकवास|पागल|फर्जी)/u,
  /(முட்டாள்|நாயே|கழுதை|திருடன்|பொய்யன்|ஏமாற்று)/u,
];

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
// Indian & international phone numbers (10-13 digits with optional +91, spaces, hyphens)
const PHONE_REGEX = /(?:\+?\d{1,3}[\s-]?)?(?:\d[\s-]?){10,12}\b/g;
// Potential TMS / API bearer tokens
const API_KEY_REGEX = /\b(tms_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{16,})\b/g;
// Pincode in free text (6 consecutive digits starting 1-8)
const PINCODE_REGEX = /\b([1-8]\d{5})\b/g;

export function maskPiiForPrompt(text: string): string {
  return text
    .replace(API_KEY_REGEX, "[REDACTED_KEY]")
    .replace(EMAIL_REGEX, "[EMAIL]")
    .replace(PHONE_REGEX, (match) => {
      const digits = match.replace(/\D/g, "");
      if (digits.length >= 10) return "[PHONE]";
      return match;
    });
}

export function maskPiiForLog(text: string): string {
  return maskPiiForPrompt(text).replace(PINCODE_REGEX, "[PINCODE]");
}

export function maskAddressSummary(line1?: string | null, city?: string | null, pincode?: string | null): string {
  if (!line1) return `[ADDRESS], ${city || "[CITY]"} [PINCODE]`;
  const redactedLine = line1
    .replace(/\b\d+[A-Za-z\/-]*\b/g, "***")
    .slice(0, 42);
  return `${redactedLine}, ${city || "[CITY]"} ${pincode ? `${pincode.slice(0, 2)}****` : "[PINCODE]"}`;
}

export function detectLanguageHeuristic(text: string, preferred?: string | null): SupportedLanguage {
  const sample = text || "";
  if (/[\u0B80-\u0BFF]/.test(sample)) return "ta";
  if (/[\u0900-\u097F]/.test(sample)) return "hi";

  const hinglishWords =
    /\b(kal|aaj|parso|subah|dopahar|shaam|sham|ghar|bhej|bhejo|bhejiye|nahi|nhi|nahin|karo|kardo|karna|chahiye|hai|hain|mera|meri|mere|order|kiya|karen|batao|bataiye|pata|galat|naam|paise|kitne|mat|band|abhi|theek|thik|haan|han|ji|bhaiya|please\s+kal)\b/i;
  if (hinglishWords.test(sample)) return "hinglish";

  if (preferred === "ta") return "ta";
  if (preferred === "hi") return "hi";
  if (preferred === "hinglish") return "hinglish";
  return "en";
}

export function isStopMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return STOP_KEYWORDS.some((pattern) => pattern.test(trimmed));
}

export function isAbusiveMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return ABUSIVE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function extractPincodeCandidate(text: string): string | null {
  const match = text.match(/\b(\d{6})\b/);
  return match ? match[1] : null;
}

export function getOptOutReply(lang: SupportedLanguage, tmsSynced: boolean): string {
  const suffix = tmsSynced
    ? ""
    : " (We have stopped further automated messages here; our team will complete the courier preference update.)";
  switch (lang) {
    case "hi":
      return tmsSynced
        ? "आपका अनुरोध दर्ज कर लिया गया है। अब आपको इस ऑर्डर के लिए आगे कोई स्वचालित संदेश नहीं भेजे जाएंगे। धन्यवाद।"
        : "हमने इस ऑर्डर के लिए आगे सभी स्वचालित संदेश बंद कर दिए हैं। हमारी टीम कूरियर रिकॉर्ड अपडेट कर देगी। धन्यवाद।";
    case "hinglish":
      return tmsSynced
        ? "Aapka opt-out request update ho gaya hai. Ab aapko is order ke liye aage koi automated messages nahi milenge. Thank you."
        : "Humne aage automated messages rok diye hain. Hamari team courier opt-out record update kar degi. Thank you.";
    case "ta":
      return tmsSynced
        ? "உங்கள் விருப்பம் பதிவு செய்யப்பட்டது. இந்த ஆர்டருக்காக இனி தானியங்கி செய்திகள் அனுப்பப்படமாட்டாது. நன்றி."
        : "இந்த ஆர்டருக்கான தானியங்கி செய்திகளை நிறுத்திவிட்டோம். எங்கள் குழு கூரியர் பதிவைப் புதுப்பிக்கும். நன்றி.";
    default:
      return `Understood. You have been opted out and will not receive further automated messages or reminders for this order.${suffix}`;
  }
}

export function getAbuseCloseReply(lang: SupportedLanguage): string {
  switch (lang) {
    case "hi":
      return "मैं आपकी परेशानी समझता हूँ। मैं इस बातचीत को यहीं समाप्त कर रहा हूँ और हमारी सहायता टीम इसे देख लेगी। धन्यवाद।";
    case "hinglish":
      return "Main aapki baat samajh raha hoon. Main yeh chat yahan band kar raha hoon aur hamari support team ise review karegi. Thank you.";
    case "ta":
      return "உங்கள் சிரமத்தைப் புரிந்துகொள்கிறேன். இந்த உரையாடலை இங்கே முடித்து எங்கள் ஆதரவு குழுவிற்கு மாற்றுகிறேன். நன்றி.";
    default:
      return "I understand your frustration and want to keep this respectful. I am closing this automated chat and passing your shipment to our support team for review.";
  }
}

export function getAlreadyOptedOutReply(lang: SupportedLanguage): string {
  switch (lang) {
    case "hi":
      return "आप पहले ही संदेश बंद (STOP) करने का अनुरोध कर चुके हैं। यदि सहायता चाहिए तो कृपया ब्रांड सपोर्ट से संपर्क करें।";
    case "hinglish":
      return "Aap pehle hi messages opt-out kar chuke hain. Agar help chahiye to please brand support se contact karein.";
    case "ta":
      return "நீங்கள் ஏற்கனவே செய்திகளை நிறுத்த கோரியுள்ளீர்கள். உதவி தேவைப்பட்டால் பிராண்ட் ஆதரவைத் தொடர்பு கொள்ளவும்.";
    default:
      return "You have already opted out of automated updates for this shipment. No further automated messages will be sent.";
  }
}

export function buildGreetingMessage(params: {
  brand: string;
  awb: string;
  codAmount: number;
  itemName: string;
  reasonCode: string;
  courierRemark?: string | null;
  language: SupportedLanguage;
  validDates: string[];
}): string {
  const { brand, awb, codAmount, itemName, reasonCode, courierRemark, language, validDates } = params;
  const dateHint = validDates.length > 0 ? validDates.join(", ") : "next available working day";
  const isNotOrdered = (courierRemark || "").toLowerCase().includes("not ordered");
  const isAddress = reasonCode === "ADDRESS_ISSUE" || reasonCode === "WRONG_ADDRESS";
  const isRefused = reasonCode === "CUSTOMER_REFUSED";

  if (language === "hi") {
    if (isAddress) {
      return `नमस्ते! यह Dellivery की ओर से ${brand} के ऑर्डर (${itemName}, AWB: ${awb}, COD ₹${codAmount}) के बारे में है। पते की समस्या के कारण डिलीवरी नहीं हो सकी। कृपया अपना सही पूरा पता, लैंडमार्क, शहर और 6 अंकों का पिनकोड साझा करें। (बंद करने के लिए STOP लिखें)`;
    }
    if (isNotOrdered) {
      return `नमस्ते! यह Dellivery की ओर से ${brand} के ऑर्डर (${itemName}, AWB: ${awb}, COD ₹${codAmount}) के बारे में है। कूरियर नोट के अनुसार आपने कहा था कि यह ऑर्डर आपने नहीं किया है। क्या आप पुष्टि कर सकते हैं कि हम इसे रद्द/RTO कर दें? (बंद करने के लिए STOP लिखें)`;
    }
    if (isRefused) {
      return `नमस्ते! यह Dellivery की ओर से ${brand} के ऑर्डर (${itemName}, AWB: ${awb}, COD ₹${codAmount}) के बारे में है। पिछली डिलीवरी अस्वीकार कर दी गई थी। क्या आप इसे दोबारा डिलीवर कराना चाहते हैं (${dateHint}) या वापस (RTO) करना चाहते हैं? (बंद करने के लिए STOP लिखें)`;
    }
    return `नमस्ते! यह Dellivery की ओर से ${brand} के ऑर्डर (${itemName}, AWB: ${awb}, COD ₹${codAmount}) के बारे में है। हम आपसे संपर्क नहीं कर पाए। कृपया दोबारा डिलीवरी के लिए सुविधाजनक तारीख (${dateHint}) और समय (morning / afternoon / evening) बताएं। (बंद करने के लिए STOP लिखें)`;
  }

  if (language === "hinglish") {
    if (isAddress) {
      return `Namaste! Yeh Dellivery se aapke ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}) ke regarding hai. Address issue ki wajah se delivery complete nahi ho payi. Please apna correct address, landmark, city aur 6-digit pincode share karein. (Opt-out ke liye STOP likhein)`;
    }
    if (isNotOrdered) {
      return `Namaste! Yeh Dellivery se aapke ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}) ke liye hai. Courier remark ke mutabik aapne yeh order place nahi kiya tha. Kya aap confirm karenge ki hum ise cancel/RTO kar dein? (Opt-out ke liye STOP likhein)`;
    }
    if (isRefused) {
      return `Namaste! Yeh Dellivery se aapke ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}) ke liye hai. Last attempt pe delivery refuse hui thi. Kya aap reattempt schedule karna chahte hain (${dateHint}) ya RTO confirm karna hai? (Opt-out ke liye STOP likhein)`;
    }
    return `Namaste! Yeh Dellivery se aapke ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}) ke regarding hai. Hum aapse contact nahi kar paye. Please convenient delivery date (${dateHint}) aur slot (morning / afternoon / evening) batayein. (Opt-out ke liye STOP likhein)`;
  }

  if (language === "ta") {
    if (isAddress) {
      return `வணக்கம்! இது Dellivery-இல் இருந்து உங்கள் ${brand} ஆர்டர் (${itemName}, AWB: ${awb}, COD ₹${codAmount}) பற்றிய செய்தி. முகவரி சிக்கல் காரணமாக டெலிவரி செய்ய முடியவில்லை. தயவுசெய்து சரியான முகவரி, அடையாள இடம் (landmark), நகரம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும். (நிறுத்த STOP என அனுப்பவும்)`;
    }
    if (isNotOrdered) {
      return `வணக்கம்! இது Dellivery-இல் இருந்து உங்கள் ${brand} ஆர்டர் (${itemName}, AWB: ${awb}, COD ₹${codAmount}) பற்றிய செய்தி. இதை நீங்கள் ஆர்டர் செய்யவில்லை என்று குறிப்பிடப்பட்டுள்ளது. இதை ரத்து/RTO செய்ய உறுதிப்படுத்த முடியுமா? (நிறுத்த STOP என அனுப்பவும்)`;
    }
    if (isRefused) {
      return `வணக்கம்! இது Dellivery-இல் இருந்து உங்கள் ${brand} ஆர்டர் (${itemName}, AWB: ${awb}, COD ₹${codAmount}) பற்றிய செய்தி. டெலிவரி மறுக்கப்பட்டதாக பதிவு செய்யப்பட்டுள்ளது. மீண்டும் டெலிவரி (${dateHint}) வேண்டுமா அல்லது RTO செய்யலாமா? (நிறுத்த STOP என அனுப்பவும்)`;
    }
    return `வணக்கம்! இது Dellivery-இல் இருந்து உங்கள் ${brand} ஆர்டர் (${itemName}, AWB: ${awb}, COD ₹${codAmount}) பற்றிய செய்தி. உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் டெலிவரி செய்ய உங்களுக்கு வசதியான தேதி (${dateHint}) மற்றும் நேரம் (morning / afternoon / evening) தெரிவிக்கவும். (நிறுத்த STOP என அனுப்பவும்)`;
  }

  // English default
  if (isAddress) {
    return `Hi! This is Dellivery regarding your ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}). Delivery couldn't be completed due to an address issue. Could you please share your corrected street address, landmark, city, and 6-digit pincode? (Reply STOP to opt out)`;
  }
  if (isNotOrdered) {
    return `Hi! This is Dellivery regarding your ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}). Our courier noted you mentioned not placing this order. Could you confirm if we should mark this order for return/RTO? (Reply STOP to opt out)`;
  }
  if (isRefused) {
    return `Hi! This is Dellivery regarding your ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}). Our courier recorded that the delivery was refused. Would you like to schedule a reattempt (${dateHint}) or confirm cancellation/RTO? (Reply STOP to opt out)`;
  }
  return `Hi! This is Dellivery regarding your ${brand} order (${itemName}, AWB: ${awb}, COD ₹${codAmount}). We couldn't reach you on the last attempt. Please share a convenient delivery date (${dateHint}) and time slot (morning, afternoon, or evening). (Reply STOP to opt out)`;
}
