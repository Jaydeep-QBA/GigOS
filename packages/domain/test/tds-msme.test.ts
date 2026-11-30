import { describe, expect, it } from 'vitest';
import { checkCredit, expectedTds } from '../src/tds.js';
import { msmeDueDate, msmeEligibility, msmeInterest, overdueState } from '../src/msme.js';
import { rupees } from '../src/money.js';

describe('expected TDS (US-08.01)', () => {
  it('10% professional on the pre-GST base once over ₹50,000', () => {
    const r = expectedTds({ nature: 'PROFESSIONAL', clientHasTan: true, base: rupees(100000), priorFyBilledToClient: 0 });
    expect(r).toMatchObject({ applies: true, amount: rupees(10000), rateBps: 1000 });
  });
  it('nothing below the annual threshold', () => {
    const r = expectedTds({ nature: 'PROFESSIONAL', clientHasTan: true, base: rupees(30000), priorFyBilledToClient: rupees(15000) });
    expect(r.applies).toBe(false);
  });
  it('threshold counts earlier billing to the same TAN this FY', () => {
    const r = expectedTds({ nature: 'PROFESSIONAL', clientHasTan: true, base: rupees(30000), priorFyBilledToClient: rupees(25000) });
    expect(r.amount).toBe(rupees(3000));
  });
  it('194C single-payment threshold', () => {
    expect(expectedTds({ nature: 'CONTRACT_OTHER', clientHasTan: true, base: rupees(35000), priorFyBilledToClient: 0 }).amount).toBe(rupees(700));
    expect(expectedTds({ nature: 'CONTRACT_OTHER', clientHasTan: true, base: rupees(25000), priorFyBilledToClient: 0 }).applies).toBe(false);
  });
  it('no TDS from clients without a TAN', () => {
    expect(expectedTds({ nature: 'PROFESSIONAL', clientHasTan: false, base: rupees(500000), priorFyBilledToClient: 0 }).applies).toBe(false);
  });
});

describe('bank credit vs expected TDS (US-08.02 worked cases)', () => {
  const base = { invoiceTotal: rupees(118000), tdsBase: rupees(100000), gst: rupees(18000), expectedTds: rupees(10000), expectedRateBps: 1000 };
  it('₹1,08,000 → matches', () => {
    expect(checkCredit({ ...base, netCredit: rupees(108000) })).toMatchObject({ status: 'MATCH', impliedTds: rupees(10000) });
  });
  it('₹1,06,200 → TDS on GST, excess ₹1,800', () => {
    expect(checkCredit({ ...base, netCredit: rupees(106200) })).toMatchObject({ status: 'TDS_ON_GST', difference: rupees(1800) });
  });
  it('₹98,000 → possible s.206AA no-PAN', () => {
    expect(checkCredit({ ...base, netCredit: rupees(98000) })).toMatchObject({ status: 'NO_PAN_206AA', impliedTds: rupees(20000) });
  });
  it('₹90,000 → short-paid ₹18,000', () => {
    expect(checkCredit({ ...base, netCredit: rupees(90000) })).toMatchObject({ status: 'SHORT_PAID', difference: rupees(18000) });
  });
  it('₹1,13,000 → less TDS than expected', () => {
    expect(checkCredit({ ...base, netCredit: rupees(113000) }).status).toBe('LESS_TDS_THAN_EXPECTED');
  });
});

describe('MSME (US-07.11, 08.05 – 08.07)', () => {
  it('due date: min(agreed, 45) days, 15 days with no written term', () => {
    expect(msmeDueDate('2026-11-30', 45)).toBe('2027-01-14');
    expect(msmeDueDate('2026-11-30', 60)).toBe('2027-01-14');
    expect(msmeDueDate('2026-11-30', 30)).toBe('2026-12-30');
    expect(msmeDueDate('2026-11-30')).toBe('2026-12-15');
  });
  it('eligibility requires Udyam on/before the contract and an Indian buyer', () => {
    expect(msmeEligibility({ udyamRegistrationDate: '2025-06-01', contractOrInvoiceDate: '2026-11-30' })).toEqual({ eligible: true });
    expect(msmeEligibility({ udyamRegistrationDate: '2026-12-01', contractOrInvoiceDate: '2026-11-30' }).eligible).toBe(false);
    expect(msmeEligibility({ udyamRegistrationDate: '2025-06-01', contractOrInvoiceDate: '2026-11-30', buyerCountry: 'AE' }).eligible).toBe(false);
    expect(msmeEligibility({ contractOrInvoiceDate: '2026-11-30' }).eligible).toBe(false);
  });
  it('₹1,00,000 overdue exactly 2 months at 17.25% compounded monthly → ₹2,895.66 (₹2,896)', () => {
    const r = msmeInterest({ principal: rupees(100000), dueDate: '2027-01-14', asOf: '2027-03-14' });
    expect(r.months).toBe(2);
    expect(r.extraDays).toBe(0);
    expect(r.interest).toBe(289566);
    expect(r.schedule.map((s) => s.interest)).toEqual([143750, 145816]);
  });
  it('part-month accrues pro rata after the monthly rests', () => {
    const r = msmeInterest({ principal: rupees(65000), dueDate: '2026-11-15', asOf: '2027-01-11' });
    expect(r.months).toBe(1);
    expect(r.extraDays).toBe(27);
    expect(r.interest).toBeGreaterThan(rupees(1700));
  });
  it('no interest on or before the due date', () => {
    expect(msmeInterest({ principal: rupees(65000), dueDate: '2027-01-14', asOf: '2027-01-14' }).interest).toBe(0);
  });
  it('overdue states', () => {
    expect(overdueState('2026-11-30', '2027-01-14', '2027-01-10').state).toBe('NOT_DUE');
    expect(overdueState('2026-11-30', '2026-12-15', '2026-12-20').state).toBe('OVERDUE');
    expect(overdueState('2026-11-30', '2027-01-14', '2027-03-13')).toMatchObject({ state: 'MSME_BREACH', daysOverdue: 58 });
  });
});
