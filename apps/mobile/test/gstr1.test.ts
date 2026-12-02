import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type Gstr1Summary } from '../src/invoicing/api';
import { defaultGstr1Range, gstr1RangeLabel, gstr1View, shiftGstr1Range, toggleGstr1Kind } from '../src/invoicing/viewmodel';

describe('GSTR-1 period picking', () => {
  it('starts on the month that has just finished, across a year end too', () => {
    expect(defaultGstr1Range('2027-01-12')).toEqual({ kind: 'MONTH', from: '2026-12-01', to: '2026-12-31' });
    expect(defaultGstr1Range('2027-03-01')).toEqual({ kind: 'MONTH', from: '2027-02-01', to: '2027-02-28' });
    expect(defaultGstr1Range('2028-03-05')).toEqual({ kind: 'MONTH', from: '2028-02-01', to: '2028-02-29' });
    expect(defaultGstr1Range('2026-01-03')).toEqual({ kind: 'MONTH', from: '2025-12-01', to: '2025-12-31' });
  });
  it('steps by a month or by a quarter and names the period', () => {
    const dec = defaultGstr1Range('2027-01-12');
    expect(shiftGstr1Range(dec, -1)).toEqual({ kind: 'MONTH', from: '2026-11-01', to: '2026-11-30' });
    expect(shiftGstr1Range(dec, 1)).toEqual({ kind: 'MONTH', from: '2027-01-01', to: '2027-01-31' });
    expect(gstr1RangeLabel(dec)).toBe('December 2026');
    const q = toggleGstr1Kind(dec);
    expect(q).toEqual({ kind: 'QUARTER', from: '2026-10-01', to: '2026-12-31' });
    expect(gstr1RangeLabel(q)).toBe('Oct–Dec 2026');
    expect(shiftGstr1Range(q, 1)).toEqual({ kind: 'QUARTER', from: '2027-01-01', to: '2027-03-31' });
    expect(shiftGstr1Range(q, -1)).toEqual({ kind: 'QUARTER', from: '2026-07-01', to: '2026-09-30' });
    expect(toggleGstr1Kind(q)).toEqual(dec);
  });
});

const ready: Gstr1Summary = {
  period: { kind: 'MONTH', fp: '112026', from: '2026-11-01', to: '2026-11-30' }, ready: true, reason: null, supplier: { legalName: 'The Kaveri Collective LLP', gstin: '29AABCM4120F1ZK' },
  counts: { invoices: 2, creditNotes: 1, debitNotes: 0, cancelled: 1, b2b: 2, b2cl: 0, b2cs: 0, nilRated: 0 }, totals: { taxable: 12_500_000, igst: 2_250_000, cgst: 0, sgst: 0 },
};

describe('GSTR-1 summary wording', () => {
  it('shows counts and totals, hiding taxes that are zero', () => {
    const v = gstr1View(ready);
    expect(v).toMatchObject({ canExport: true, reason: null, headline: '3 documents for 29AABCM4120F1ZK' });
    expect(v.rows).toEqual([
      { label: 'Invoices', value: '2' },
      { label: 'Credit and debit notes', value: '1' },
      { label: 'Cancelled (counted, not taxed)', value: '1' },
      { label: 'Taxable value', value: '₹1,25,000' },
      { label: 'IGST', value: '₹22,500' },
    ]);
    expect(v.note).toMatch(/does not file the return/);
  });
  it('says so when nothing was billed, and explains why a period cannot be exported', () => {
    expect(gstr1View({ ...ready, counts: { ...ready.counts, invoices: 0, creditNotes: 0, cancelled: 0 }, totals: { taxable: 0, igst: 0, cgst: 0, sgst: 0 } }).headline).toBe('No invoices in this period');
    expect(gstr1View({ ...ready, ready: false, reason: 'GSTR-1 is only for GST-registered suppliers', supplier: null })).toMatchObject({ canExport: false, reason: 'GSTR-1 is only for GST-registered suppliers', headline: 'Not ready' });
  });
});

describe('GSTR-1 API client', () => {
  it('asks for the summary and for each file format, sending the sign-in token', async () => {
    const calls: { url: string; auth?: string }[] = [];
    const fetchImpl = (async (url: string, init: { headers?: Record<string, string> }) => {
      calls.push({ url, auth: init.headers?.['authorization'] });
      return { status: 200, headers: { get: (h: string) => (h === 'content-disposition' ? 'attachment; filename="GSTR1_X_112026.zip"' : null) }, json: async () => ready, arrayBuffer: async () => new Uint8Array([80, 75]).buffer };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    expect((await api.gstr1Summary('w1', '2026-11-01', '2026-11-30')).ready).toBe(true);
    const z = await api.gstr1File('w1', '2026-11-01', '2026-11-30', 'zip');
    expect(z.name).toBe('GSTR1_X_112026.zip');
    expect([...z.bytes]).toEqual([80, 75]);
    await api.gstr1File('w1', '2026-11-01', '2026-11-30', 'json');
    expect(calls.map((c) => c.url)).toEqual([
      'http://api/workspaces/w1/gstr1/summary?from=2026-11-01&to=2026-11-30',
      'http://api/workspaces/w1/gstr1/export?from=2026-11-01&to=2026-11-30&format=zip',
      'http://api/workspaces/w1/gstr1/export?from=2026-11-01&to=2026-11-30&format=json',
    ]);
    expect(calls.every((c) => c.auth === 'Bearer t')).toBe(true);
  });
});
