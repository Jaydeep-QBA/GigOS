import { describe, expect, it } from 'vitest';
import { buildGstr1, buildGstr1Json, gstr1Period, type Gstr1Doc } from '../src/index.js';

const line = (taxable: number, rateBps: number, kind: 'INTRA' | 'INTER', sac = '998596') => {
  const tax = Math.round((taxable * rateBps) / 10_000);
  return kind === 'INTER' ? { rateBps, taxable, igst: tax, cgst: 0, sgst: 0, sac } : { rateBps, taxable, igst: 0, cgst: tax / 2, sgst: tax / 2, sac };
};
const doc = (o: Partial<Gstr1Doc> & { number: string }): Gstr1Doc => ({
  date: '2026-12-10', kind: 'INVOICE', status: 'ISSUED', recipientGstin: null, recipientName: 'Client', placeOfSupplyState: '27', supplierState: '29', lines: [], grossTotal: 0, pureAgent: 0, ...o,
});
const period = gstr1Period('2026-12-01', '2026-12-31')!;
const docs: Gstr1Doc[] = [
  doc({ number: 'INV-2026-27/001', recipientGstin: '27AAACB8921K1ZX', recipientName: 'Percept Live', lines: [line(10_000_000, 1800, 'INTER'), line(1_000_000, 500, 'INTER')], grossTotal: 11_990_000 }),
  doc({ number: 'INV-2026-27/002', recipientGstin: '27AAACB8921K1ZX', date: '2026-12-12', lines: [line(2_000_000, 1800, 'INTER')], grossTotal: 2_360_000 }),
  doc({ number: 'INV-2026-27/003', lines: [line(30_000_000, 1800, 'INTER')], grossTotal: 35_400_000 }), // B2C, inter-state, above ₹2.5 lakh
  doc({ number: 'INV-2026-27/004', placeOfSupplyState: '29', lines: [line(500_000, 1800, 'INTRA')], grossTotal: 590_000 }), // B2C small
  doc({ number: 'INV-2026-27/005', lines: [{ rateBps: 0, taxable: 700_000, igst: 0, cgst: 0, sgst: 0, sac: '998596' }], grossTotal: 700_000 }),
  doc({ number: 'INV-2026-27/006', status: 'CANCELLED', lines: [line(1_000_000, 1800, 'INTER')], grossTotal: 1_180_000 }),
  doc({ number: 'CN-2026-27/001', kind: 'CREDIT_NOTE', recipientGstin: '27AAACB8921K1ZX', originalNumber: 'INV-2026-27/001', originalDate: '2026-12-10', lines: [line(1_000_000, 1800, 'INTER')], grossTotal: 1_180_000 }),
];

describe('GSTR-1 return period', () => {
  it('accepts a whole month or a whole calendar quarter', () => {
    expect(gstr1Period('2026-12-01', '2026-12-31')).toEqual({ kind: 'MONTH', fp: '122026', from: '2026-12-01', to: '2026-12-31' });
    expect(gstr1Period('2027-02-01', '2027-02-28')).toMatchObject({ kind: 'MONTH', fp: '022027' });
    expect(gstr1Period('2028-02-01', '2028-02-29')).toMatchObject({ kind: 'MONTH' });
    expect(gstr1Period('2026-10-01', '2026-12-31')).toEqual({ kind: 'QUARTER', fp: '122026', from: '2026-10-01', to: '2026-12-31' });
    expect(gstr1Period('2027-01-01', '2027-03-31')).toMatchObject({ kind: 'QUARTER', fp: '032027' });
  });
  it('refuses part months, odd spans and quarters that do not start in Jan, Apr, Jul or Oct', () => {
    expect(gstr1Period('2026-12-02', '2026-12-31')).toBeNull();
    expect(gstr1Period('2026-12-01', '2026-12-30')).toBeNull();
    expect(gstr1Period('2026-11-01', '2026-12-31')).toBeNull();
    expect(gstr1Period('2026-11-01', '2027-01-31')).toBeNull();
    expect(gstr1Period('2026-04-01', '2026-12-31')).toBeNull();
    expect(gstr1Period('nope', '2026-12-31')).toBeNull();
  });
});

describe('GSTR-1 portal JSON', () => {
  const j = buildGstr1Json(docs, { gstin: '29AABCM4120F1ZK', period }) as any;
  it('names the taxpayer and the period', () => {
    expect(j).toMatchObject({ gstin: '29AABCM4120F1ZK', fp: '122026', gt: 0, cur_gt: 0 });
  });
  it('groups B2B invoices by recipient, one item per rate, with dd-mm-yyyy dates and rupee amounts', () => {
    expect(j.b2b).toEqual([
      {
        ctin: '27AAACB8921K1ZX',
        inv: [
          { inum: 'INV-2026-27/001', idt: '10-12-2026', val: 119_900, pos: '27', rchrg: 'N', inv_typ: 'R', itms: [{ num: 1, itm_det: { rt: 5, txval: 10_000, iamt: 500, camt: 0, samt: 0, csamt: 0 } }, { num: 2, itm_det: { rt: 18, txval: 100_000, iamt: 18_000, camt: 0, samt: 0, csamt: 0 } }] },
          { inum: 'INV-2026-27/002', idt: '12-12-2026', val: 23_600, pos: '27', rchrg: 'N', inv_typ: 'R', itms: [{ num: 1, itm_det: { rt: 18, txval: 20_000, iamt: 3_600, camt: 0, samt: 0, csamt: 0 } }] },
        ],
      },
    ]);
  });
  it('reports large inter-state B2C invoice by invoice and the rest by state and rate', () => {
    expect(j.b2cl).toEqual([{ pos: '27', inv: [{ inum: 'INV-2026-27/003', idt: '10-12-2026', val: 354_000, itms: [{ num: 1, itm_det: { rt: 18, txval: 300_000, iamt: 54_000, camt: 0, samt: 0, csamt: 0 } }] }] }]);
    expect(j.b2cs).toEqual([{ sply_ty: 'INTRA', pos: '29', typ: 'OE', rt: 18, txval: 5_000, iamt: 0, camt: 450, samt: 450, csamt: 0 }]);
  });
  it('puts zero-rated supplies in the nil/exempt table and leaves cancelled documents out of every table but the count', () => {
    expect(j.nil.inv).toEqual([
      { sply_ty: 'INTRB2B', expt_amt: 0, nil_amt: 0, ngsup_amt: 0 },
      { sply_ty: 'INTRB2C', expt_amt: 7_000, nil_amt: 0, ngsup_amt: 0 },
      { sply_ty: 'INTRAB2B', expt_amt: 0, nil_amt: 0, ngsup_amt: 0 },
      { sply_ty: 'INTRAB2C', expt_amt: 0, nil_amt: 0, ngsup_amt: 0 },
    ]);
    expect(JSON.stringify(j.b2b) + JSON.stringify(j.b2cl) + JSON.stringify(j.b2cs)).not.toContain('/006');
    expect(j.doc_issue.doc_det).toEqual([
      { doc_num: 1, doc_typ: 'Invoices for outward supply', docs: [{ num: 1, from: 'INV-2026-27/001', to: 'INV-2026-27/006', totnum: 6, cancel: 1, net_issue: 5 }] },
      { doc_num: 2, doc_typ: 'Credit Note', docs: [{ num: 1, from: 'CN-2026-27/001', to: 'CN-2026-27/001', totnum: 1, cancel: 0, net_issue: 1 }] },
    ]);
  });
  it('lists credit notes against the registered recipient, and totals the HSN/SAC summary', () => {
    expect(j.cdnr).toEqual([{ ctin: '27AAACB8921K1ZX', nt: [{ ntty: 'C', nt_num: 'CN-2026-27/001', nt_dt: '10-12-2026', val: 11_800, pos: '27', itms: [{ num: 1, itm_det: { rt: 18, txval: 10_000, iamt: 1_800, camt: 0, samt: 0, csamt: 0 } }], rchrg: 'N', inv_typ: 'R' }] }]);
    expect(j.cdnur).toBeUndefined();
    expect(j.hsn.data).toHaveLength(1);
    expect(j.hsn.data[0]).toMatchObject({ num: 1, hsn_sc: '998596', uqc: 'NA', qty: 0 });
  });
  it('agrees with the CSV working papers on the invoices it carries', () => {
    const csv = buildGstr1(docs);
    const taxable = (j.b2b as any[]).flatMap((c) => c.inv).flatMap((i) => i.itms).reduce((a: number, x: any) => a + x.itm_det.txval, 0)
      + (j.b2cl as any[]).flatMap((c) => c.inv).flatMap((i) => i.itms).reduce((a: number, x: any) => a + x.itm_det.txval, 0)
      + (j.b2cs as any[]).reduce((a: number, x: any) => a + x.txval, 0);
    // Invoices only (credit notes are reduced in the CSV total): 100,000 + 20,000 + 10,000 + 300,000 + 5,000 rupees.
    expect(taxable).toBe(435_000);
    expect(csv.totals.taxable / 100).toBe(435_000 + 7_000 - 10_000);
  });
  it('leaves out tables with nothing in them, and takes the turnover figures it is given', () => {
    const e = buildGstr1Json([], { gstin: '29AABCM4120F1ZK', period, aggregateTurnover: 150_000_000, currentTurnover: 40_000_000 });
    expect(e).toEqual({ gstin: '29AABCM4120F1ZK', fp: '122026', gt: 1_500_000, cur_gt: 400_000 });
  });
});
