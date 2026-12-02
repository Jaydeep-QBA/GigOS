/**
 * Reads the text of a UPI payment confirmation (the details copied from a payment app, or a bank's debit SMS) into the facts the
 * payout screen needs: amount, UTR, date and who was paid. It reads TEXT only. Reading a screenshot needs OCR, which is not built.
 * The result prefills the form; the person still checks it and presses save.
 */
import { datesInText } from './travel-parse.js';

export interface UpiReceipt {
  status: 'SUCCESS' | 'FAILED' | 'PENDING' | 'UNKNOWN';
  amountPaise?: number;
  /** The 12-digit UPI reference (UTR / RRN). */
  utr?: string;
  /** IST business date. */
  paidOn?: string;
  payee?: string;
  vpa?: string;
}

export function parseUpiReceipt(text: string, opts: { today: string }): UpiReceipt {
  const t = text.replace(/ /g, ' ');
  const out: UpiReceipt = { status: 'UNKNOWN' };

  if (/\b(fail(?:ed|ure)?|declined|unsuccessful|reversed|refunded)\b/i.test(t)) out.status = 'FAILED';
  else if (/\b(pending|processing|in progress|awaiting)\b/i.test(t)) out.status = 'PENDING';
  else if (/\b(success(?:ful(?:ly)?)?|completed|paid|sent|debited|transferred)\b/i.test(t)) out.status = 'SUCCESS';

  const amt = /(?:₹|\brs\.?|\binr\b)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(t) ?? /\b(?:amount|paid|sent|debited)\b[^\d\n]{0,15}([\d,]+(?:\.\d{1,2})?)/i.exec(t);
  if (amt) {
    const n = Number(amt[1]!.replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) out.amountPaise = Math.round(n * 100);
  }

  const labelled = /\b(?:UTR|RRN|UPI\s*(?:Ref(?:erence)?|Transaction|Txn)\s*(?:ID|No\.?|Number)?|Ref(?:erence)?\s*(?:ID|No\.?|Number)?|Transaction\s*ID|Txn\s*ID)\b[\s:.#-]*(\d{12})\b/i.exec(t)?.[1];
  const bare = [...t.matchAll(/\b(\d{12})\b/g)].map((m) => m[1]!);
  const utr = labelled ?? (bare.length === 1 ? bare[0] : undefined);
  if (utr) out.utr = utr;

  const d = datesInText(t, opts.today)[0];
  if (d) out.paidOn = d.date;

  const vpa = /\b([A-Za-z0-9._-]{2,}@[A-Za-z]{2,})\b/.exec(t)?.[1];
  if (vpa) out.vpa = vpa;
  const payee = /\b(?:paid\s+to|sent\s+to|transferred\s+to|to|payee|beneficiary)\b\s*:?\s*([A-Za-z][A-Za-z .'-]{1,40}?)(?=\s*(?:[,.\n(]|\bUPI\b|\bon\b|\bvia\b|\bref\b|\butr\b|[A-Za-z0-9._-]+@|$))/i.exec(t)?.[1]?.trim();
  if (payee && !/^(?:you|me|your)$/i.test(payee)) out.payee = payee;
  return out;
}
