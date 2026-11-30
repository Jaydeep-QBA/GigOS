import { describe, expect, it } from 'vitest';
import { demandNotice, interestCsv, ledgerCsv, msmeInterest, odrEligibility, odrFiles } from '../src/index.js';

const ok = { msmeEligible: true, buyerCountry: 'IN', state: 'MSME_BREACH' as const, daysSinceInvoice: 100, outstanding: 6_500_000, hasUdyamCertificate: true };

describe('who can export the ODR pack (US-08.08 AC-4)', () => {
  it('a breached, eligible, unpaid invoice with a certificate can', () => expect(odrEligibility(ok)).toEqual({ ok: true }));
  it('blocks, with the reason, when Udyam post-dates the invoice or the buyer is foreign', () => {
    expect(odrEligibility({ ...ok, msmeEligible: false, msmeReason: 'Udyam registration is dated after the contract/invoice' })).toEqual({ ok: false, reason: 'Udyam registration is dated after the contract/invoice' });
    expect(odrEligibility({ ...ok, buyerCountry: 'US' })).toMatchObject({ ok: false, reason: expect.stringMatching(/outside|only to buyers in India/) });
  });
  it('blocks before the 45-day limit, and says how long is left', () => {
    expect(odrEligibility({ ...ok, state: 'OVERDUE', daysSinceInvoice: 40 })).toEqual({ ok: false, reason: 'Payment is not yet past the 45-day statutory limit — about 6 more days' });
    expect(odrEligibility({ ...ok, state: 'NOT_DUE', daysSinceInvoice: 10 }).ok).toBe(false);
  });
  it('blocks when paid, or when the certificate is missing', () => {
    expect(odrEligibility({ ...ok, outstanding: 0 })).toMatchObject({ ok: false });
    expect(odrEligibility({ ...ok, hasUdyamCertificate: false })).toEqual({ ok: false, reason: 'Upload your Udyam certificate first — the portal needs it' });
  });
});

describe('demand notice (US-08.08 AC-2)', () => {
  const c = { supplierName: 'The Kaveri Collective LLP', supplierAddress: 'Bengaluru', udyamNumber: 'UDYAM-KR-03-0148920', clientName: 'Percept Live', clientAddress: 'Lower Parel, Mumbai', invoiceNumber: 'INV-2026-27/001', invoiceDate: '2026-11-30', dueDate: '2027-01-14', asOf: '2027-03-13', principal: 6_500_000, interest: 178_100, daysOverdue: 58, annualRateBps: 1725 };
  it('states the figures and the law, with an editable cover paragraph', () => {
    const n = demandNotice(c);
    expect(n.to).toBe('Percept Live, Lower Parel, Mumbai');
    expect(n.subject).toMatch(/sections 15 and 16 of the MSMED Act, 2006 — invoice INV-2026-27\/001/);
    expect(n.details.join(' ')).toMatch(/Principal outstanding: ₹65,000/);
    expect(n.details.join(' ')).toMatch(/Total claimable as of 13 Mar 2027: ₹66,781/);
    expect(n.details.join(' ')).toMatch(/17.25% a year/);
    expect(n.cover).toMatch(/within 15 days/);
    expect(demandNotice(c, '  Please clear this at the earliest.  ').cover).toBe('Please clear this at the earliest.');
  });
});

describe('pack documents', () => {
  it('interest CSV has one row per monthly rest and a total', () => {
    const r = msmeInterest({ principal: 10_000_000, dueDate: '2026-12-31', asOf: '2027-02-28' });
    const lines = interestCsv(r.schedule, 10_000_000).trim().split('\n');
    expect(lines[0]).toBe('From,To,Basis,Opening balance (INR),Interest (INR),Closing balance (INR)');
    expect(lines).toHaveLength(1 + r.schedule.length + 1);
    expect(lines.at(-1)).toBe('Total,,,100000.00,2895.66,102895.66');
  });
  it('ledger CSV keeps a running balance of what is owed', () => {
    const l = ledgerCsv([
      { date: '2026-11-30', kind: 'INVOICE', reference: 'INV-1', amount: 16_590_000 },
      { date: '2026-12-20', kind: 'PAYMENT', reference: 'UTR1', amount: 5_000_000 },
    ]).trim().split('\n');
    expect(l[1]).toBe('2026-11-30,Invoice,INV-1,165900.00,0.00,165900.00');
    expect(l[2]).toBe('2026-12-20,Payment received,UTR1,0.00,50000.00,115900.00');
  });
  it('the file list follows the numbered layout', () => {
    expect(odrFiles('INV-2026-27/001').map((f) => f.path)).toEqual(['00_README.txt', '01_Udyam_Certificate.pdf', '02_Tax_Invoice_INV-2026-27_001.pdf', '03_Delivery_Proof.csv', '04_Sec16_Interest_Calc.csv', '05_Legal_Demand_Notice.pdf', '06_Ledger_Extract.csv', 'MANIFEST_SHA256.txt']);
  });
});
