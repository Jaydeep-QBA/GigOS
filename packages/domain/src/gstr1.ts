import { stateName } from './india.js';
import type { Paise } from './money.js';

/**
 * GSTR-1 working papers for the CA (US-07.12): B2B, B2CL, B2CS, Nil/Exempt, HSN/SAC summary, credit/debit notes and
 * documents issued, as CSV in the shapes the GST offline tool expects. This app does NOT file returns (non-goal): it
 * hands the CA clean, reconciled sections. Column layouts and thresholds are pending CA sign-off (plan gate G6).
 */

export interface Gstr1Line {
  rateBps: number;
  taxable: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  sac: string;
}

export interface Gstr1Doc {
  /** Invoice or credit note number. */
  number: string;
  date: string; // YYYY-MM-DD
  kind: 'INVOICE' | 'CREDIT_NOTE' | 'DEBIT_NOTE';
  status: string;
  recipientGstin: string | null;
  recipientName: string;
  placeOfSupplyState: string;
  supplierState: string;
  lines: Gstr1Line[];
  /** Everything billed, including pure-agent reimbursements (they are in invoice value but outside taxable value). */
  grossTotal: Paise;
  pureAgent: Paise;
  originalNumber?: string | null;
  originalDate?: string | null;
  reason?: string | null;
}

export interface Gstr1Options {
  /** B2C inter-state invoices above this value are reported invoice-wise (B2CL). Default ₹2.5 lakh. */
  b2clThreshold?: Paise;
}

const rs = (p: Paise) => (p / 100).toFixed(2);
const rate = (bps: number) => (bps / 100).toFixed(2).replace(/\.00$/, '');
const dmy = (d: string) => `${d.slice(8)}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}`;
const pos = (code: string) => `${code}-${stateName(code)}`;

function csv(headers: string[], rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

export interface Gstr1Result {
  files: Record<string, string>;
  /** Totals for reconciliation against the invoice register. */
  totals: { taxable: Paise; cgst: Paise; sgst: Paise; igst: Paise };
}

export function buildGstr1(docs: readonly Gstr1Doc[], opts: Gstr1Options = {}): Gstr1Result {
  const b2cl = opts.b2clThreshold ?? 25_000_000;
  const live = docs.filter((d) => d.status !== 'CANCELLED');
  const invoices = live.filter((d) => d.kind === 'INVOICE');
  const notes = live.filter((d) => d.kind !== 'INVOICE');

  const b2b: (string | number)[][] = [];
  const b2clRows: (string | number)[][] = [];
  const b2cs = new Map<string, { pos: string; rate: number; taxable: Paise; cgst: Paise; sgst: Paise; igst: Paise }>();
  const exemp = { interReg: 0, intraReg: 0, interUnreg: 0, intraUnreg: 0 };
  const hsn = new Map<string, { sac: string; value: Paise; taxable: Paise; igst: Paise; cgst: Paise; sgst: Paise }>();

  for (const d of invoices) {
    const inter = d.placeOfSupplyState !== d.supplierState;
    for (const l of d.lines) {
      if (l.rateBps === 0) {
        if (d.recipientGstin) exemp[inter ? 'interReg' : 'intraReg'] += l.taxable;
        else exemp[inter ? 'interUnreg' : 'intraUnreg'] += l.taxable;
      } else if (d.recipientGstin) {
        b2b.push([d.recipientGstin, d.recipientName, d.number, dmy(d.date), rs(d.grossTotal), pos(d.placeOfSupplyState), 'N', 'Regular', rate(l.rateBps), rs(l.taxable), rs(l.igst), rs(l.cgst), rs(l.sgst)]);
      } else if (inter && d.grossTotal > b2cl) {
        b2clRows.push([d.number, dmy(d.date), rs(d.grossTotal), pos(d.placeOfSupplyState), rate(l.rateBps), rs(l.taxable), rs(l.igst)]);
      } else {
        const k = `${d.placeOfSupplyState}|${l.rateBps}`;
        const e = b2cs.get(k) ?? { pos: d.placeOfSupplyState, rate: l.rateBps, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
        e.taxable += l.taxable; e.cgst += l.cgst; e.sgst += l.sgst; e.igst += l.igst;
        b2cs.set(k, e);
      }
      const h = hsn.get(l.sac) ?? { sac: l.sac, value: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      h.value += l.taxable + l.cgst + l.sgst + l.igst; h.taxable += l.taxable; h.igst += l.igst; h.cgst += l.cgst; h.sgst += l.sgst;
      hsn.set(l.sac, h);
    }
  }

  const cdn: (string | number)[][] = [];
  const cdnur: (string | number)[][] = [];
  for (const n of notes) {
    for (const l of n.lines) {
      const type = n.kind === 'CREDIT_NOTE' ? 'C' : 'D';
      if (n.recipientGstin) cdn.push([n.recipientGstin, n.recipientName, n.number, dmy(n.date), type, n.originalNumber ?? '', n.originalDate ? dmy(n.originalDate) : '', pos(n.placeOfSupplyState), n.reason ?? '', rs(n.grossTotal), rate(l.rateBps), rs(l.taxable), rs(l.igst), rs(l.cgst), rs(l.sgst)]);
      else cdnur.push([n.number, dmy(n.date), type, n.originalNumber ?? '', n.originalDate ? dmy(n.originalDate) : '', pos(n.placeOfSupplyState), rs(n.grossTotal), rate(l.rateBps), rs(l.taxable), rs(l.igst), rs(l.cgst), rs(l.sgst)]);
    }
  }

  // Documents issued, per series (prefix before the running number).
  const series = new Map<string, { from: string; to: string; total: number; cancelled: number }>();
  for (const d of docs) {
    const key = d.number.replace(/\d+$/, '');
    const s = series.get(key) ?? { from: d.number, to: d.number, total: 0, cancelled: 0 };
    if (d.number < s.from) s.from = d.number;
    if (d.number > s.to) s.to = d.number;
    s.total++;
    if (d.status === 'CANCELLED') s.cancelled++;
    series.set(key, s);
  }

  const sum = (f: (l: Gstr1Line) => number, sign: (d: Gstr1Doc) => number) => live.reduce((a, d) => a + sign(d) * d.lines.reduce((x, l) => x + f(l), 0), 0);
  const sign = (d: Gstr1Doc) => (d.kind === 'CREDIT_NOTE' ? -1 : 1);

  return {
    files: {
      'b2b.csv': csv(['GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Reverse Charge', 'Invoice Type', 'Rate', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'], b2b),
      'b2cl.csv': csv(['Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Rate', 'Taxable Value', 'Integrated Tax'], b2clRows),
      'b2cs.csv': csv(['Place Of Supply', 'Rate', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'], [...b2cs.values()].map((e) => [pos(e.pos), rate(e.rate), rs(e.taxable), rs(e.igst), rs(e.cgst), rs(e.sgst)])),
      'exemp.csv': csv(['Description', 'Nil Rated Supplies', 'Exempted (other than nil rated/non GST supply)', 'Non-GST supplies'], [
        ['Inter-State supplies to registered persons', rs(0), rs(exemp.interReg), rs(0)],
        ['Intra-State supplies to registered persons', rs(0), rs(exemp.intraReg), rs(0)],
        ['Inter-State supplies to unregistered persons', rs(0), rs(exemp.interUnreg), rs(0)],
        ['Intra-State supplies to unregistered persons', rs(0), rs(exemp.intraUnreg), rs(0)],
      ]),
      'hsn.csv': csv(['HSN/SAC', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'], [...hsn.values()].map((h) => [h.sac, 'Services', 'NA', 0, rs(h.value), rs(h.taxable), rs(h.igst), rs(h.cgst), rs(h.sgst)])),
      'cdnr.csv': csv(['GSTIN/UIN of Recipient', 'Receiver Name', 'Note Number', 'Note date', 'Note Type', 'Original Invoice Number', 'Original Invoice date', 'Place Of Supply', 'Reason', 'Note Value', 'Rate', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'], cdn),
      'cdnur.csv': csv(['Note Number', 'Note date', 'Note Type', 'Original Invoice Number', 'Original Invoice date', 'Place Of Supply', 'Note Value', 'Rate', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'], cdnur),
      'docs.csv': csv(['Nature of Document', 'Sr. No. From', 'Sr. No. To', 'Total Number', 'Cancelled'], [...series.values()].map((s) => [s.from.startsWith('CN') ? 'Credit Note' : s.from.startsWith('DN') ? 'Debit Note' : 'Invoices for outward supply', s.from, s.to, s.total, s.cancelled])),
    },
    totals: { taxable: sum((l) => l.taxable, sign), cgst: sum((l) => l.cgst, sign), sgst: sum((l) => l.sgst, sign), igst: sum((l) => l.igst, sign) },
  };
}
