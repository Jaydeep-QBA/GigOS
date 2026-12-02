import { describe, expect, it } from 'vitest';
import { parseUpiReceipt } from '../src/upi-receipt.js';

const today = '2027-03-01';

describe('UPI payment text', () => {
  it('reads a payment app confirmation', () => {
    const r = parseUpiReceipt(`Payment successful\n₹12,500\nPaid to Rohan Mehta\nrohan@okhdfc\nUPI transaction ID: 427183905612\n28 Feb 2027, 10:42 PM`, { today });
    expect(r).toEqual({ status: 'SUCCESS', amountPaise: 1_250_000, utr: '427183905612', paidOn: '2027-02-28', payee: 'Rohan Mehta', vpa: 'rohan@okhdfc' });
  });

  it('reads a bank debit message', () => {
    const r = parseUpiReceipt('Rs.4,000.50 debited from A/c XX1234 on 01-03-2027 and credited to meera@ybl. UPI Ref 700011223344.', { today });
    expect(r).toMatchObject({ status: 'SUCCESS', amountPaise: 400_050, utr: '700011223344', paidOn: '2027-03-01', vpa: 'meera@ybl' });
  });

  it('will not call a failed or pending payment a success', () => {
    expect(parseUpiReceipt('Payment failed ₹500 UTR 123456789012', { today }).status).toBe('FAILED');
    expect(parseUpiReceipt('₹500 payment pending UTR 123456789012', { today }).status).toBe('PENDING');
  });

  it('does not guess a UTR when several 12-digit numbers appear and none is labelled', () => {
    expect(parseUpiReceipt('₹100 sent. 111122223333 and 444455556666', { today }).utr).toBeUndefined();
    expect(parseUpiReceipt('₹100 sent. Ref 111122223333 card 444455556666', { today }).utr).toBe('111122223333');
  });

  it('returns what it can for unrelated text', () => {
    expect(parseUpiReceipt('see you at the venue', { today })).toEqual({ status: 'UNKNOWN' });
  });
});
