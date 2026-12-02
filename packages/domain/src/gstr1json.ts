import type { Gstr1Doc, Gstr1Options } from './gstr1.js';
import type { Paise } from './money.js';

/**
 * GSTR-1 as the JSON file the GST portal's offline tool and "Upload JSON" accept. This app does not file returns: it
 * produces the file, the CA (or the artist) uploads it. Field names follow the portal's offline schema; the layout is
 * pending CA sign-off with the CSV layouts (plan gate G6) and must be tried on the portal before release.
 */

export type Gstr1Period = { kind: 'MONTH' | 'QUARTER'; /** MMYYYY of the last month covered, as the portal wants it. */ fp: string; from: string; to: string };

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A return period is one calendar month, or one calendar quarter for QRMP filers. Anything else is refused. */
export function gstr1Period(from: string, to: string): Gstr1Period | null {
  const ok = /^\d{4}-\d{2}-\d{2}$/;
  if (!ok.test(from) || !ok.test(to)) return null;
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  if (fd !== 1 || td !== lastDay(ty, tm)) return null;
  const months = (ty - fy) * 12 + (tm - fm) + 1;
  if (months === 1) return { kind: 'MONTH', fp: `${String(tm).padStart(2, '0')}${ty}`, from, to };
  // Quarters are Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec.
  if (months === 3 && (fm - 1) % 3 === 0) return { kind: 'QUARTER', fp: `${String(tm).padStart(2, '0')}${ty}`, from, to };
  return null;
}

export interface Gstr1JsonOptions extends Gstr1Options {
  gstin: string;
  period: Gstr1Period;
  /** Aggregate turnover of the previous financial year (portal field `gt`); the CA confirms it. */
  aggregateTurnover?: Paise;
  /** Turnover so far this financial year (`cur_gt`). */
  currentTurnover?: Paise;
}

const n = (p: Paise) => Math.round(p) / 100;
const dmy = (d: string) => `${d.slice(8)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const rt = (bps: number) => bps / 100;

type Det = { rt: number; txval: number; iamt: number; camt: number; samt: number; csamt: number };
type Item = { num: number; itm_det: Det };

/** One item per tax rate, as the portal requires, in rate order. */
function items(lines: Gstr1Doc['lines']): Item[] {
  const by = new Map<number, { t: Paise; i: Paise; c: Paise; s: Paise }>();
  for (const l of lines) {
    if (l.rateBps === 0) continue;
    const e = by.get(l.rateBps) ?? { t: 0, i: 0, c: 0, s: 0 };
    e.t += l.taxable; e.i += l.igst; e.c += l.cgst; e.s += l.sgst;
    by.set(l.rateBps, e);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([bps, e], k) => ({ num: k + 1, itm_det: { rt: rt(bps), txval: n(e.t), iamt: n(e.i), camt: n(e.c), samt: n(e.s), csamt: 0 } }));
}

export function buildGstr1Json(docs: readonly Gstr1Doc[], o: Gstr1JsonOptions): Record<string, unknown> {
  const b2clMax = o.b2clThreshold ?? 25_000_000;
  const live = docs.filter((d) => d.status !== 'CANCELLED');
  const invoices = live.filter((d) => d.kind === 'INVOICE');
  const notes = live.filter((d) => d.kind !== 'INVOICE');
  const posOf = (d: Gstr1Doc) => d.placeOfSupplyState;

  const b2b = new Map<string, unknown[]>();
  const b2cl = new Map<string, unknown[]>();
  const b2cs = new Map<string, { sply_ty: 'INTRA' | 'INTER'; pos: string; typ: 'OE'; rt: number; t: Paise; i: Paise; c: Paise; s: Paise }>();
  const exemp = { INTRB2B: 0, INTRB2C: 0, INTRAB2B: 0, INTRAB2C: 0 };
  const hsn = new Map<string, { t: Paise; v: Paise; i: Paise; c: Paise; s: Paise }>();

  for (const d of invoices) {
    const inter = posOf(d) !== d.supplierState;
    for (const l of d.lines) {
      if (l.rateBps === 0) exemp[`${inter ? 'INTR' : 'INTRA'}${d.recipientGstin ? 'B2B' : 'B2C'}` as keyof typeof exemp] += l.taxable;
      const h = hsn.get(l.sac) ?? { t: 0, v: 0, i: 0, c: 0, s: 0 };
      h.t += l.taxable; h.v += l.taxable + l.cgst + l.sgst + l.igst; h.i += l.igst; h.c += l.cgst; h.s += l.sgst;
      hsn.set(l.sac, h);
    }
    const taxed = d.lines.filter((l) => l.rateBps !== 0);
    if (!taxed.length) continue;
    if (d.recipientGstin) {
      const list = b2b.get(d.recipientGstin) ?? [];
      list.push({ inum: d.number, idt: dmy(d.date), val: n(d.grossTotal), pos: posOf(d), rchrg: 'N', inv_typ: 'R', itms: items(taxed) });
      b2b.set(d.recipientGstin, list);
    } else if (inter && d.grossTotal > b2clMax) {
      const list = b2cl.get(posOf(d)) ?? [];
      list.push({ inum: d.number, idt: dmy(d.date), val: n(d.grossTotal), itms: items(taxed) });
      b2cl.set(posOf(d), list);
    } else {
      for (const l of taxed) {
        const k = `${posOf(d)}|${inter ? 'INTER' : 'INTRA'}|${l.rateBps}`;
        const e = b2cs.get(k) ?? { sply_ty: inter ? ('INTER' as const) : ('INTRA' as const), pos: posOf(d), typ: 'OE' as const, rt: rt(l.rateBps), t: 0, i: 0, c: 0, s: 0 };
        e.t += l.taxable; e.i += l.igst; e.c += l.cgst; e.s += l.sgst;
        b2cs.set(k, e);
      }
    }
  }

  const cdnr = new Map<string, unknown[]>();
  const cdnur: unknown[] = [];
  for (const d of notes) {
    const taxed = d.lines.filter((l) => l.rateBps !== 0);
    if (!taxed.length) continue;
    const base = { ntty: d.kind === 'CREDIT_NOTE' ? 'C' : 'D', nt_num: d.number, nt_dt: dmy(d.date), val: n(d.grossTotal), pos: posOf(d), itms: items(taxed) };
    if (d.recipientGstin) {
      const list = cdnr.get(d.recipientGstin) ?? [];
      list.push({ ...base, rchrg: 'N', inv_typ: 'R' });
      cdnr.set(d.recipientGstin, list);
    } else cdnur.push({ ...base, typ: posOf(d) !== d.supplierState && d.grossTotal > b2clMax ? 'B2CL' : 'B2CS' });
  }

  // Documents issued, per series; a series ends where the running number starts.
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
  const docType = (from: string) => (from.startsWith('CN') ? 'Credit Note' : from.startsWith('DN') ? 'Debit Note' : 'Invoices for outward supply');
  const byType = new Map<string, unknown[]>();
  for (const s of series.values()) {
    const list = byType.get(docType(s.from)) ?? [];
    list.push({ num: list.length + 1, from: s.from, to: s.to, totnum: s.total, cancel: s.cancelled, net_issue: s.total - s.cancelled });
    byType.set(docType(s.from), list);
  }

  const out: Record<string, unknown> = { gstin: o.gstin, fp: o.period.fp, gt: n(o.aggregateTurnover ?? 0), cur_gt: n(o.currentTurnover ?? 0) };
  if (b2b.size) out['b2b'] = [...b2b.entries()].map(([ctin, inv]) => ({ ctin, inv }));
  if (b2cl.size) out['b2cl'] = [...b2cl.entries()].map(([pos, inv]) => ({ pos, inv }));
  if (b2cs.size) out['b2cs'] = [...b2cs.values()].map((e) => ({ sply_ty: e.sply_ty, pos: e.pos, typ: e.typ, rt: e.rt, txval: n(e.t), iamt: n(e.i), camt: n(e.c), samt: n(e.s), csamt: 0 }));
  if (Object.values(exemp).some((v) => v)) out['nil'] = { inv: (Object.keys(exemp) as (keyof typeof exemp)[]).map((k) => ({ sply_ty: k, expt_amt: n(exemp[k]), nil_amt: 0, ngsup_amt: 0 })) };
  if (cdnr.size) out['cdnr'] = [...cdnr.entries()].map(([ctin, nt]) => ({ ctin, nt }));
  if (cdnur.length) out['cdnur'] = cdnur;
  if (hsn.size) out['hsn'] = { data: [...hsn.entries()].map(([sac, h], k) => ({ num: k + 1, hsn_sc: sac, desc: 'Services', uqc: 'NA', qty: 0, val: n(h.v), txval: n(h.t), iamt: n(h.i), camt: n(h.c), samt: n(h.s), csamt: 0 })) };
  if (byType.size) out['doc_issue'] = { doc_det: [...byType.entries()].map(([doc_typ, docs2], k) => ({ doc_num: k + 1, doc_typ, docs: docs2 })) };
  return out;
}
