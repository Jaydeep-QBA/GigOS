import { formatDateIN } from './dates.js';
import { formatINR, type Paise } from './money.js';

/**
 * The gentle s.43B(h) payment notice (US-08.09): short, polite, factual. It is a courtesy, not a demand: it states
 * what is outstanding and why speed matters to the buyer's own tax position, and offers the way to pay.
 * Wording is pending lawyer/CA review (OQ-20).
 */
export const GENTLE_TEMPLATE = 'msme_gentle_notice_v1';

/** Do not send another within this many days of the last one. */
export const NOTICE_COOLDOWN_DAYS = 7;

export interface GentleNoticeInput {
  supplierName: string;
  clientName: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  outstanding: Paise;
  daysOverdue: number;
  /** Amount-locked UPI link for the outstanding amount, when UPI is usable. */
  upiUri: string | null;
}

export interface GentleNotice {
  subject: string;
  /** Editable email text. */
  body: string;
  /** WhatsApp goes out as an approved template, so its text is fixed. */
  whatsappTemplate: typeof GENTLE_TEMPLATE;
  whatsappParams: string[];
  whatsappText: string;
}

export function gentleNotice(i: GentleNoticeInput): GentleNotice {
  const amt = formatINR(i.outstanding);
  const due = formatDateIN(i.dueDate);
  const fixed = `Hello ${i.clientName}, invoice ${i.invoiceNumber} for ${amt} was due on ${due} and is now ${i.daysOverdue} days overdue. ${i.supplierName} is registered under Udyam as a micro or small enterprise: under section 43B(h) of the Income-tax Act, 1961, a payment to such an enterprise that is not made within the time allowed by section 15 of the MSMED Act, 2006 cannot be claimed as a deduction for the year. Please share the payment date or reference if you have already paid. — ${i.supplierName}`;
  const body = [
    `Dear ${i.clientName},`,
    '',
    `A friendly reminder that invoice ${i.invoiceNumber} dated ${formatDateIN(i.invoiceDate)} for ${amt} was due on ${due} and is now ${i.daysOverdue} days overdue. The invoice is attached.`,
    '',
    `${i.supplierName} is registered under Udyam as a micro or small enterprise. Under section 43B(h) of the Income-tax Act, 1961, an amount owed to such an enterprise that is not paid within the time allowed by section 15 of the MSMED Act, 2006 cannot be claimed as a deduction for the year. We would like to help you avoid that.`,
    '',
    i.upiUri ? `You can pay ${amt} by scanning the UPI QR on the attached invoice, or with this link: ${i.upiUri}` : 'Payment details are on the attached invoice.',
    '',
    'If you have already paid, please ignore this note and share the payment date or reference so we can update our books.',
    '',
    'Thank you,',
    i.supplierName,
  ].join('\n');
  return {
    subject: `Gentle reminder: invoice ${i.invoiceNumber} (${amt}) is overdue`,
    body,
    whatsappTemplate: GENTLE_TEMPLATE,
    whatsappParams: [i.clientName, i.invoiceNumber, amt, String(i.daysOverdue), i.supplierName],
    whatsappText: fixed,
  };
}
