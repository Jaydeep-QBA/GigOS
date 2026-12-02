import { describe, expect, it } from 'vitest';
import { readPastedPayment } from '../src/invoicing/upi-paste';

const today = '2027-03-01';

describe('pasting payment details into the payout form', () => {
  it('fills the UTR, amount and date, with no warnings when the amount matches', () => {
    const r = readPastedPayment('Payment successful ₹12,500 Paid to Rohan UPI transaction ID: 427183905612 28 Feb 2027', 1_250_000, today);
    expect(r).toEqual({ utr: '427183905612', amountRupees: '12500', paidOn: '2027-02-28', warnings: [], usable: true });
  });

  it('flags a part payment and an overpayment instead of hiding them', () => {
    expect(readPastedPayment('Paid ₹5,000.50 UTR 427183905612', 1_250_000, today).warnings).toEqual(['This is less than the ₹12500 still owed, so it will be recorded as a part payment.']);
    expect(readPastedPayment('Paid ₹20,000 UTR 427183905612', 1_250_000, today).warnings).toEqual(['This is more than the ₹12500 still owed.']);
  });

  it('refuses a failed payment and says when there is nothing to read', () => {
    expect(readPastedPayment('Payment failed ₹500', 50_000, today)).toMatchObject({ usable: false, warnings: ['This says the payment failed. Do not record it.'] });
    expect(readPastedPayment('see you soon', 50_000, today)).toMatchObject({ usable: false });
  });

  it('asks for the UTR when only the amount was copied, and waits for a pending payment', () => {
    expect(readPastedPayment('Paid ₹500', 50_000, today)).toMatchObject({ utr: '', amountRupees: '500', warnings: ['No UTR found. Copy it from the payment app.'], usable: true });
    expect(readPastedPayment('₹500 pending UTR 427183905612', 50_000, today).warnings).toContain('This payment still shows as pending. Record it once it succeeds.');
  });
});
