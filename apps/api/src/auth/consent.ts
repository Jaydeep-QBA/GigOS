import { createHmac } from 'node:crypto';

/**
 * DPDP consent notice (US-01.01): standalone, English or Hindi, one toggle per purpose, none pre-ticked.
 * ⚠ DRAFT WORDING — the DPO / counsel must approve text before launch (plan gate G9). Any change to the text
 * must bump NOTICE_VERSION so users re-consent to the affected purposes.
 */
export const NOTICE_VERSION = 'v1-draft';

export const PURPOSES = [
  'CORE_ACCOUNT',
  'INGESTION_AI',
  'VOICE_TRANSCRIPTION',
  'GOOGLE_CALENDAR',
  'CLIENT_PAYMENT_REMINDERS',
  'PRODUCT_ANALYTICS',
] as const;
export type Purpose = (typeof PURPOSES)[number];

export const REQUIRED_PURPOSES: readonly Purpose[] = ['CORE_ACCOUNT'];

export const NOTICE: Record<'en' | 'hi', Record<Purpose, { title: string; description: string }>> = {
  en: {
    CORE_ACCOUNT: { title: 'Your account and schedule', description: 'Store your profile, gigs, travel and invoices so the app can work. Required to use StageLedger.' },
    INGESTION_AI: { title: 'Read forwarded messages and files', description: 'Process WhatsApp, email and files you forward to create draft gigs, tickets and receipts. You approve every draft.' },
    VOICE_TRANSCRIPTION: { title: 'Transcribe voice notes', description: 'Send voice notes you forward to a speech-to-text service in India to turn them into text.' },
    GOOGLE_CALENDAR: { title: 'Sync with Google Calendar', description: 'Create a separate calendar for your gigs and read only your busy/free times to spot clashes.' },
    CLIENT_PAYMENT_REMINDERS: { title: 'Payment reminders to your clients', description: 'Send reminders about unpaid invoices to your clients by email and WhatsApp, in your name.' },
    PRODUCT_ANALYTICS: { title: 'Help us improve the app', description: 'Share anonymous usage statistics about how features are used.' },
  },
  hi: {
    CORE_ACCOUNT: { title: 'आपका खाता और शेड्यूल', description: 'ऐप चलाने के लिए आपकी प्रोफ़ाइल, गिग, यात्रा और इनवॉइस सहेजना। StageLedger इस्तेमाल करने के लिए ज़रूरी।' },
    INGESTION_AI: { title: 'फ़ॉरवर्ड किए गए संदेश और फ़ाइलें पढ़ना', description: 'आपके फ़ॉरवर्ड किए WhatsApp, ईमेल और फ़ाइलों से गिग, टिकट और रसीद के ड्राफ़्ट बनाना। हर ड्राफ़्ट आप मंज़ूर करते हैं।' },
    VOICE_TRANSCRIPTION: { title: 'वॉइस नोट को टेक्स्ट में बदलना', description: 'फ़ॉरवर्ड किए वॉइस नोट को भारत में स्थित स्पीच-टू-टेक्स्ट सेवा को भेजकर टेक्स्ट बनाना।' },
    GOOGLE_CALENDAR: { title: 'Google Calendar से सिंक', description: 'आपके गिग के लिए अलग कैलेंडर बनाना और टकराव पकड़ने के लिए सिर्फ़ आपका व्यस्त/खाली समय पढ़ना।' },
    CLIENT_PAYMENT_REMINDERS: { title: 'आपके क्लाइंट को भुगतान रिमाइंडर', description: 'बिना चुकाए इनवॉइस के रिमाइंडर आपके नाम से क्लाइंट को ईमेल और WhatsApp पर भेजना।' },
    PRODUCT_ANALYTICS: { title: 'ऐप बेहतर बनाने में मदद', description: 'फ़ीचर के इस्तेमाल के बारे में गुमनाम आँकड़े साझा करना।' },
  },
};

export function isPurpose(s: string): s is Purpose {
  return (PURPOSES as readonly string[]).includes(s);
}

/** Salted hash so the consent log proves origin without storing a raw IP address (DPDP data minimisation). */
export function hashIp(ip: string | undefined, secret: string): string | null {
  return ip ? createHmac('sha256', secret).update(ip).digest('hex').slice(0, 32) : null;
}
