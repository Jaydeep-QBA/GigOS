import { describe, expect, it } from 'vitest';
import { classifyReimbursement, computeInvoiceTax, SAC, thresholdStatus, type InvoiceTaxInput } from '../src/gst.js';
import { rupees } from '../src/money.js';
import { gstin } from './helpers.js';

const MH = '27';
const KA = '29';
const GA = '30';
const DL = '07';

function invoice(opts: {
  supplierState: string;
  venue: string;
  clientState?: string; // undefined → B2C
  fee: number;
  folk?: boolean;
  brandAmbassador?: boolean;
  status?: 'REGULAR' | 'UNREGISTERED' | 'COMPOSITION';
}): InvoiceTaxInput {
  return {
    supplier: { stateCode: opts.supplierState, gstStatus: opts.status ?? 'REGULAR' },
    recipient: { gstin: opts.clientState ? gstin(opts.clientState, 'AAACB8921K') : null },
    venueStateCode: opts.venue,
    lines: [
      {
        description: 'Live musical performance fee',
        sac: SAC.LIVE_PERFORMANCE,
        amount: rupees(opts.fee),
        folkClassical: opts.folk ?? false,
        notBrandAmbassador: opts.brandAmbassador === undefined ? true : !opts.brandAmbassador,
      },
    ],
  };
}

// US-07.05 AC-4 — statutory matrix; must pass 100%.
describe('place of supply and GST split (US-07.05 matrix)', () => {
  it('#1 MH artist, Goa venue, Delhi B2B → IGST 18%, POS Delhi', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, clientState: DL, fee: 100000 }));
    expect(r.placeOfSupply).toEqual({ stateCode: DL, basis: 'B2B_RECIPIENT_STATE' });
    expect(r.supplyType).toBe('INTER_STATE');
    expect(r.igst).toBe(rupees(18000));
    expect(r.cgst + r.sgst).toBe(0);
  });
  it('#2 MH artist, Goa venue, B2C → IGST 18%, POS Goa', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, fee: 100000 }));
    expect(r.placeOfSupply).toEqual({ stateCode: GA, basis: 'B2C_VENUE_STATE' });
    expect(r.igst).toBe(rupees(18000));
  });
  it('#3 MH artist, Goa venue, MH B2B → CGST 9% + SGST 9%, POS MH', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, clientState: MH, fee: 100000 }));
    expect(r.placeOfSupply.stateCode).toBe(MH);
    expect(r.supplyType).toBe('INTRA_STATE');
    expect([r.cgst, r.sgst, r.igst]).toEqual([rupees(9000), rupees(9000), 0]);
  });
  it('#4 MH artist, Pune venue, B2C → CGST + SGST', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: MH, fee: 100000 }));
    expect([r.cgst, r.sgst, r.igst]).toEqual([rupees(9000), rupees(9000), 0]);
  });
  it('#5 KA artist, Pune venue, MH B2B, ₹1,25,000 → IGST ₹22,500', () => {
    const r = computeInvoiceTax(invoice({ supplierState: KA, venue: MH, clientState: MH, fee: 125000 }));
    expect(r.igst).toBe(rupees(22500));
  });
  it('#6 KA artist, Bengaluru venue, KA B2B, ₹1,25,000 → CGST ₹11,250 + SGST ₹11,250', () => {
    const r = computeInvoiceTax(invoice({ supplierState: KA, venue: KA, clientState: KA, fee: 125000 }));
    expect([r.cgst, r.sgst, r.igst]).toEqual([rupees(11250), rupees(11250), 0]);
  });
  it('#7 ₹1,40,000 classical, not brand ambassador → Nil', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, clientState: DL, fee: 140000, folk: true }));
    expect(r.totalTax).toBe(0);
    expect(r.lines[0]?.exemptionNote).toMatch(/NIL GST/);
  });
  it('#8 ₹1,50,000 classical (boundary) → Nil', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, fee: 150000, folk: true }));
    expect(r.totalTax).toBe(0);
  });
  it('#9 ₹1,60,000 classical → 18%', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, fee: 160000, folk: true }));
    expect(r.totalTax).toBe(rupees(28800));
    expect(r.lines[0]?.exemptionNote).toMatch(/exceeds/);
  });
  it('#10 ₹1,00,000 classical as brand ambassador → 18%', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, fee: 100000, folk: true, brandAmbassador: true }));
    expect(r.totalTax).toBe(rupees(18000));
  });
  it('#11 unregistered supplier → no GST lines, "Invoice" title', () => {
    const r = computeInvoiceTax(invoice({ supplierState: MH, venue: GA, clientState: DL, fee: 100000, status: 'UNREGISTERED' }));
    expect(r.totalTax).toBe(0);
    expect(r.documentTitle).toBe('INVOICE');
  });
  it('registered supplier issues a Tax Invoice; composition issues a Bill of Supply', () => {
    expect(computeInvoiceTax(invoice({ supplierState: MH, venue: MH, fee: 1000 })).documentTitle).toBe('TAX_INVOICE');
    expect(computeInvoiceTax(invoice({ supplierState: MH, venue: MH, fee: 1000, status: 'COMPOSITION' })).documentTitle).toBe(
      'BILL_OF_SUPPLY',
    );
  });
  it('an invalid client GSTIN falls back to B2C (venue state) with a note', () => {
    const input = invoice({ supplierState: KA, venue: KA, fee: 100000 });
    input.recipient.gstin = '27AAACB8921K1Z0';
    const r = computeInvoiceTax(input);
    expect(r.isB2B).toBe(false);
    expect(r.placeOfSupply.stateCode).toBe(KA);
    expect(r.notes[0]).toMatch(/invalid/);
  });
});

// EP-07 reference example: KA supplier, MH B2B client, ₹1,25,000 fee, ₹18,400 reimbursement.
describe('Rule 33 pure agent vs incidental (US-07.06 reference example)', () => {
  const base = () => invoice({ supplierState: KA, venue: MH, clientState: MH, fee: 125000 });
  it('pure agent: taxable ₹1,25,000, IGST ₹22,500, gross ₹1,65,900', () => {
    const r = computeInvoiceTax({
      ...base(),
      reimbursements: [{ description: 'Flights & hotel', amount: rupees(18400), treatment: 'PURE_AGENT_RULE33' }],
    });
    expect(r.taxableValue).toBe(rupees(125000));
    expect(r.igst).toBe(rupees(22500));
    expect(r.pureAgentTotal).toBe(rupees(18400));
    expect(r.grossTotal).toBe(rupees(165900));
  });
  it('incidental: taxable ₹1,43,400, IGST ₹25,812, gross ₹1,69,212', () => {
    const r = computeInvoiceTax({
      ...base(),
      reimbursements: [{ description: 'Flights & hotel', amount: rupees(18400), treatment: 'INCIDENTAL_TAXABLE' }],
    });
    expect(r.taxableValue).toBe(rupees(143400));
    expect(r.igst).toBe(rupees(25812));
    expect(r.pureAgentTotal).toBe(0);
    expect(r.grossTotal).toBe(rupees(169212));
  });
  it('classifies the three statutory checks', () => {
    const client = gstin(MH, 'AAACB8921K');
    expect(
      classifyReimbursement({ priorAuthorizationEvidenceId: 'ev-1', billInClientNameAndGstin: true, billGstin: client, clientGstin: client, zeroMarkup: true }),
    ).toEqual({ treatment: 'PURE_AGENT_RULE33', failures: [] });
    const r = classifyReimbursement({ priorAuthorizationEvidenceId: null, billInClientNameAndGstin: true, billGstin: gstin(KA), clientGstin: client, zeroMarkup: false });
    expect(r.treatment).toBe('INCIDENTAL_TAXABLE');
    expect(r.failures).toEqual(['NO_PRIOR_AUTHORIZATION', 'BILL_GSTIN_MISMATCH', 'MARKUP_CHARGED']);
  });
});

describe('registration threshold guardian (US-07.02)', () => {
  it('uses ₹20 lakh normally and ₹10 lakh in the four NE states', () => {
    expect(thresholdStatus(rupees(1740000), KA)).toEqual({ threshold: rupees(2000000), percent: 87, level: 'WARN_80' });
    expect(thresholdStatus(rupees(1599999), KA).level).toBe('OK');
    expect(thresholdStatus(rupees(1600000), KA).level).toBe('WARN_80');
    expect(thresholdStatus(rupees(1900000), KA).level).toBe('WARN_95');
    expect(thresholdStatus(rupees(2000001), KA).level).toBe('EXCEEDED');
    expect(thresholdStatus(rupees(800000), '14').level).toBe('WARN_80');
    expect(thresholdStatus(rupees(950000), '16').level).toBe('WARN_95');
  });
});
