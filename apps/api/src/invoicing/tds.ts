import { createHash } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import {
  deductorEmail, detectFormat, dominantFy, entriesFromRecords, formatDateIN, parse26asText, parseAisJson, parseCsvRecords, reconcile, recordsFromRows,
  tdsLedgerCsv, type LedgerCsvRow, type TdsLedgerRow, type ParsedEntries, type Quarter, type ReconStatus, type SkippedRow, type SourceFormat, type TdsEntry,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export const MAX_TDS_FILE_BYTES = 5 * 1024 * 1024;

export interface LedgerLine {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  client: string;
  section: string;
  expectedPaise: number;
  deductedPaise: number;
  in26asPaise: number | null;
  status: ReconStatus;
  note: string | null;
}
interface Totals { expectedPaise: number; deductedPaise: number; in26asPaise: number }
export interface LedgerView {
  fys: {
    fy: string;
    totals: Totals;
    quarters: { quarter: Quarter; totals: Totals; deductors: { tan: string; name: string; totals: Totals; lines: LedgerLine[] }[] }[];
  }[];
  totals: Totals;
  lastImport: { at: string; fy: string; format: SourceFormat; entries: number } | null;
}

export interface ReconItem {
  ledgerId: string;
  invoiceId: string;
  invoiceNumber: string;
  client: string;
  tan: string;
  fy: string;
  quarter: Quarter;
  expectedPaise: number;
  deductedPaise: number;
  in26asPaise: number | null;
  note: string | null;
  /** Bucket 1 only: the editable draft to the deductor. Nothing is sent from here. */
  draft?: { to: string | null; subject: string; body: string };
}

export interface ImportResult {
  importId: string;
  format: SourceFormat;
  fy: string;
  entriesRead: number;
  skipped: SkippedRow[];
  counts: Record<ReconStatus, number>;
  missingIn26as: ReconItem[];
  mismatched: ReconItem[];
  timingLag: ReconItem[];
  matched: number;
  unclaimed: TdsEntry[];
}

const zero = (): Totals => ({ expectedPaise: 0, deductedPaise: 0, in26asPaise: 0 });
const add = (t: Totals, l: { expectedPaise: number; deductedPaise: number; in26asPaise: number | null }) => {
  t.expectedPaise += l.expectedPaise; t.deductedPaise += l.deductedPaise; t.in26asPaise += l.in26asPaise ?? 0;
};

interface DbLine {
  tds_id: string; fy_code: string; quarter: Quarter; deductor_tan: string | null; section_code: string; expected: string; deducted: string; in26as: string | null;
  status: ReconStatus; note: string | null; invoice_id: string; invoice_number: string; invoice_date: string; fee: string; gross: string; client: string; email: string | null;
}
const LINES = `SELECT t.tds_id, t.fy_code, t.quarter, t.deductor_tan, t.section_code, t.tds_expected_paise::text AS expected, t.tds_deducted_paise::text AS deducted,
    t.tds_in_26as_paise::text AS in26as, t.reconciliation_status AS status, t.reconciliation_note AS note, i.invoice_id, i.invoice_number, to_char(i.invoice_date,'YYYY-MM-DD') AS invoice_date,
    i.fee_base_paise::text AS fee, i.gross_total_paise::text AS gross, c.entity_name AS client, c.email
  FROM tds_ledger t JOIN invoices i ON i.invoice_id = t.invoice_id JOIN clients_promoters c ON c.client_id = i.client_id`;

/** Minimal .xlsx reader: first worksheet only, cell values as text or numbers. Enough for a downloaded 26AS/AIS sheet. */
export function readXlsxRows(bytes: Uint8Array): unknown[][] {
  const files = unzipSync(bytes, { filter: (f) => f.originalSize <= 20 * 1024 * 1024 && /^xl\/(sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(f.name) });
  const sheet = Object.keys(files).filter((n) => n.startsWith('xl/worksheets/')).sort()[0];
  if (!sheet) return [];
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const textOf = (xml: string) => decode([...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));
  const shared = files['xl/sharedStrings.xml'] ? [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!)) : [];
  const col = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const rows: unknown[][] = [];
  for (const rm of strFromU8(files[sheet]!).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: unknown[] = [];
    for (const cm of rm[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+\d+)"/.exec(cm[1]!)?.[1];
      const type = /\bt="(\w+)"/.exec(cm[1]!)?.[1];
      const inner = cm[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let val: unknown = '';
      if (type === 's') val = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') val = textOf(inner);
      else if (v !== undefined) val = type === 'str' || type === 'b' || type === 'e' ? decode(v) : Number(v);
      if (ref) cells[col(ref)] = val;
    }
    rows.push(Array.from(cells, (x) => x ?? ''));
  }
  return rows;
}

export function parseTdsFile(bytes: Uint8Array): { format: SourceFormat; parsed: ParsedEntries } | null {
  const format = detectFormat(bytes);
  if (!format) return null;
  const decode = () => new TextDecoder('utf-8').decode(bytes);
  if (format === 'AIS_JSON') return { format, parsed: parseAisJson(decode()) };
  if (format === '26AS_TEXT') return { format, parsed: parse26asText(decode()) };
  if (format === 'CSV') return { format, parsed: entriesFromRecords(parseCsvRecords(decode())) };
  try {
    return { format, parsed: entriesFromRecords(recordsFromRows(readXlsxRows(bytes))) };
  } catch {
    return { format, parsed: { entries: [], skipped: [{ row: 0, reason: 'The Excel file could not be opened' }] } };
  }
}

/** The TDS ledger by FY, quarter and deductor (US-08.03) and the 26AS / AIS import (US-08.04). Online only. */
export class TdsService {
  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  private async requireReader(tx: { query: Db['query'] }, wsId: string): Promise<void> {
    const r = await tx.query<{ ok: boolean }>(`SELECT (app.can_manage($1) OR app.is_ca($1)) AS ok`, [wsId]);
    if (!r.rows[0]?.ok) throw new WsError('FORBIDDEN', 'Only the owner, managers and the CA can see the TDS ledger');
  }

  private async lines(tx: { query: Db['query'] }, wsId: string, fy?: string): Promise<DbLine[]> {
    await this.requireReader(tx, wsId);
    const r = await tx.query<DbLine>(`${LINES} WHERE t.workspace_id = $1 AND ($2::text IS NULL OR t.fy_code = $2) ORDER BY t.fy_code DESC, t.quarter, t.deductor_tan, i.invoice_date, i.invoice_number`, [wsId, fy ?? null]);
    return r.rows;
  }

  ledger(userId: string, wsId: string, fy?: string): Promise<LedgerView> {
    return this.db.asUser(userId, async (tx) => {
      const rows = await this.lines(tx, wsId, fy);
      const last = await tx.query<{ at: string; fy: string; format: SourceFormat; entries: number }>(
        `SELECT created_at::text AS at, fy_code AS fy, source_format AS format, entries_read AS entries FROM tds_imports WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [wsId],
      );
      const view: LedgerView = { fys: [], totals: zero(), lastImport: last.rows[0] ?? null };
      for (const r of rows) {
        const line: LedgerLine = {
          id: r.tds_id, invoiceId: r.invoice_id, invoiceNumber: r.invoice_number, invoiceDate: r.invoice_date, client: r.client, section: r.section_code,
          expectedPaise: Number(r.expected), deductedPaise: Number(r.deducted), in26asPaise: r.in26as === null ? null : Number(r.in26as), status: r.status, note: r.note,
        };
        const tan = r.deductor_tan ?? '—';
        let f = view.fys.find((x) => x.fy === r.fy_code);
        if (!f) view.fys.push((f = { fy: r.fy_code, totals: zero(), quarters: [] }));
        let q = f.quarters.find((x) => x.quarter === r.quarter);
        if (!q) f.quarters.push((q = { quarter: r.quarter, totals: zero(), deductors: [] }));
        let d = q.deductors.find((x) => x.tan === tan);
        if (!d) q.deductors.push((d = { tan, name: r.client, totals: zero(), lines: [] }));
        d.lines.push(line);
        for (const t of [d.totals, q.totals, f.totals, view.totals]) add(t, line);
      }
      return view;
    }).catch(mapDbError);
  }

  async csv(userId: string, wsId: string, fy?: string): Promise<{ name: string; text: string }> {
    const rows = await this.db.asUser(userId, (tx) => this.lines(tx, wsId, fy)).catch(mapDbError);
    const out: LedgerCsvRow[] = rows.map((r) => ({
      fy: r.fy_code, quarter: r.quarter, tan: r.deductor_tan ?? '', client: r.client, invoiceNumber: r.invoice_number, section: r.section_code,
      expectedPaise: Number(r.expected), deductedPaise: Number(r.deducted), in26asPaise: r.in26as === null ? null : Number(r.in26as), status: r.status,
    }));
    return { name: `TDS-ledger-${fy ?? 'all-years'}.csv`, text: tdsLedgerCsv(out) };
  }

  imports(userId: string, wsId: string): Promise<{ id: string; at: string; fy: string; format: SourceFormat; entries: number; counts: Record<ReconStatus, number> }[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireReader(tx, wsId);
      const r = await tx.query<{ id: string; at: string; fy: string; format: SourceFormat; entries: number; counts: Record<ReconStatus, number> }>(
        `SELECT import_id AS id, created_at::text AS at, fy_code AS fy, source_format AS format, entries_read AS entries, counts FROM tds_imports WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [wsId],
      );
      return r.rows;
    }).catch(mapDbError);
  }

  /** Parse the file in place, reconcile against the ledger and write each row's status back (managers only). */
  importFile(userId: string, wsId: string, bytes: Uint8Array, fyParam?: string): Promise<ImportResult> {
    if (bytes.length === 0) throw new WsError('INVALID', 'The file is empty');
    if (bytes.length > MAX_TDS_FILE_BYTES) throw new WsError('INVALID', 'The file is larger than 5 MB');
    const parsed = parseTdsFile(bytes);
    if (!parsed) throw new WsError('INVALID', 'This does not look like a 26AS or AIS file. Use the JSON, CSV, text or Excel file from the Income Tax portal or TRACES.');
    const { format, parsed: p } = parsed;
    if (!p.entries.length) {
      const why = [...new Set(p.skipped.map((s) => s.reason))].slice(0, 3).join('; ');
      throw new WsError('INVALID', `No TDS entries could be read from this file${why ? ` (${why})` : ''}.`);
    }
    const fy = fyParam ?? dominantFy(p.entries)!;
    const sha = createHash('sha256').update(bytes).digest('hex');
    return this.db.asUser(userId, async (tx) => {
      const ok = await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [wsId]);
      if (!ok.rows[0]?.ok) throw new WsError('FORBIDDEN', 'Only the owner and managers can import 26AS');
      const all = await tx.query<DbLine>(`${LINES} WHERE t.workspace_id = $1 AND (t.fy_code = $2 OR t.reconciliation_status <> 'MATCHED') ORDER BY i.invoice_date, i.invoice_number`, [wsId, fy]);
      const ledger: TdsLedgerRow[] = all.rows.map((r) => ({
        id: r.tds_id, fy: r.fy_code, quarter: r.quarter, tan: r.deductor_tan, section: r.section_code, expectedPaise: Number(r.expected), deductedPaise: Number(r.deducted),
        grossPaise: Number(r.fee), invoiceTotalPaise: Number(r.gross),
      }));
      const rec = reconcile(ledger, p.entries, fy);
      const prof = await tx.query<{ name: string }>(`SELECT legal_name AS name FROM workspace_tax_profiles WHERE workspace_id = $1`, [wsId]);
      const artist = prof.rows[0]?.name ?? 'Artist';
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO tds_imports (workspace_id, imported_by, source_format, file_sha256, fy_code, entries_read, counts, result) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) RETURNING import_id AS id`,
        [wsId, userId, format, sha, fy, p.entries.length, JSON.stringify(rec.counts), JSON.stringify({ unclaimed: rec.unclaimed, skipped: p.skipped })],
      );
      const importId = ins.rows[0]!.id;
      const at = this.now().toISOString();
      for (const o of rec.rows) {
        await tx.query(
          `UPDATE tds_ledger SET reconciliation_status = $2, tds_in_26as_paise = $3, reconciliation_note = $4, reconciled_at = $5, reconciliation_import_id = $6 WHERE tds_id = $1`,
          [o.id, o.status, o.in26asPaise, o.note, at, importId],
        );
      }
      const byId = new Map(all.rows.map((r) => [r.tds_id, r]));
      const item = (o: { id: string; in26asPaise: number | null; note: string | null }): ReconItem => {
        const r = byId.get(o.id)!;
        return {
          ledgerId: r.tds_id, invoiceId: r.invoice_id, invoiceNumber: r.invoice_number, client: r.client, tan: r.deductor_tan ?? '', fy: r.fy_code, quarter: r.quarter,
          expectedPaise: Number(r.expected), deductedPaise: Number(r.deducted), in26asPaise: o.in26asPaise, note: o.note,
        };
      };
      const bucket = (s: ReconStatus) => rec.rows.filter((o) => o.status === s).map(item);
      const missing = bucket('MISSING_IN_26AS').map((it) => {
        const r = byId.get(it.ledgerId)!;
        const d = deductorEmail({ deductorName: r.client, tan: it.tan, fy: it.fy, quarter: it.quarter, invoiceNumber: r.invoice_number, invoiceDate: formatDateIN(r.invoice_date), grossPaise: Number(r.fee), tdsPaise: Number(r.deducted), artistName: artist });
        return { ...it, draft: { to: r.email, ...d } };
      });
      return {
        importId, format, fy, entriesRead: p.entries.length, skipped: p.skipped, counts: rec.counts,
        missingIn26as: missing, mismatched: bucket('MISMATCH'), timingLag: bucket('TIMING_LAG'), matched: rec.counts.MATCHED, unclaimed: rec.unclaimed,
      } satisfies ImportResult;
    }).catch(mapDbError);
  }
}
