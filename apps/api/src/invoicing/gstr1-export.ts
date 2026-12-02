import { createHash } from 'node:crypto';
import { buildGstr1, buildGstr1Json, gstr1Period, type Gstr1Doc, type Gstr1Period } from '@stageledger/domain';
import { zipSync } from 'fflate';
import type { Db } from '../auth/users.js';
import { WsError } from '../workspaces/repo.js';
import type { TaxProfileRepo } from './profile.js';
import type { InvoiceService } from './service.js';

export interface Gstr1Summary {
  period: Gstr1Period | null;
  /** True when a file can be made for this period. */
  ready: boolean;
  /** Why not, in words. */
  reason: string | null;
  supplier: { legalName: string; gstin: string } | null;
  counts: { invoices: number; creditNotes: number; debitNotes: number; cancelled: number; b2b: number; b2cl: number; b2cs: number; nilRated: number };
  /** Taxable value and tax, credit notes taken off, in paise. */
  totals: { taxable: number; igst: number; cgst: number; sgst: number };
}

type Range = { from: string; to: string; gt?: number | undefined };

const EMPTY = { invoices: 0, creditNotes: 0, debitNotes: 0, cancelled: 0, b2b: 0, b2cl: 0, b2cs: 0, nilRated: 0 };
const B2CL_MAX = 25_000_000;

function counts(docs: Gstr1Doc[]): Gstr1Summary['counts'] {
  const c = { ...EMPTY };
  for (const d of docs) {
    if (d.status === 'CANCELLED') { c.cancelled++; continue; }
    if (d.kind === 'CREDIT_NOTE') { c.creditNotes++; continue; }
    if (d.kind === 'DEBIT_NOTE') { c.debitNotes++; continue; }
    c.invoices++;
    const taxed = d.lines.some((l) => l.rateBps !== 0);
    if (d.lines.some((l) => l.rateBps === 0)) c.nilRated++;
    if (!taxed) continue;
    if (d.recipientGstin) c.b2b++;
    else if (d.placeOfSupplyState !== d.supplierState && d.grossTotal > B2CL_MAX) c.b2cl++;
    else c.b2cs++;
  }
  return c;
}

/** GSTR-1 for the CA: CSV working papers plus the JSON file the GST portal accepts. We do not file the return. */
export class Gstr1Export {
  constructor(private readonly db: Db, private readonly invoices: InvoiceService, private readonly profiles: TaxProfileRepo) {}

  /** Owners, admins and the accountant may see the return papers; crew may not. */
  private async allow(userId: string, wsId: string): Promise<void> {
    const x = await this.db.asUser(userId, async (tx) => (await tx.query<{ r: string | null; ok: boolean }>(`SELECT app.role_in($1) AS r, (app.can_manage($1) OR app.is_ca($1)) AS ok`, [wsId])).rows[0]);
    if (!x?.r) throw new WsError('NOT_FOUND');
    if (!x.ok) throw new WsError('FORBIDDEN');
  }

  private async prepare(userId: string, wsId: string, r: Range) {
    await this.allow(userId, wsId);
    const period = gstr1Period(r.from, r.to);
    const profile = await this.profiles.get(userId, wsId);
    let reason: string | null = null;
    if (!period) reason = 'Choose one whole month or one whole quarter (January–March, April–June, July–September, October–December)';
    else if (!profile) reason = 'Add your tax profile first';
    else if (profile.gstStatus === 'UNREGISTERED') reason = 'GSTR-1 is only for GST-registered suppliers';
    else if (profile.gstStatus === 'COMPOSITION') reason = 'Composition taxpayers file CMP-08 and GSTR-4, not GSTR-1';
    else if (!profile.gstin) reason = 'Add your GSTIN in the tax profile';
    const docs = period ? await this.invoices.gstr1Docs(userId, wsId, { from: r.from, to: r.to }) : [];
    return { period, profile, reason, docs };
  }

  async summary(userId: string, wsId: string, r: Range): Promise<Gstr1Summary> {
    const { period, profile, reason, docs } = await this.prepare(userId, wsId, r);
    const t = buildGstr1(docs).totals;
    return {
      period, ready: !reason, reason,
      supplier: profile?.gstin ? { legalName: profile.legalName, gstin: profile.gstin } : null,
      counts: counts(docs), totals: { taxable: t.taxable, igst: t.igst, cgst: t.cgst, sgst: t.sgst },
    };
  }

  async export(userId: string, wsId: string, r: Range, format: 'zip' | 'json'): Promise<{ bytes: Uint8Array; name: string; sha256: string }> {
    const { period, profile, reason, docs } = await this.prepare(userId, wsId, r);
    if (reason || !period || !profile?.gstin) throw new WsError('INVALID', reason ?? 'Cannot make this file');
    const json = JSON.stringify(buildGstr1Json(docs, { gstin: profile.gstin, period, ...(r.gt ? { aggregateTurnover: r.gt } : {}) }), null, 2) + '\n';
    const stem = `GSTR1_${profile.gstin}_${period.fp}`;
    let bytes: Uint8Array;
    if (format === 'json') bytes = new TextEncoder().encode(json);
    else {
      const csv = buildGstr1(docs);
      const c = counts(docs);
      const note = [
        `GSTR-1 working papers — ${profile.legalName} (${profile.gstin})`,
        `Period: ${r.from} to ${r.to} (${period.kind === 'MONTH' ? 'monthly' : 'quarterly'}, return period ${period.fp})`,
        `Invoices: ${c.invoices}; credit notes: ${c.creditNotes}; debit notes: ${c.debitNotes}; cancelled: ${c.cancelled}.`,
        '',
        `${stem}.json is the file for the GST portal (Returns > GSTR-1 > Prepare Offline > Upload). The CSV files hold the same figures table by table.`,
        'StageLedger does not file returns. These papers are for your CA to check and file; the aggregate turnover fields (gt, cur_gt) in the JSON are not worked out here and must be confirmed.',
        'Table layouts are pending CA sign-off.',
        '',
      ].join('\n');
      const mtime = new Date(`${r.to}T00:00:00Z`);
      const files: Record<string, string> = { [`${stem}.json`]: json, ...csv.files, 'README.txt': note };
      bytes = zipSync(Object.fromEntries(Object.entries(files).map(([p, s]) => [p, [new TextEncoder().encode(s), { mtime, level: 6 }] as [Uint8Array, { mtime: Date; level: 6 }]])));
    }
    return { bytes, name: `${stem}.${format}`, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
}
