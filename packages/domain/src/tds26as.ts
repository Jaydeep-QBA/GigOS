import { fyCode, fyQuarter } from './dates.js';
import type { Paise } from './money.js';

/**
 * Form 26AS / AIS import and reconciliation against the TDS ledger (US-08.04).
 * Files are parsed from their bytes in place. Nothing here ever asks for portal credentials.
 * Section names are matched loosely (194J = 393(1) professional) pending CA sign-off (OQ-03/19).
 */

export type Quarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';

export interface TdsEntry {
  deductorTan: string;
  deductorName: string;
  section: string;
  /** The transaction (payment or credit) date, YYYY-MM-DD. */
  date: string;
  grossPaise: Paise;
  tdsPaise: Paise;
  /** TDS deposited with the government; equals tdsPaise when the file does not say. */
  depositedPaise: Paise;
}

export interface SkippedRow {
  row: number;
  reason: string;
}

export interface ParsedEntries {
  entries: TdsEntry[];
  skipped: SkippedRow[];
}

export const TAN_PATTERN = /^[A-Z]{4}\d{5}[A-Z]$/;

type Rec = Record<string, unknown>;

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');

function validDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** "12-Jun-2026", "12/06/2026", "12-06-2026", "2026-06-12" or an Excel serial number → YYYY-MM-DD. */
export function parseDateLoose(v: unknown): string | null {
  if (typeof v === 'number' && v > 30000 && v < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86_400_000).toISOString().slice(0, 10);
  }
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return validDate(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ](\d{4})$/.exec(s);
  if (m) return MONTHS[m[2]!.toLowerCase()] ? validDate(+m[3]!, MONTHS[m[2]!.toLowerCase()]!, +m[1]!) : null;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return validDate(+m[3]!, +m[2]!, +m[1]!);
  if (/^\d{5}$/.test(s)) return parseDateLoose(Number(s));
  return null;
}

/** "1,25,000.50", "₹ 1,25,000", 125000.5 → paise. Null when it is not an amount. */
export function parseAmountPaise(v: unknown): Paise | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const s = String(v ?? '').replace(/[₹,\s]|rs\.?|inr/gi, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100);
}

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');

interface Cols {
  tan?: string; name?: string; section?: string; date?: string; gross?: string; tds?: string; deposited?: string;
}

/** Work out which column is which from the header names, so that 26AS, AIS and a CA's own sheets all load. */
function columns(keys: string[]): Cols {
  const c: Cols = {};
  const find = (...tests: ((n: string) => boolean)[]) => {
    for (const t of tests) {
      const k = keys.find((x) => t(norm(x)));
      if (k !== undefined) return k;
    }
    return undefined;
  };
  c.tan = find((n) => n.includes('tan') && !n.includes('stan'));
  c.name = find((n) => n.includes('name'), (n) => n === 'deductor');
  c.section = find((n) => n.includes('section'));
  c.date = find((n) => n.includes('transaction') && n.includes('date'), (n) => n.includes('payment') && n.includes('date'), (n) => n.includes('booking') && n.includes('date'), (n) => n.includes('date'));
  c.deposited = find((n) => n.includes('deposit'));
  c.tds = find((n) => n === 'tds' || n === 'tdsamount' || n.includes('taxdeducted') || n.includes('tdsdeducted') || n.includes('amountofdeduction'));
  c.gross = find((n) => n.includes('amountpaid'), (n) => n.includes('gross'), (n) => n === 'amount' || n === 'amountrs');
  return c;
}

const text = (v: unknown) => (v === undefined || v === null ? '' : String(v)).trim();

/** Turn rows of header → value into entries; rows that cannot be read are reported, never silently dropped. */
export function entriesFromRecords(records: Rec[]): ParsedEntries {
  const entries: TdsEntry[] = [];
  const skipped: SkippedRow[] = [];
  records.forEach((r, i) => {
    const row = i + 1;
    const c = columns(Object.keys(r));
    const tan = text(c.tan && r[c.tan]).toUpperCase().replace(/\s/g, '');
    const date = c.date ? parseDateLoose(r[c.date]) : null;
    const tds = c.tds ? parseAmountPaise(r[c.tds]) : null;
    const gross = c.gross ? parseAmountPaise(r[c.gross]) : null;
    const dep = c.deposited ? parseAmountPaise(r[c.deposited]) : null;
    if (!TAN_PATTERN.test(tan)) return void skipped.push({ row, reason: 'No valid deductor TAN' });
    if (!date) return void skipped.push({ row, reason: 'No readable transaction date' });
    if (tds === null && dep === null) return void skipped.push({ row, reason: 'No tax deducted amount' });
    if (gross === null) return void skipped.push({ row, reason: 'No amount paid or credited' });
    entries.push({
      deductorTan: tan,
      deductorName: text(c.name && r[c.name]),
      section: text(c.section && r[c.section]).toUpperCase().replace(/\s/g, ''),
      date,
      grossPaise: gross,
      tdsPaise: tds ?? dep!,
      depositedPaise: dep ?? tds!,
    });
  });
  return { entries, skipped };
}

/** Comma-separated text with quoted fields and a header row. */
export function parseCsvRecords(input: string): Rec[] {
  const src = input.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return recordsFromRows(rows);
}

/** First row that looks like a header (has a TAN column) names the columns of the rows below it. */
export function recordsFromRows(rows: unknown[][]): Rec[] {
  const h = rows.findIndex((r) => r.some((x) => /tan/i.test(String(x ?? ''))) && r.some((x) => /tds|tax|deduct/i.test(String(x ?? ''))));
  if (h < 0) return [];
  const head = rows[h]!.map((x) => String(x ?? '').trim());
  return rows.slice(h + 1).filter((r) => r.some((x) => String(x ?? '').trim() !== '')).map((r) => Object.fromEntries(head.map((k, j) => [k || `col${j}`, r[j] ?? ''])));
}

/** AIS JSON: finds every object that carries a TAN, wherever it sits in the document. */
export function parseAisJson(input: string): ParsedEntries {
  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch {
    return { entries: [], skipped: [{ row: 0, reason: 'The file is not valid JSON' }] };
  }
  const found: Rec[] = [];
  const walk = (n: unknown, depth: number) => {
    if (depth > 12 || n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    const o = n as Rec;
    if (Object.keys(o).some((k) => norm(k).includes('tan') && !norm(k).includes('stan') && typeof o[k] === 'string')) found.push(o);
    else Object.values(o).forEach((x) => walk(x, depth + 1));
  };
  walk(doc, 0);
  return entriesFromRecords(found);
}

/**
 * Form 26AS as the "^"-separated text file from TRACES. Part I lists each deductor, followed by its transactions:
 *   1^ACME EVENTS PVT LTD^MUMA00000A^125000.00^12500.00^12500.00
 *   ^^^194J^12-Jun-2026^F^15-Jul-2026^-^125000.00^12500.00^12500.00
 * A line with a TAN starts a deductor; a line with a section and a date is one of its transactions.
 */
export function parse26asText(input: string): ParsedEntries {
  const entries: TdsEntry[] = [];
  const skipped: SkippedRow[] = [];
  let tan = '';
  let name = '';
  input.split(/\r?\n/).forEach((line, i) => {
    if (!line.includes('^')) return;
    const cells = line.split('^').map((c) => c.trim());
    const t = cells.find((c) => TAN_PATTERN.test(c.toUpperCase()));
    if (t && !cells.some((c) => /^(194|393|192|195)/i.test(c))) {
      tan = t.toUpperCase();
      name = cells.find((c) => /[A-Za-z]{3,}/.test(c) && !TAN_PATTERN.test(c.toUpperCase())) ?? '';
      return;
    }
    const si = cells.findIndex((c) => /^(194[A-Z]{0,2}|393(\(\d+\))?|\d{3}[A-Z]?)$/i.test(c));
    if (si < 0) return;
    const di = cells.findIndex((c, j) => j > si && parseDateLoose(c) !== null);
    if (di < 0) return void skipped.push({ row: i + 1, reason: 'No readable transaction date' });
    const nums = cells.slice(di + 1).map(parseAmountPaise).filter((x): x is number => x !== null);
    if (!tan) return void skipped.push({ row: i + 1, reason: 'Transaction before any deductor' });
    if (nums.length < 2) return void skipped.push({ row: i + 1, reason: 'Missing amounts' });
    const [gross, tds, dep] = nums as [number, number, number | undefined];
    entries.push({ deductorTan: tan, deductorName: name, section: cells[si]!.toUpperCase(), date: parseDateLoose(cells[di])!, grossPaise: gross, tdsPaise: tds, depositedPaise: dep ?? tds });
  });
  return { entries, skipped };
}

export type SourceFormat = 'AIS_JSON' | 'CSV' | '26AS_TEXT' | 'EXCEL';

/** Which of the supported formats is this? Excel is a ZIP ("PK"), JSON starts with a brace, 26AS text uses "^". */
export function detectFormat(bytes: Uint8Array): SourceFormat | null {
  if (bytes.length < 2) return null;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'EXCEL';
  const head = new TextDecoder().decode(bytes.subarray(0, 4000)).replace(/^﻿/, '').trimStart();
  if (head.startsWith('{') || head.startsWith('[')) return 'AIS_JSON';
  if (head.split(/\r?\n/).slice(0, 40).some((l) => (l.match(/\^/g) ?? []).length >= 3)) return '26AS_TEXT';
  if (/,/.test(head)) return 'CSV';
  return null;
}

export const SOURCE_WORDS: Record<SourceFormat, string> = { AIS_JSON: 'AIS (JSON)', CSV: 'CSV', '26AS_TEXT': 'Form 26AS (text)', EXCEL: 'Excel' };

// ---------------------------------------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------------------------------------

export type ReconStatus = 'PENDING' | 'MATCHED' | 'MISSING_IN_26AS' | 'MISMATCH' | 'TIMING_LAG';

export interface TdsLedgerRow {
  id: string;
  fy: string;
  quarter: Quarter;
  tan: string | null;
  /** Ledger section code: "393_1" (professional / technical) or "194C". */
  section: string;
  expectedPaise: Paise;
  deductedPaise: Paise;
  /** Pre-GST base the TDS was worked on. */
  grossPaise: Paise;
  /** Invoice total; a deductor who ignores Circular 23/2017 reports this instead. */
  invoiceTotalPaise: Paise;
}

export interface RowOutcome {
  id: string;
  status: ReconStatus;
  in26asPaise: Paise | null;
  /** Plain-language why, null when matched. */
  note: string | null;
  entry: TdsEntry | null;
}

export interface Reconciliation {
  fy: string;
  rows: RowOutcome[];
  /** 26AS entries of this FY that no ledger row claimed. */
  unclaimed: TdsEntry[];
  counts: Record<ReconStatus, number>;
}

const TOL = 100; // ₹1 for rounding

const near = (a: Paise, b: Paise) => Math.abs(a - b) <= TOL;

/** 194J and s.393(1) are the same professional/technical charge; 194C is contract work. */
export function sectionClass(s: string): string {
  const u = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^(194J|393)/.test(u)) return 'PRO';
  if (u.startsWith('194C')) return 'CONTRACT';
  return u;
}

const target = (r: TdsLedgerRow) => (r.deductedPaise > 0 ? r.deductedPaise : r.expectedPaise);
const grossOk = (r: TdsLedgerRow, e: TdsEntry) => near(e.grossPaise, r.grossPaise) || near(e.grossPaise, r.invoiceTotalPaise);
const entryFy = (e: TdsEntry) => fyCode(e.date);

/**
 * Match ledger rows to 26AS entries by deductor TAN, quarter, gross amount and TDS deposited (US-08.04 AC-2, AC-3).
 * `fy` is the year the file covers. Rows of the year before are only tried for a cross-FY timing lag, so an
 * earlier invoice whose TDS was deducted after 1 April is explained rather than flagged missing.
 */
export function reconcile(rows: TdsLedgerRow[], entries: TdsEntry[], fy: string): Reconciliation {
  const used = new Set<number>();
  const out = new Map<string, RowOutcome>();
  const inScope = rows.filter((r) => r.fy === fy && r.tan && (r.deductedPaise > 0 || r.expectedPaise > 0));
  const earlier = rows.filter((r) => r.fy !== fy && r.tan && r.deductedPaise > 0);
  const free = (pred: (e: TdsEntry) => boolean) => entries.findIndex((e, i) => !used.has(i) && pred(e));
  const take = (r: TdsLedgerRow, i: number, status: ReconStatus, note: string | null) => {
    used.add(i);
    out.set(r.id, { id: r.id, status, in26asPaise: entries[i]!.depositedPaise, note, entry: entries[i]! });
  };

  // 1. Exact: TAN, FY, quarter, gross, TDS deposited and the section all agree.
  for (const r of inScope) {
    const i = free((e) => e.deductorTan === r.tan && entryFy(e) === fy && fyQuarter(e.date) === r.quarter && near(e.depositedPaise, target(r)) && grossOk(r, e) && (!e.section || sectionClass(e.section) === sectionClass(r.section)));
    if (i >= 0) take(r, i, 'MATCHED', null);
  }
  // 2. Same amounts but the deduction fell in another FY.
  for (const r of [...inScope, ...earlier]) {
    if (out.has(r.id) || r.deductedPaise <= 0) continue;
    const i = free((e) => e.deductorTan === r.tan && entryFy(e) !== r.fy && near(e.depositedPaise, target(r)) && grossOk(r, e));
    if (i >= 0) take(r, i, 'TIMING_LAG', `Invoiced in FY ${r.fy}; the deduction is in FY ${entryFy(entries[i]!)}. It will show against the later year.`);
  }
  // 3. The deductor is there but something differs.
  for (const r of inScope) {
    if (out.has(r.id)) continue;
    const cands = entries.map((e, i) => ({ e, i })).filter(({ e, i }) => !used.has(i) && e.deductorTan === r.tan && entryFy(e) === fy);
    if (!cands.length) continue;
    cands.sort((a, b) => Number(fyQuarter(b.e.date) === r.quarter) - Number(fyQuarter(a.e.date) === r.quarter) || Math.abs(a.e.depositedPaise - target(r)) - Math.abs(b.e.depositedPaise - target(r)));
    const { e, i } = cands[0]!;
    const why: string[] = [];
    if (!near(e.depositedPaise, target(r))) why.push(`TDS deposited is ${inr(e.depositedPaise)} in 26AS against ${inr(target(r))} in your ledger`);
    if (!grossOk(r, e)) why.push(`amount paid is ${inr(e.grossPaise)} in 26AS against ${inr(r.grossPaise)} billed`);
    if (e.section && sectionClass(e.section) !== sectionClass(r.section)) why.push(`section is ${e.section} in 26AS against ${r.section === '194C' ? '194C' : '393(1) [194J]'} in your ledger`);
    if (fyQuarter(e.date) !== r.quarter) why.push(`it falls in ${fyQuarter(e.date)}, your ledger has ${r.quarter}`);
    take(r, i, 'MISMATCH', why.join('; '));
  }
  // 4. Deducted but nowhere in 26AS.
  for (const r of inScope) {
    if (out.has(r.id)) continue;
    if (r.deductedPaise > 0) out.set(r.id, { id: r.id, status: 'MISSING_IN_26AS', in26asPaise: null, note: 'The client deducted this TDS but it is not in 26AS. The deductor may not have filed their TDS return.', entry: null });
    else out.set(r.id, { id: r.id, status: 'PENDING', in26asPaise: null, note: null, entry: null });
  }

  const result = [...out.values()];
  const counts: Record<ReconStatus, number> = { PENDING: 0, MATCHED: 0, MISSING_IN_26AS: 0, MISMATCH: 0, TIMING_LAG: 0 };
  for (const o of result) counts[o.status]++;
  return { fy, rows: result, unclaimed: entries.filter((e, i) => !used.has(i) && entryFy(e) === fy), counts };
}

function inr(p: Paise): string {
  return `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** The year a file covers: the one most of its entries fall in. */
export function dominantFy(entries: TdsEntry[]): string | null {
  const n = new Map<string, number>();
  for (const e of entries) n.set(entryFy(e), (n.get(entryFy(e)) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1))[0]?.[0] ?? null;
}

export interface DeductorEmailInput {
  deductorName: string;
  tan: string;
  fy: string;
  quarter: Quarter;
  invoiceNumber: string;
  invoiceDate: string;
  grossPaise: Paise;
  tdsPaise: Paise;
  artistName: string;
}

/** The editable draft to the deductor for "deducted but missing in 26AS". Nothing is sent without the artist's say-so. */
export function deductorEmail(i: DeductorEmailInput): { subject: string; body: string } {
  return {
    subject: `Request: TDS of ${inr(i.tdsPaise)} against invoice ${i.invoiceNumber} not showing in Form 26AS`,
    body: [
      `Dear ${i.deductorName || 'Accounts Team'},`,
      '',
      `You deducted TDS of ${inr(i.tdsPaise)} on our invoice ${i.invoiceNumber} dated ${i.invoiceDate} (amount ${inr(i.grossPaise)}, ${i.fy} ${i.quarter}). Your TAN is ${i.tan}.`,
      '',
      `This deduction does not appear in my Form 26AS for FY ${i.fy}. Please check that it was reported in your TDS return (Form 26Q) for ${i.quarter} and, if it was missed, file or correct the return.`,
      'Please also send me the Form 16A for the deduction.',
      '',
      'Thank you,',
      i.artistName,
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Ledger CSV (US-08.03)
// ---------------------------------------------------------------------------------------------------------

export interface LedgerCsvRow {
  fy: string;
  quarter: Quarter;
  tan: string;
  client: string;
  invoiceNumber: string;
  section: string;
  expectedPaise: Paise;
  deductedPaise: Paise;
  in26asPaise: Paise | null;
  status: ReconStatus;
}

/** A cell that begins with = + - @ would run as a formula in a spreadsheet; a leading quote keeps it text. */
function safe(v: string | number): string {
  const s = String(v);
  const t = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export const RECON_WORDS: Record<ReconStatus, string> = {
  PENDING: 'Not yet checked',
  MATCHED: 'Matches 26AS',
  MISSING_IN_26AS: 'Missing in 26AS',
  MISMATCH: 'Differs from 26AS',
  TIMING_LAG: 'In a different year',
};

export function tdsLedgerCsv(rows: LedgerCsvRow[]): string {
  const rs = (p: Paise) => (p / 100).toFixed(2);
  const head = ['FY', 'Quarter', 'Deductor TAN', 'Client', 'Invoice', 'Section', 'Expected TDS (INR)', 'Deducted TDS (INR)', 'In 26AS (INR)', 'Status'];
  const body = rows.map((r) => [r.fy, r.quarter, r.tan, r.client, r.invoiceNumber, r.section, rs(r.expectedPaise), rs(r.deductedPaise), r.in26asPaise === null ? '' : rs(r.in26asPaise), RECON_WORDS[r.status]]);
  return [head, ...body].map((r) => r.map(safe).join(',')).join('\n') + '\n';
}
