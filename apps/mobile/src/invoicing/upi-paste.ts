import { parseUpiReceipt } from '@stageledger/domain';

export interface PastedPayment {
  /** What to fill into the form. Empty strings leave a field as it is. */
  utr: string;
  amountRupees: string;
  paidOn: string | null;
  /** Things the person should look at before saving. */
  warnings: string[];
  /** False when the text says the payment did not go through, or has nothing we can use. */
  usable: boolean;
}

const rupees = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));

/**
 * Fills the "record the UTR" form from payment details the person copied out of their UPI app or a bank SMS.
 * `remainingPaise` is what is still owed on the line, so a payment for a different amount is flagged, not hidden.
 */
export function readPastedPayment(text: string, remainingPaise: number, today: string): PastedPayment {
  const r = parseUpiReceipt(text, { today });
  const warnings: string[] = [];
  if (r.status === 'FAILED') return { utr: '', amountRupees: '', paidOn: null, warnings: ['This says the payment failed. Do not record it.'], usable: false };
  if (r.status === 'PENDING') warnings.push('This payment still shows as pending. Record it once it succeeds.');
  if (!r.utr && r.amountPaise === undefined) return { utr: '', amountRupees: '', paidOn: null, warnings: ['We could not find a UTR or an amount in that text.'], usable: false };
  if (!r.utr) warnings.push('No UTR found. Copy it from the payment app.');
  if (r.amountPaise !== undefined && r.amountPaise !== remainingPaise) warnings.push(r.amountPaise > remainingPaise ? `This is more than the ₹${rupees(remainingPaise)} still owed.` : `This is less than the ₹${rupees(remainingPaise)} still owed, so it will be recorded as a part payment.`);
  if (r.paidOn && r.paidOn > today) warnings.push('The date is in the future. Check it.');
  return { utr: r.utr ?? '', amountRupees: r.amountPaise !== undefined ? rupees(r.amountPaise) : '', paidOn: r.paidOn ?? null, warnings, usable: true };
}
