import { gstinCheckDigit } from '@stageledger/domain';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/auth/api';
import { createInvoicingApi, serverMessage, type Invoice, type InvoicePreview } from '../src/invoicing/api';
import { buildClient, buildInvoiceRequest, buildPayment, buildProfile, EMPTY_PROFILE, type ProfileForm } from '../src/invoicing/form';
import { invoiceView, paymentOutcome, previewView, thresholdBanner } from '../src/invoicing/viewmodel';

const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const GSTIN = g('29', 'AABCM4120F');

const profile: ProfileForm = { ...EMPTY_PROFILE, legalName: ' The Kaveri Collective LLP ', address: 'Indiranagar, Bengaluru', gstStatus: 'REGULAR', gstin: GSTIN.toLowerCase(), pan: 'aabcm4120f', accountName: 'The Kaveri Collective LLP', accountNumber: '5020 0048 1920 11', ifsc: 'hdfc0001204' };

describe('tax profile form (US-07.01)', () => {
  it('normalises case and spaces and takes the state from the GSTIN', () => {
    expect(buildProfile(profile)).toEqual({
      ok: true,
      payload: { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: GSTIN, pan: 'AABCM4120F', udyamNumber: undefined, udyamRegDate: undefined, upiVpa: undefined, bank: { accountName: 'The Kaveri Collective LLP', accountNumber: '50200048192011', ifsc: 'HDFC0001204' } },
    });
  });
  it('reports every problem at once, in plain words', () => {
    const r = buildProfile({ ...EMPTY_PROFILE, gstStatus: 'REGULAR', gstin: '29AABCM4120F1Z0', pan: 'XYZ', udyamNumber: 'KR-1', upiVpa: 'nope', ifsc: 'ABC' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['accountName', 'accountNumber', 'address', 'gstin', 'ifsc', 'legalName', 'pan', 'udyamNumber', 'udyamRegDate', 'upiVpa']);
  });
  it('an unregistered artist has no GSTIN but must give a state; Udyam needs its date', () => {
    const base = { ...profile, gstStatus: 'UNREGISTERED' as const, gstin: '', accountName: '', accountNumber: '', ifsc: '' };
    expect(buildProfile(base)).toMatchObject({ ok: false, errors: { stateCode: expect.any(String) } });
    expect(buildProfile({ ...base, stateCode: '27' })).toMatchObject({ ok: true, payload: { stateCode: '27', gstin: undefined, bank: undefined } });
    expect(buildProfile({ ...base, stateCode: '27', gstin: GSTIN })).toMatchObject({ ok: false, errors: { gstin: expect.stringMatching(/not registered/) } });
    expect(buildProfile({ ...base, stateCode: '27', udyamNumber: 'udyam-kr-03-0148920' })).toMatchObject({ ok: false, errors: { udyamRegDate: expect.any(String) } });
    expect(buildProfile({ ...base, stateCode: '27', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '01/06/2025' })).toMatchObject({ ok: true, payload: { udyamRegDate: '2025-06-01' } });
  });
});

describe('client form', () => {
  it('requires a name, validates GSTIN and TAN, and upper-cases them', () => {
    expect(buildClient({ entityName: ' ', phone: '', email: '', address: '', gstin: '', tan: '' })).toMatchObject({ ok: false, errors: { entityName: expect.any(String) } });
    expect(buildClient({ entityName: 'X', phone: '', email: '', address: '', gstin: '27AAACB8921K1Z0', tan: 'abc' })).toMatchObject({ ok: false, errors: { gstin: expect.any(String), tan: expect.any(String) } });
    const c = g('27', 'AAACB8921K');
    expect(buildClient({ entityName: ' Percept ', phone: '', email: '', address: '', gstin: c.toLowerCase(), tan: 'mump12345a' })).toEqual({ ok: true, payload: { entityName: 'Percept', phone: undefined, email: undefined, address: undefined, gstin: c, tan: 'MUMP12345A' } });
    expect(buildClient({ entityName: 'Wedding', phone: '', email: '', address: '', gstin: '', tan: '' })).toMatchObject({ ok: true, payload: { gstin: undefined } });
  });
});

describe('invoice request form (US-07.05, 07.08)', () => {
  it('a full invoice needs nothing else', () => {
    expect(buildInvoiceRequest({ kind: 'FULL', advancePercent: '', creditDays: '' }, undefined)).toEqual({ ok: true, request: { kind: 'FULL', advancePercent: undefined, expenseIds: undefined, agreedCreditDays: undefined } });
  });
  it('an advance needs a percentage between 1 and 99', () => {
    for (const bad of ['', '0', '100', 'abc']) expect(buildInvoiceRequest({ kind: 'ADVANCE', advancePercent: bad, creditDays: '' }, undefined).ok).toBe(false);
    expect(buildInvoiceRequest({ kind: 'ADVANCE', advancePercent: '50', creditDays: '45' }, ['e1'])).toMatchObject({ ok: true, request: { advancePercent: 50, agreedCreditDays: 45, expenseIds: ['e1'] } });
  });
  it('credit days are whole days, 0 to 365', () => {
    for (const bad of ['-1', '366', '4.5', 'x']) expect(buildInvoiceRequest({ kind: 'FULL', advancePercent: '', creditDays: bad }, undefined).ok).toBe(false);
    expect(buildInvoiceRequest({ kind: 'FULL', advancePercent: '', creditDays: '0' }, undefined)).toMatchObject({ ok: true, request: { agreedCreditDays: 0 } });
  });
});

describe('payment form (US-07.10)', () => {
  it('turns rupees into paise and the date into ISO; TDS and UTR are optional', () => {
    expect(buildPayment({ credit: '1,53,400', tds: '', dateInput: '20/12/2026', utr: ' utr100001 ' })).toEqual({ ok: true, payload: { creditPaise: 15_340_000, tdsPaise: undefined, receivedOn: '2026-12-20', utr: 'utr100001' } });
    expect(buildPayment({ credit: '5000', tds: '500', dateInput: '20/12/2026', utr: '' })).toMatchObject({ ok: true, payload: { tdsPaise: 50_000 } });
  });
  it('rejects a zero amount, a bad date, and a too-short UTR', () => {
    const r = buildPayment({ credit: '0', tds: 'x', dateInput: '32/13/2026', utr: '123' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['credit', 'dateInput', 'tds', 'utr']);
  });
});

const preview = (over: Partial<InvoicePreview['invoice']> = {}, expenses: InvoicePreview['expenses'] = []): InvoicePreview => ({
  invoice: { documentTitle: 'TAX_INVOICE', supplyType: 'INTER_STATE', placeOfSupply: { stateCode: '27' }, taxableValue: 12_500_000, cgst: 0, sgst: 0, igst: 2_250_000, pureAgentTotal: 1_840_000, grossTotal: 16_590_000, netReceivable: 15_340_000, dueDate: '2027-01-14', tds: { applies: true, amount: 1_250_000 }, msme: { eligible: true }, payment: { primary: 'NEFT_RTGS', showQr: false }, notes: [], ...over },
  supplier: { name: 'Kaveri', gstStatus: 'REGULAR', stateCode: '29' },
  client: { id: 'c', name: 'Percept Live', gstin: null },
  gig: { id: 'g', title: 'Pune Arena Afterparty', eventDate: '2026-12-14' },
  invoiceDate: '2026-11-30',
  expenses,
  unbilledNotIncluded: 0,
  warnings: [],
});

describe('invoice preview wording (US-07.06)', () => {
  it('the reference invoice reads clearly: ₹1,65,900 with ₹12,500 TDS and ₹1,53,400 to receive', () => {
    const v = previewView(preview());
    expect(v.rows).toEqual([
      { label: 'Fee', value: '₹1,25,000' },
      { label: 'IGST 18%', value: '₹22,500' },
      { label: 'Expenses at cost (no GST)', value: '₹18,400', note: 'Rule 33 pure agent' },
      { label: 'Invoice total', value: '₹1,65,900', strong: true },
    ]);
    expect(v.tdsLine).toBe('Client should deduct about ₹12,500 TDS — you will receive ₹1,53,400.');
    expect(v.dueLine).toBe('Payment due 14 Jan 2027 (MSME 45-day rule applies)');
    expect(v.payLine).toMatch(/NEFT/);
    expect(v.headline).toMatch(/Tax invoice to Percept Live — place of supply Maharashtra/);
  });
  it('when a pure-agent claim is refused, says why and offers the authorisation upload', () => {
    const v = previewView(preview({ taxableValue: 14_340_000, pureAgentTotal: 0, igst: 2_581_200, grossTotal: 16_921_200 }, [{ id: 'e1', description: 'Flight — IndiGo', amountPaise: 1_840_000, claimed: 'PURE_AGENT_RULE33', treatment: 'INCIDENTAL_TAXABLE', problems: ['No written authorisation from the client on file'], hasAuthorization: false }]));
    expect(v.rows[0]).toEqual({ label: 'Fee', value: '₹1,25,000' });
    expect(v.rows[1]).toEqual({ label: 'Expenses billed with GST', value: '₹18,400' });
    expect(v.expenseNotes).toEqual([{ id: 'e1', text: 'Flight — IndiGo: billed with GST — No written authorisation from the client on file.', needsAuthorization: true }]);
  });
  it('shows CGST and SGST separately for an in-state client, and no TDS line without a TAN', () => {
    const v = previewView(preview({ igst: 0, cgst: 1_125_000, sgst: 1_125_000, tds: { applies: false, amount: 0 }, pureAgentTotal: 0 }));
    expect(v.rows.map((r) => r.label)).toEqual(['Fee', 'CGST 9%', 'SGST 9%', 'Invoice total']);
    expect(v.tdsLine).toBeNull();
  });
});

const inv = (over: Partial<Invoice> = {}): Invoice => ({ id: 'i', number: 'INV-2026-27/001', kind: 'FULL', status: 'ISSUED', title: 'TAX_INVOICE', date: '2026-11-30', dueDate: '2027-01-14', gigId: 'g', gigTitle: 'Pune', client: { id: 'c', name: 'Percept' }, taxablePaise: 12_500_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 2_250_000, pureAgentPaise: 1_840_000, grossPaise: 16_590_000, expectedTdsPaise: 1_250_000, netReceivablePaise: 15_340_000, settledPaise: 0, outstandingPaise: 16_590_000, msmeEligible: true, overdue: null, originalInvoiceId: null, reason: null, ...over });

describe('issued invoice wording', () => {
  it('an unpaid invoice can take payments and credit notes', () => {
    const v = invoiceView(inv());
    expect(v).toMatchObject({ title: 'Tax invoice INV-2026-27/001', status: 'Unpaid', canRecordPayment: true, canCredit: true, overdueLine: null });
    expect(v.rows.at(-1)).toEqual({ label: 'Still to receive', value: '₹1,65,900', strong: true });
  });
  it('past the MSME limit it says so, with the interest owed', () => {
    const v = invoiceView(inv({ overdue: { state: 'MSME_BREACH', daysOverdue: 58, interestPaise: 350_000 } }));
    expect(v.overdueLine).toBe('58 days overdue — past the MSME limit. Interest owed to you so far: ₹3,500.');
    expect(v.tone).toBe('danger');
  });
  it('a paid invoice or a credit note takes no payments', () => {
    expect(invoiceView(inv({ status: 'PAID' }))).toMatchObject({ status: 'Paid', tone: 'ok', canRecordPayment: false, canCredit: true });
    const cn = invoiceView(inv({ kind: 'CREDIT_NOTE', number: 'CN-2026-27/001' }));
    expect(cn).toMatchObject({ title: 'Credit note CN-2026-27/001', canRecordPayment: false, canCredit: false });
    expect(invoiceView(inv({ status: 'CANCELLED' }))).toMatchObject({ canRecordPayment: false, canCredit: false });
  });
});

describe('payment outcomes (US-08.02)', () => {
  it('a matching TDS is quietly reassuring; a mismatch is a warning with the advice', () => {
    expect(paymentOutcome({ status: 'PAID', settledPaise: 16_590_000, outstandingPaise: 0, tdsPaise: 1_250_000, tdsCheck: { status: 'MATCH', message: 'TDS matches expected', differencePaise: 0 } })).toEqual({ text: 'Invoice paid in full. TDS ₹12,500 matches what was expected.', tone: 'ok' });
    const w = paymentOutcome({ status: 'PAID', settledPaise: 1, outstandingPaise: 0, tdsPaise: 1, tdsCheck: { status: 'TDS_ON_GST', message: 'TDS deducted on the GST component — ask the client to correct it', differencePaise: 225_000 } });
    expect(w.tone).toBe('warn');
    expect(w.text).toMatch(/ask the client to correct it/);
    expect(paymentOutcome({ status: 'PARTIALLY_PAID', settledPaise: 5_000_000, outstandingPaise: 11_590_000, tdsPaise: 0, tdsCheck: null }).text).toBe('Payment recorded. ₹1,15,900 still to receive.');
  });
});

describe('GST registration limit banner (US-07.02)', () => {
  const t = (over: object) => ({ fyCode: '2026-27', turnoverPaise: 0, thresholdPaise: 200_000_000, percent: 0, level: 'OK', gstStatus: 'UNREGISTERED', ...over });
  it('is silent until 80%, warns after, and is firm past 100%', () => {
    expect(thresholdBanner(t({}))).toBeNull();
    expect(thresholdBanner(t({ percent: 87, level: 'WARN_80' }))).toMatchObject({ tone: 'warn', text: expect.stringMatching(/87%/) });
    expect(thresholdBanner(t({ percent: 104, level: 'EXCEEDED', turnoverPaise: 208_000_000 }))).toMatchObject({ tone: 'danger', text: expect.stringMatching(/must register/) });
    expect(thresholdBanner(t({ percent: 90, level: 'WARN_80', gstStatus: 'REGULAR' }))).toBeNull();
  });
});

describe('invoicing API client', () => {
  function fake(status: number, body: unknown) {
    const calls: { url: string; init: { method?: string; headers?: Record<string, string>; body?: unknown } }[] = [];
    const fetchImpl = (async (url: string, init: never) => {
      calls.push({ url, init });
      return { status, headers: { get: () => null }, json: async () => body, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer };
    }) as never;
    return { calls, fetchImpl };
  }
  it('sends the sign-in token and the request as JSON', async () => {
    const f = fake(200, { invoice: { id: 'i' } });
    const api = createInvoicingApi('http://api', async () => 'tok', f.fetchImpl);
    await api.issue('g1', { kind: 'FULL' });
    expect(f.calls[0]).toMatchObject({ url: 'http://api/gigs/g1/invoices', init: { method: 'POST', headers: { authorization: 'Bearer tok' }, body: '{"kind":"FULL"}' } });
  });
  it('builds the register date range into the URL', async () => {
    const f = fake(200, { invoices: [], totals: {} });
    await createInvoicingApi('http://api', async () => 'tok', f.fetchImpl).register('w1', { from: '2026-04-01', to: '2027-03-31' });
    expect(f.calls[0]!.url).toBe('http://api/workspaces/w1/invoices?from=2026-04-01&to=2027-03-31');
  });
  it('fetches the PDF as bytes with the token', async () => {
    const f = fake(200, null);
    const bytes = await createInvoicingApi('http://api', async () => 'tok', f.fetchImpl).pdf('i1');
    expect(Array.from(bytes)).toEqual([37, 80, 68, 70]);
    expect(f.calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer tok' });
  });
  it('uploads the client’s authorisation as raw bytes, and surfaces a refusal', async () => {
    const ok = fake(201, {});
    await createInvoicingApi('http://api', async () => 'tok', ok.fetchImpl, { read: async () => ({ body: 'BYTES', contentType: 'image/png' }) }).uploadAuthorization('e1', 'file://x.png');
    expect(ok.calls[0]).toMatchObject({ url: 'http://api/expenses/e1/authorization', init: { method: 'PUT', headers: { 'content-type': 'image/png' }, body: 'BYTES' } });
    const bad = fake(400, { error: 'INVALID', message: 'Send a photo' });
    await expect(createInvoicingApi('http://api', async () => 'tok', bad.fetchImpl, { read: async () => ({ body: '', contentType: 'image/png' }) }).uploadAuthorization('e1', 'u')).rejects.toBeInstanceOf(ApiError);
  });
  it('shows the server’s own words for a refusal, and a fallback otherwise', async () => {
    const f = fake(400, { error: 'INVALID', message: 'Complete your tax profile before invoicing' });
    const err = await createInvoicingApi('http://api', async () => 'tok', f.fetchImpl).preview('g', { kind: 'FULL' }).catch((e) => e);
    expect(serverMessage(err, 'fallback')).toBe('Complete your tax profile before invoicing');
    expect(serverMessage(new ApiError('NETWORK'), 'fallback')).toBe('No internet connection.');
    expect(serverMessage(new Error('x'), 'fallback')).toBe('fallback');
  });
});

describe('client contact details for reminders', () => {
  const base = { entityName: 'Percept', phone: '', email: '', address: '', gstin: '', tan: '' };
  it('takes a mobile number and email, and says what is wrong with them', () => {
    expect(buildClient({ ...base, phone: '98200 01234', email: ' accounts@percept.example ' })).toMatchObject({ ok: true, payload: { phone: '9820001234', email: 'accounts@percept.example' } });
    expect(buildClient({ ...base, phone: '12345', email: 'nope' })).toMatchObject({ ok: false, errors: { phone: expect.stringMatching(/10-digit/), email: expect.stringMatching(/email/) } });
  });
});
