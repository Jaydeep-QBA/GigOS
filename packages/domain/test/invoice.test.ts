import { describe, expect, it } from 'vitest';
import { amountInWords, buildCreditNote, buildInvoice, InvoiceError, type BuildInvoiceInput } from '../src/invoice.js';
import { buildGstr1, type Gstr1Doc } from '../src/gstr1.js';
import { rupees } from '../src/money.js';
import { gstin } from './helpers.js';

const CLIENT_GSTIN = gstin('27', 'AAACB8921K');
const base: BuildInvoiceInput = {
  supplier: { name: 'Arjun Mehta Music Productions', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: gstin('29'), pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01', upiVpa: 'arjunmehta.music@okicici' },
  client: { name: 'Percept Live / Arena Events Pvt Ltd', gstin: CLIENT_GSTIN, tan: 'MUMP12345A' },
  venueStateCode: '27',
  gigTitle: 'Pune Arena Afterparty',
  eventDate: '2026-12-14',
  category: 'LIVE',
  feePaise: rupees(125000),
  kind: 'FULL',
  invoiceDate: '2026-11-30',
  invoiceNumber: 'INV-2026-27/048',
  tds: { nature: 'PROFESSIONAL', priorFyBilledToClient: 0 },
  expenses: [{ id: 'e1a2b3c4-0000', description: 'Flights and hotel', amount: rupees(18400), classification: 'PURE_AGENT_RULE33', priorAuthorizationEvidenceId: 'ev-1', billGstin: CLIENT_GSTIN }],
};

describe('the reference invoice (EP-07 table, US-07.07)', () => {
  it('pure agent, all three checks pass: gross ₹1,65,900, TDS ₹12,500, net ₹1,53,400', () => {
    const b = buildInvoice(base);
    expect(b).toMatchObject({ documentTitle: 'TAX_INVOICE', isB2B: true, supplyType: 'INTER_STATE', taxableValue: rupees(125000), igst: rupees(22500), cgst: 0, sgst: 0, pureAgentTotal: rupees(18400), grossTotal: rupees(165900) });
    expect(b.placeOfSupply).toEqual({ stateCode: '27', basis: 'B2B_RECIPIENT_STATE' });
    expect(b.wizard).toEqual([{ expenseId: 'e1a2b3c4-0000', treatment: 'PURE_AGENT_RULE33', failures: [] }]);
    expect(b.tds).toMatchObject({ applies: true, amount: rupees(12500), rateBps: 1000 });
    expect(b.netReceivable).toBe(rupees(153400));
    expect(b.amountInWords).toBe('Rupees One Lakh Sixty-Five Thousand Nine Hundred Only');
  });
  it('without written authorisation the pure-agent claim fails and the expense is billed with GST: gross ₹1,69,212, net ₹1,56,712', () => {
    const b = buildInvoice({ ...base, expenses: [{ ...base.expenses![0]!, priorAuthorizationEvidenceId: null }] });
    expect(b.wizard[0]).toEqual({ expenseId: 'e1a2b3c4-0000', treatment: 'INCIDENTAL_TAXABLE', failures: ['NO_PRIOR_AUTHORIZATION'] });
    expect(b).toMatchObject({ taxableValue: rupees(143400), igst: rupees(25812), pureAgentTotal: 0, grossTotal: rupees(169212), netReceivable: rupees(156712) });
    expect(b.notes.join(' ')).toMatch(/no written authorisation/);
  });
  it('an unregistered client can never be a pure-agent client (the bill cannot be in their GSTIN)', () => {
    const b = buildInvoice({ ...base, client: { name: 'Rohan & Rhea Wedding' }, venueStateCode: '30' });
    expect(b.isB2B).toBe(false);
    expect(b.placeOfSupply).toEqual({ stateCode: '30', basis: 'B2C_VENUE_STATE' });
    expect(b.wizard[0]!.treatment).toBe('INCIDENTAL_TAXABLE');
    expect(b.tds.applies).toBe(false); // no TAN → no TDS expected
  });
  it('a GSTIN on the bill that is not the client’s fails the check', () => {
    const b = buildInvoice({ ...base, expenses: [{ ...base.expenses![0]!, billGstin: gstin('29', 'AABCM4120F') }] });
    expect(b.wizard[0]!.failures).toContain('BILL_GSTIN_MISMATCH');
  });
});

describe('MSME terms and payment method', () => {
  it('Udyam registered before the invoice: 45-day due date (14 Jan 2027)', () => {
    const b = buildInvoice({ ...base, agreedCreditDays: 45 });
    expect(b.msme).toEqual({ eligible: true });
    expect(b.dueDate).toBe('2027-01-14');
  });
  it('credit terms longer than 45 days are capped; no written term means 15 days', () => {
    expect(buildInvoice({ ...base, agreedCreditDays: 90 }).dueDate).toBe('2027-01-14');
    expect(buildInvoice({ ...base, agreedCreditDays: null }).dueDate).toBe('2026-12-15');
  });
  it('Udyam registered after the invoice, or no Udyam: not eligible, ordinary due date', () => {
    const late = buildInvoice({ ...base, supplier: { ...base.supplier, udyamRegDate: '2026-12-01' }, agreedCreditDays: 60 });
    expect(late.msme.eligible).toBe(false);
    expect(late.dueDate).toBe('2027-01-29');
    expect(buildInvoice({ ...base, supplier: { ...base.supplier, udyamNumber: null, udyamRegDate: null } }).msme.eligible).toBe(false);
  });
  it('the UPI QR is amount-locked to the net receivable; above ₹1,00,000 NEFT/RTGS is primary and the QR is withheld', () => {
    const small = buildInvoice({ ...base, feePaise: rupees(40000), expenses: [], tds: { nature: 'NONE', priorFyBilledToClient: 0 } });
    expect(small.payment).toMatchObject({ primary: 'UPI', showQr: true });
    expect(small.payment.upiUri).toContain('am=47200.00');
    expect(small.payment.upiUri).toContain('tn=INV-2026-27%2F048');
    const big = buildInvoice(base);
    expect(big.payment).toMatchObject({ primary: 'NEFT_RTGS', showQr: false, upiUri: null });
    expect(buildInvoice({ ...base, supplier: { ...base.supplier, upiVpa: null }, feePaise: rupees(40000), expenses: [] }).payment.upiUri).toBeNull();
  });
});

describe('milestone invoices (US-07.08)', () => {
  it('a 50% advance bills half the fee and no expenses; the balance bills the rest plus expenses', () => {
    const adv = buildInvoice({ ...base, kind: 'ADVANCE', advanceBps: 5000 });
    expect(adv).toMatchObject({ feeBasePaise: rupees(62500), taxableValue: rupees(62500), igst: rupees(11250), pureAgentTotal: 0, grossTotal: rupees(73750) });
    expect(adv.lines[0]!.description).toBe('Advance for Pune Arena Afterparty');
    const bal = buildInvoice({ ...base, kind: 'BALANCE', advanceAlreadyInvoicedPaise: adv.feeBasePaise });
    expect(bal).toMatchObject({ feeBasePaise: rupees(62500), igst: rupees(11250), pureAgentTotal: rupees(18400), grossTotal: rupees(92150) });
    expect(adv.grossTotal + bal.grossTotal).toBe(buildInvoice(base).grossTotal); // together they equal the full invoice
  });
  it('an odd split never loses a paisa', () => {
    const adv = buildInvoice({ ...base, feePaise: 100_001, kind: 'ADVANCE', advanceBps: 3333, expenses: [] });
    const bal = buildInvoice({ ...base, feePaise: 100_001, kind: 'BALANCE', advanceAlreadyInvoicedPaise: adv.feeBasePaise, expenses: [] });
    expect(adv.feeBasePaise + bal.feeBasePaise).toBe(100_001);
  });
  it('refuses nonsense', () => {
    expect(() => buildInvoice({ ...base, kind: 'ADVANCE', advanceBps: 0 })).toThrow(InvoiceError);
    expect(() => buildInvoice({ ...base, kind: 'ADVANCE', advanceBps: 10_000 })).toThrow(InvoiceError);
    expect(() => buildInvoice({ ...base, feePaise: 0 })).toThrow(/Set the gig fee/);
    expect(() => buildInvoice({ ...base, kind: 'BALANCE', advanceAlreadyInvoicedPaise: rupees(125000) })).toThrow(/already been billed/);
  });
});

describe('statutory cases on the invoice', () => {
  it('folk/classical up to ₹1,50,000 is Nil GST but still an invoice; above the cap it is taxed', () => {
    const nil = buildInvoice({ ...base, feePaise: rupees(140000), folkClassical: true, notBrandAmbassador: true, expenses: [] });
    expect(nil.totalTax).toBe(0);
    expect(nil.lines[0]!.exemptionNote).toMatch(/NIL GST/);
    expect(buildInvoice({ ...base, feePaise: rupees(160000), folkClassical: true, notBrandAmbassador: true, expenses: [] }).totalTax).toBe(rupees(28800));
  });
  it('an unregistered artist issues a plain Invoice with no GST', () => {
    const b = buildInvoice({ ...base, supplier: { ...base.supplier, gstStatus: 'UNREGISTERED', gstin: null } });
    expect(b.documentTitle).toBe('INVOICE');
    expect(b.totalTax).toBe(0);
  });
  it('same-state B2B splits into CGST and SGST', () => {
    const b = buildInvoice({ ...base, client: { ...base.client, gstin: gstin('29', 'AAACK1102M') }, venueStateCode: '29', expenses: [] });
    expect([b.cgst, b.sgst, b.igst]).toEqual([rupees(11250), rupees(11250), 0]);
  });
  it('TDS: below the annual threshold nothing is expected; earlier billing to the same client counts', () => {
    expect(buildInvoice({ ...base, feePaise: rupees(30000), expenses: [] }).tds.applies).toBe(false);
    expect(buildInvoice({ ...base, feePaise: rupees(30000), expenses: [], tds: { nature: 'PROFESSIONAL', priorFyBilledToClient: rupees(25000) } }).tds.amount).toBe(rupees(3000));
  });
});

describe('credit notes (US-07.15)', () => {
  it('a full credit reverses the invoice exactly', () => {
    const b = buildInvoice({ ...base, expenses: [] });
    const c = buildCreditNote(b, b.taxableValue);
    expect(c).toMatchObject({ taxableValue: b.taxableValue, igst: b.igst, total: b.taxableValue + b.totalTax });
  });
  it('a partial credit scales the tax in proportion', () => {
    const b = buildInvoice({ ...base, expenses: [] });
    const c = buildCreditNote(b, rupees(25000)); // 20% of the fee
    expect(c).toMatchObject({ taxableValue: rupees(25000), igst: rupees(4500), total: rupees(29500) });
    expect(c.lines[0]!.taxableValue).toBe(rupees(25000));
  });
  it('cannot credit more than was billed', () => {
    const b = buildInvoice({ ...base, expenses: [] });
    expect(() => buildCreditNote(b, b.taxableValue + 1)).toThrow(RangeError);
    expect(() => buildCreditNote(b, 0)).toThrow(RangeError);
  });
});

describe('amount in words (Indian system)', () => {
  it.each([
    [0, 'Rupees Zero Only'],
    [100, 'Rupees One Only'],
    [150_000_00, 'Rupees One Lakh Fifty Thousand Only'],
    [1_00_00_000_00, 'Rupees One Crore Only'],
    [1234567_89, 'Rupees Twelve Lakh Thirty-Four Thousand Five Hundred Sixty-Seven and Eighty-Nine Paise Only'],
    [19_00, 'Rupees Nineteen Only'],
    [2_50, 'Rupees Two and Fifty Paise Only'],
  ])('%i paise', (p, w) => expect(amountInWords(p)).toBe(w));
});

describe('GSTR-1 sections for the CA (US-07.12)', () => {
  const line = (rateBps: number, taxable: number, igst = 0, cgst = 0, sgst = 0, sac = '999631') => ({ rateBps, taxable: rupees(taxable), cgst: rupees(cgst), sgst: rupees(sgst), igst: rupees(igst), sac });
  const docs: Gstr1Doc[] = [
    { number: 'INV-2026-27/001', date: '2026-11-30', kind: 'INVOICE', status: 'ISSUED', recipientGstin: CLIENT_GSTIN, recipientName: 'Percept Live', placeOfSupplyState: '27', supplierState: '29', lines: [line(1800, 125000, 22500)], grossTotal: rupees(165900), pureAgent: rupees(18400) },
    { number: 'INV-2026-27/002', date: '2026-12-02', kind: 'INVOICE', status: 'ISSUED', recipientGstin: null, recipientName: 'Wedding', placeOfSupplyState: '30', supplierState: '29', lines: [line(1800, 100000, 18000)], grossTotal: rupees(118000), pureAgent: 0 },
    { number: 'INV-2026-27/003', date: '2026-12-03', kind: 'INVOICE', status: 'ISSUED', recipientGstin: null, recipientName: 'Big Wedding', placeOfSupplyState: '30', supplierState: '29', lines: [line(1800, 300000, 54000)], grossTotal: rupees(354000), pureAgent: 0 },
    { number: 'INV-2026-27/004', date: '2026-12-04', kind: 'INVOICE', status: 'ISSUED', recipientGstin: CLIENT_GSTIN, recipientName: 'Percept Live', placeOfSupplyState: '27', supplierState: '29', lines: [line(0, 140000)], grossTotal: rupees(140000), pureAgent: 0 },
    { number: 'INV-2026-27/005', date: '2026-12-05', kind: 'INVOICE', status: 'CANCELLED', recipientGstin: null, recipientName: 'x', placeOfSupplyState: '29', supplierState: '29', lines: [line(1800, 1000, 0, 90, 90)], grossTotal: rupees(1180), pureAgent: 0 },
    { number: 'CN-2026-27/001', date: '2026-12-10', kind: 'CREDIT_NOTE', status: 'ISSUED', recipientGstin: CLIENT_GSTIN, recipientName: 'Percept Live', placeOfSupplyState: '27', supplierState: '29', lines: [line(1800, 25000, 4500)], grossTotal: rupees(29500), pureAgent: 0, originalNumber: 'INV-2026-27/001', originalDate: '2026-11-30', reason: 'Fee reduced' },
  ];
  const r = buildGstr1(docs);
  const rows = (f: string) => r.files[f]!.trim().split('\n').slice(1);

  it('B2B: the invoice value includes the pure-agent ₹18,400, the taxable value does not', () => {
    expect(rows('b2b.csv')).toEqual([`${CLIENT_GSTIN},Percept Live,INV-2026-27/001,30-Nov-2026,165900.00,27-Maharashtra,N,Regular,18,125000.00,22500.00,0.00,0.00`]);
  });
  it('B2C inter-state above ₹2.5 lakh is invoice-wise (B2CL); smaller ones are summarised (B2CS)', () => {
    expect(rows('b2cl.csv')).toEqual(['INV-2026-27/003,03-Dec-2026,354000.00,30-Goa,18,300000.00,54000.00']);
    expect(rows('b2cs.csv')).toEqual(['30-Goa,18,100000.00,18000.00,0.00,0.00']);
  });
  it('nil-rated folk/classical goes to the exempt table, by registered/unregistered and inter/intra state', () => {
    expect(rows('exemp.csv')[0]).toBe('Inter-State supplies to registered persons,0.00,140000.00,0.00');
  });
  it('a credit note is reported against its original invoice', () => {
    expect(rows('cdnr.csv')[0]).toContain('CN-2026-27/001,10-Dec-2026');
    expect(rows('cdnr.csv')[0]).toContain('C,INV-2026-27/001,30-Nov-2026,27-Maharashtra,Fee reduced');
  });
  it('cancelled invoices are listed in documents issued but excluded from every value', () => {
    const d = rows('docs.csv');
    expect(d).toContain('Invoices for outward supply,INV-2026-27/001,INV-2026-27/005,5,1');
    expect(d).toContain('Credit Note,CN-2026-27/001,CN-2026-27/001,1,0');
    expect(r.files['b2b.csv']).not.toContain('INV-2026-27/005');
  });
  it('totals reconcile: taxable and IGST net of the credit note', () => {
    expect(r.totals).toEqual({ taxable: rupees(125000 + 100000 + 300000 + 140000 - 25000), cgst: 0, sgst: 0, igst: rupees(22500 + 18000 + 54000 - 4500) });
  });
  it('the HSN summary adds up per SAC', () => {
    expect(rows('hsn.csv')).toEqual(['999631,Services,NA,0,759500.00,665000.00,94500.00,0.00,0.00']);
  });
});
