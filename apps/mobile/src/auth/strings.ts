import type { ApiErrorCode } from './api';

export type Lang = 'en' | 'hi';

/** Auth-screen copy in English and Hindi (NFR-04: consent must be available in both). Draft wording. */
export const T = {
  en: {
    welcome: 'Your gigs, travel and money in one place',
    phoneLabel: 'Mobile number',
    phoneHint: '10-digit Indian mobile number',
    sendCode: 'Send code',
    codeSentWhatsapp: 'We sent a 6-digit code on WhatsApp',
    codeSentSms: 'We sent a 6-digit code by SMS',
    codeLabel: '6-digit code',
    verify: 'Verify',
    resend: 'Resend code',
    resendIn: (s: number) => `Resend in ${s}s`,
    changeNumber: 'Use a different number',
    createAccount: 'Create your account',
    stageName: 'Stage name (optional)',
    dob: 'Date of birth (DD/MM/YYYY)',
    language: 'Language',
    consentHeading: 'Your choices',
    consentIntro: 'Choose what StageLedger may do. Only the first one is needed to use the app.',
    required: 'Required',
    continue: 'Create account',
    dobFormat: 'Enter your date of birth as DD/MM/YYYY',
    dobFuture: 'Date of birth cannot be in the future',
    under18: 'StageLedger is for people aged 18 and over.',
    needCore: 'You need to agree to the first item to use the app',
  },
  hi: {
    welcome: 'आपके गिग, यात्रा और पैसे — एक जगह',
    phoneLabel: 'मोबाइल नंबर',
    phoneHint: '10 अंकों का भारतीय मोबाइल नंबर',
    sendCode: 'कोड भेजें',
    codeSentWhatsapp: 'हमने WhatsApp पर 6 अंकों का कोड भेजा है',
    codeSentSms: 'हमने SMS से 6 अंकों का कोड भेजा है',
    codeLabel: '6 अंकों का कोड',
    verify: 'सत्यापित करें',
    resend: 'कोड दोबारा भेजें',
    resendIn: (s: number) => `${s} सेकंड में दोबारा भेजें`,
    changeNumber: 'दूसरा नंबर इस्तेमाल करें',
    createAccount: 'अपना खाता बनाएँ',
    stageName: 'मंच का नाम (वैकल्पिक)',
    dob: 'जन्म तिथि (DD/MM/YYYY)',
    language: 'भाषा',
    consentHeading: 'आपकी पसंद',
    consentIntro: 'चुनें कि StageLedger क्या कर सकता है। ऐप चलाने के लिए सिर्फ़ पहला ज़रूरी है।',
    required: 'ज़रूरी',
    continue: 'खाता बनाएँ',
    dobFormat: 'जन्म तिथि DD/MM/YYYY में लिखें',
    dobFuture: 'जन्म तिथि भविष्य की नहीं हो सकती',
    under18: 'StageLedger 18 वर्ष और उससे अधिक उम्र के लोगों के लिए है।',
    needCore: 'ऐप इस्तेमाल करने के लिए पहले विकल्प पर सहमति ज़रूरी है',
  },
} as const;

const ERRORS: Record<Lang, Partial<Record<ApiErrorCode, string>> & { default: string }> = {
  en: {
    INVALID_PHONE: 'Enter a valid Indian mobile number',
    RATE_LIMITED: 'Too many codes requested. Please wait before trying again.',
    LOCKED: 'Too many wrong codes. Try again in a few minutes.',
    INVALID: 'That code is not correct or has expired',
    DELIVERY_FAILED: 'We could not send a code. Please try again.',
    AGE_GATE: 'StageLedger is for people aged 18 and over.',
    ALREADY_REGISTERED: 'This number already has an account. Sign in instead.',
    INVALID_SIGNUP_TOKEN: 'Your verification expired. Please verify your number again.',
    NETWORK: 'No internet connection. Please try again.',
    default: 'Something went wrong. Please try again.',
  },
  hi: {
    INVALID_PHONE: 'सही भारतीय मोबाइल नंबर दर्ज करें',
    RATE_LIMITED: 'बहुत ज़्यादा कोड माँगे गए। कृपया थोड़ी देर बाद कोशिश करें।',
    LOCKED: 'बहुत ज़्यादा गलत कोड। कुछ मिनट बाद कोशिश करें।',
    INVALID: 'कोड गलत है या समाप्त हो गया है',
    DELIVERY_FAILED: 'हम कोड नहीं भेज पाए। कृपया दोबारा कोशिश करें।',
    AGE_GATE: 'StageLedger 18 वर्ष और उससे अधिक उम्र के लोगों के लिए है।',
    ALREADY_REGISTERED: 'इस नंबर का खाता पहले से है। साइन इन करें।',
    INVALID_SIGNUP_TOKEN: 'आपका सत्यापन समाप्त हो गया। कृपया नंबर दोबारा सत्यापित करें।',
    NETWORK: 'इंटरनेट नहीं है। कृपया दोबारा कोशिश करें।',
    default: 'कुछ गड़बड़ हुई। कृपया दोबारा कोशिश करें।',
  },
};

export function errorMessage(code: ApiErrorCode, lang: Lang): string {
  return ERRORS[lang][code] ?? ERRORS[lang].default;
}
