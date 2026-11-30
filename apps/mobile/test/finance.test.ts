import { gstinCheckDigit } from '@stageledger/domain';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/auth/api';
import { createFinanceApi, type BaggageReport, type Expense, type Pnl } from '../src/finance/api';
import { buildDeal, buildExpense, buildGear, buildLeg, kgToGrams, newOpId, type ExpenseForm, type LegForm } from '../src/finance/form';
import { amountText, baggageViews, expenseActions, expenseLine, pnlView } from '../src/finance/viewmodel';

const GSTIN = (() => { const f = '27AAACB8921K1Z'; return f + gstinCheckDigit(f); })();

describe('operation ids (offline retries)', () => {
  it('look like v4 UUIDs and differ', () => {
    const a = newOpId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newOpId()).not.toBe(a);
  });
});

const exp: ExpenseForm = { category: 'CAB_TOLL', merchant: ' Ola ', dateInput: '14/12/2026', amount: '4,250', gst: '', classification: 'LANDED_COST', clientGstin: '' };

describe('expense form (FR-04.4)', () => {
  it('builds paise, an ISO date, and carries the idempotency key', () => {
    expect(buildExpense(exp, 'op-1')).toEqual({ ok: true, payload: { category: 'CAB_TOLL', merchant: 'Ola', date: '2026-12-14', amountPaise: 425_000, gstPaise: undefined, classification: 'LANDED_COST', clientGstinOnBill: undefined, clientOpId: 'op-1' } });
  });
  it('reports a zero amount, GST above that amount, and a bad date — all at once', () => {
    const r = buildExpense({ ...exp, amount: '0', gst: '99', dateInput: '31/02/2026' }, 'x');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['amount', 'date', 'gst']);
    const r2 = buildExpense({ ...exp, amount: '100', gst: '500' }, 'x');
    expect(r2.ok === false && r2.errors.gst).toBe('GST cannot be more than the amount');
  });
  it('the pure-agent treatment needs the client’s valid GSTIN, which is saved in upper case', () => {
    const pa = { ...exp, classification: 'PURE_AGENT_RULE33' as const };
    expect(buildExpense(pa, 'x')).toMatchObject({ ok: false, errors: { gstin: expect.any(String) } });
    expect(buildExpense({ ...pa, clientGstin: '27AAACB8921K1Z0' }, 'x').ok).toBe(false);
    expect(buildExpense({ ...pa, clientGstin: GSTIN.toLowerCase() }, 'x')).toMatchObject({ ok: true, payload: { clientGstinOnBill: GSTIN } });
    expect(buildExpense({ ...exp, clientGstin: 'ignored' }, 'x')).toMatchObject({ ok: true, payload: { clientGstinOnBill: undefined } });
  });
});

const leg: LegForm = { mode: 'FLIGHT', carrier: '6e', flightNumber: '6142', pnr: 'k8m4qp', from: 'blr', to: 'pnq', dateInput: '14/12/2026', depTime: '10:15', arrTime: '11:45', hotelName: '', confirmation: '' };
describe('travel form (US-05.03)', () => {
  it('builds IST instants and tidies codes', () => {
    expect(buildLeg(leg)).toEqual({ ok: true, payload: { mode: 'FLIGHT', carrierCode: '6E', flightNumber: '6142', pnr: 'K8M4QP', originIata: 'BLR', destIata: 'PNQ', depAt: '2026-12-14T10:15:00+05:30', arrAt: '2026-12-14T11:45:00+05:30', hotelName: undefined, confirmationNo: undefined, bookedBy: 'ARTIST_OOP' } });
  });
  it('a hotel needs a name, not a flight number', () => {
    expect(buildLeg({ ...leg, mode: 'HOTEL', carrier: '', flightNumber: '', hotelName: '' })).toMatchObject({ ok: false, errors: { hotelName: expect.any(String) } });
    expect(buildLeg({ ...leg, mode: 'HOTEL', carrier: '', flightNumber: '', hotelName: 'Hyatt Regency', confirmation: 'HR99201' })).toMatchObject({ ok: true, payload: { hotelName: 'Hyatt Regency', confirmationNo: 'HR99201', carrierCode: undefined } });
  });
  it('flags every problem on a flight', () => {
    const r = buildLeg({ ...leg, carrier: 'INDIGO', flightNumber: '', from: 'Bengaluru', depTime: '25:99', dateInput: 'x' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['carrier', 'date', 'flightNumber', 'from']);
  });
});

describe('gear form (US-05.04)', () => {
  it.each([['11.5', 11_500], ['11,5', 11_500], ['8 kg', 8_000], ['950g', 950], ['0.25', 250]])('%s → %i g', (i, g) => expect(kgToGrams(i)).toBe(g));
  it.each(['', 'abc', '0', '-3', '101', '1.2345'])('rejects %s', (i) => expect(kgToGrams(i)).toBeNull());
  it('builds an item with flags', () => {
    expect(buildGear({ name: ' Quad Cortex pedalboard ', weight: '8', cabin: true, lithium: true })).toEqual({ ok: true, payload: { name: 'Quad Cortex pedalboard', weightGrams: 8_000, cabin: true, lithium: true } });
    expect(buildGear({ name: '', weight: 'x', cabin: false, lithium: false }).ok).toBe(false);
  });
});

describe('deal form (FR-05.1)', () => {
  it('turns percentages into basis points and the fee into paise', () => {
    expect(buildDeal({ fee: '1,25,000', landed: true, commissionPercent: '15', commissionOnNet: false })).toEqual({ ok: true, patch: { grossFeePaise: 12_500_000, dealStructure: 'LANDED', commissionBps: 1500, commissionBase: 'GROSS_FEE' } });
    expect(buildDeal({ fee: '50000', landed: false, commissionPercent: '12.5', commissionOnNet: true })).toMatchObject({ ok: true, patch: { dealStructure: 'PLUS_TRAVEL', commissionBps: 1250, commissionBase: 'NET_AFTER_AGREED_EXPENSES' } });
    expect(buildDeal({ fee: '1', landed: false, commissionPercent: '', commissionOnNet: false })).toMatchObject({ ok: true, patch: { commissionBps: 0 } });
  });
  it('rejects nonsense', () => {
    const r = buildDeal({ fee: 'lots', landed: false, commissionPercent: '90', commissionOnNet: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['commission', 'fee']);
  });
});

const e = (o: Partial<Expense>): Expense => ({ id: '1', gigId: 'g', paidBy: { userId: 'rohan', name: 'Rohan' }, category: 'CAB_TOLL', merchant: 'Ola', date: '2026-12-14', amountPaise: 425_000, gstPaise: 0, classification: 'LANDED_COST', approvalStatus: 'SUBMITTED', hasReceipt: false, billed: false, ...o });

describe('expense wording and permissions', () => {
  it('words a line and an amount', () => {
    expect(expenseLine(e({}))).toBe('Cab / toll — Ola · Rohan · 14 Dec 2026');
    expect(amountText(e({ gstPaise: 20_238 }))).toBe('₹4,250 (incl. ₹202.38 GST)');
  });
  it('managers approve and reject; owners withdraw only their own waiting expense; billed ones are frozen', () => {
    const mgr = { userId: 'meera', canManage: true };
    const rohan = { userId: 'rohan', canManage: false };
    expect(expenseActions(e({}), mgr)).toEqual(['APPROVE', 'REJECT']);
    expect(expenseActions(e({ approvalStatus: 'REJECTED' }), mgr)).toEqual(['APPROVE']);
    expect(expenseActions(e({ approvalStatus: 'APPROVED' }), mgr)).toEqual([]);
    expect(expenseActions(e({}), rohan)).toEqual(['WITHDRAW']);
    expect(expenseActions(e({ approvalStatus: 'APPROVED' }), rohan)).toEqual([]);
    expect(expenseActions(e({ paidBy: { userId: 'arjun', name: 'A' } }), rohan)).toEqual([]);
    expect(expenseActions(e({ billed: true }), mgr)).toEqual([]);
  });
});

describe('baggage guardrail card (FR-04.2)', () => {
  const report = (check: BaggageReport['flights'][number]['check'], note?: string): BaggageReport => ({ gear: { count: 2, totalGrams: 19_500 }, flights: [{ legId: 'l', label: '6E-6142 BLR → PNQ', departAt: null, check, alertDue: true, note }] });
  it('19.5 kg vs 15 kg: how much over, what to prepay, and what it saves', () => {
    const [v] = baggageViews(report({ carrier: 'IndiGo', checkedGrams: 19_500, cabinGrams: 0, excessGrams: 4_500, prepaidCost: 225_000, airportCost: 450_000, saving: 225_000, alerts: ['CHECKIN_EXCESS', 'LITHIUM_ITEM'] }));
    expect(v).toMatchObject({ headline: '19.5 kg checked — 4.5 kg over', detail: 'Pre-pay ₹2,250 online instead of ₹4,500 at the airport — save ₹2,250.', tone: 'warn', prepayPaise: 225_000, alertDue: true });
    expect(v!.tips).toEqual(['Carry lithium batteries and pedalboards in the cabin and tell the airline.']);
  });
  it('says so when it is all fine, or when there is nothing to check', () => {
    expect(baggageViews(report({ carrier: 'Air India', checkedGrams: 14_000, cabinGrams: 0, excessGrams: 0, prepaidCost: 0, airportCost: 0, saving: 0, alerts: [] }))[0]).toMatchObject({ headline: '14.0 kg checked — within the Air India allowance', tone: 'ok', prepayPaise: null });
    expect(baggageViews(report(null, 'Add your gear to check the baggage allowance'))[0]).toMatchObject({ headline: 'Add your gear to check the baggage allowance', tone: 'info', alertDue: false });
  });
});

describe('profit card (FR-05.1)', () => {
  const pnl: Pnl = {
    structure: 'LANDED', grossFeePaise: 12_500_000, travelStayPaise: 3_900_000, baggageCabPaise: 650_000, otherCostsPaise: 0, reimbursedByClientPaise: 0, crewPayoutsPaise: 2_800_000,
    pendingApprovalPaise: 100_000, unbilledReimbursablePaise: 0, commissionBps: 1500, commissionBase: 'GROSS_FEE',
    result: { travelCost: 4_550_000, commission: 1_875_000, net: 3_275_000, marginPercent: 26.2, travelPercent: 36.4, band: 'AMBER', warning: { travelPercent: 36.4, thresholdPercent: 35, counterOfferFee: 13_000_000 } },
  };
  it('lays out the prototype’s example: ₹32,750 net, 26.2%, with the travel warning and counter-offer', () => {
    const v = pnlView(pnl);
    expect(v.rows.map((r) => `${r.label}: ${r.value}`)).toEqual(['Fee: ₹1,25,000', 'Flights & stay: − ₹39,000', 'Baggage & cabs: − ₹6,500', 'Crew & session payouts: − ₹28,000', 'Commission (15%): − ₹18,750']);
    expect(v).toMatchObject({ netLabel: '₹32,750', marginLabel: '26.2%', band: 'AMBER' });
    expect(v.warning).toBe('Travel and baggage are 36.4% of the fee — over your 35% limit. Counter-offer ₹1,30,000 or ask for flights to be booked by the promoter.');
    expect(v.notes).toEqual(['₹1,000 is waiting for approval and not counted yet.']);
  });
  it('explains passed-through expenses and the invoice-ready amount, and hides zero rows', () => {
    const v = pnlView({ ...pnl, structure: 'PLUS_TRAVEL', travelStayPaise: 0, baggageCabPaise: 0, reimbursedByClientPaise: 3_900_000, unbilledReimbursablePaise: 3_900_000, pendingApprovalPaise: 0, result: { ...pnl.result, warning: undefined } });
    expect(v.rows.map((r) => r.label)).toEqual(['Fee', 'Crew & session payouts', 'Commission (15%)']);
    expect(v.notes).toEqual(['₹39,000 of expenses is billed to the client and not counted as a cost.', '₹39,000 is ready to add to the invoice.']);
    expect(v.warning).toBeNull();
  });
});

describe('finance API client', () => {
  it('uploads the receipt photo as raw bytes with its real type and the bearer token', async () => {
    const calls: { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } }[] = [];
    const api = createFinanceApi('http://api', async () => 'TOKEN', async (url, init) => (calls.push({ url, init: init ?? {} }), { status: 201, headers: { get: () => null }, json: async () => ({}) }), { read: async () => ({ body: 'BYTES', contentType: 'image/jpeg' }) });
    await api.uploadReceipt('exp-1', 'file:///r.jpg');
    expect(calls[0]).toMatchObject({ url: 'http://api/expenses/exp-1/receipt', init: { method: 'PUT', body: 'BYTES', headers: { 'content-type': 'image/jpeg', authorization: 'Bearer TOKEN' } } });
  });
  it('maps an upload failure to ApiError, including offline', async () => {
    const mk = (status: number, body: unknown, boom = false) => createFinanceApi('http://api', async () => 'T', async () => { if (boom) throw new Error('offline'); return { status, headers: { get: () => null }, json: async () => body }; }, { read: async () => ({ body: 'x', contentType: 'image/png' }) });
    expect(await mk(403, { error: 'FORBIDDEN' }).uploadReceipt('1', 'u').catch((x) => x)).toMatchObject({ code: 'FORBIDDEN' });
    expect(await mk(413, {}).uploadReceipt('1', 'u').catch((x) => x)).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await mk(0, {}, true).uploadReceipt('1', 'u').catch((x) => x)).toBeInstanceOf(ApiError);
  });
});
