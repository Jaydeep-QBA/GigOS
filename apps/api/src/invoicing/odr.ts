import {
  demandNotice,
  formatDateIN,
  formatTimeIST,
  interestCsv,
  ledgerCsv,
  msmeInterest,
  odrEligibility,
  odrFiles,
  odrReadme,
  overdueState,
  proofCsv,
  STEP_WORDS,
  todayIST,
  type DemandNotice,
  type LedgerRow,
  type OdrEligibility,
  type ProofRow,
  type ReminderStep,
} from '@stageledger/domain';
import { zipSync } from 'fflate';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { sniffReceipt } from '../finance/repo.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import { renderNoticePdf } from './odr-pdf.js';

const RATE_BPS = 1725; // 3 × RBI Bank Rate; effective-dated parameter, pending CA sign-off (OQ-20)
const TOLERANCE = 100;

export interface OdrPreview {
  eligibility: OdrEligibility;
  figures: { asOf: string; principalPaise: number; interestPaise: number; totalPaise: number; daysOverdue: number; annualRateBps: number } | null;
  notice: DemandNotice | null;
  files: { path: string; what: string }[];
  exports: { at: string; sha256: string; sizeBytes: number; asOf: string }[];
}

interface Facts {
  ws: string;
  number: string;
  type: string;
  status: string;
  date: string;
  due: string;
  gross: number;
  settled: number;
  credited: number;
  msme: boolean;
  msmeReason: string | undefined;
  gigId: string | null;
  client: string;
  clientAddress: string | null;
  country: string;
  supplier: string | null;
  supplierAddress: string | null;
  udyamNumber: string | null;
  certKey: string | null;
  manager: boolean;
}

const num = (v: string | null | undefined) => Number(v ?? 0);

/** Builds the ODR pack. Managers only; the app prepares the documents and never files anything (US-08.08 AC-6). */
export class OdrService {
  constructor(
    private readonly db: Db,
    private readonly store: EvidenceStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Store the Udyam certificate (PDF) as hashed evidence (US-08.05 AC-3). */
  async attachCertificate(userId: string, wsId: string, bytes: Uint8Array): Promise<{ sha256: string }> {
    if (sniffReceipt(bytes) !== 'application/pdf') throw new WsError('INVALID', 'Upload the Udyam certificate as a PDF');
    const sha = sha256Hex(bytes);
    const key = `udyam/${wsId}/${sha}.pdf`;
    await this.store.putOnce(key, bytes);
    await this.db
      .asUser(userId, (tx) => tx.query(`SELECT app.attach_udyam_certificate($1, $2, $3, $4, $5)`, [wsId, key, sha, 'application/pdf', bytes.length]))
      .catch((e) => {
        const m = (e as Error).message ?? '';
        if (/UDYAM_FORBIDDEN/.test(m)) throw new WsError('FORBIDDEN');
        if (/UDYAM_NO_PROFILE/.test(m)) throw new WsError('INVALID', 'Save your Udyam number in the tax profile first');
        return mapDbError(e);
      });
    return { sha256: sha };
  }

  private async facts(tx: Db, invoiceId: string): Promise<Facts> {
    const r = await tx.query<{
      ws: string; number: string; type: string; status: string; date: string; due: string; gross: string; settled: string; credited: string; msme: boolean; reason: string | null; gig_id: string | null;
      client: string; caddr: string | null; country: string; supplier: string | null; saddr: string | null; udyam: string | null; cert_key: string | null; manager: boolean;
    }>(
      `SELECT i.workspace_id AS ws, i.invoice_number AS number, i.invoice_type AS type, i.status, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, to_char(i.due_date, 'YYYY-MM-DD') AS due,
              i.gross_total_paise::text AS gross, i.amount_settled_paise::text AS settled, i.msme_eligible AS msme, i.snapshot->'built'->'msme'->>'reason' AS reason, i.gig_id,
              COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0)::text AS credited,
              c.entity_name AS client, c.billing_address AS caddr, c.country_code AS country,
              t.legal_name AS supplier, t.address AS saddr, t.udyam_number AS udyam, e.raw_object_key AS cert_key, app.can_manage(i.workspace_id) AS manager
       FROM invoices i JOIN clients_promoters c ON c.client_id = i.client_id
       LEFT JOIN workspace_tax_profiles t ON t.workspace_id = i.workspace_id LEFT JOIN evidence_artifacts e ON e.artifact_id = t.udyam_cert_evidence_id
       WHERE i.invoice_id = $1`,
      [invoiceId],
    );
    const x = r.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    if (!x.manager) throw new WsError('FORBIDDEN');
    return { ws: x.ws, number: x.number, type: x.type, status: x.status, date: x.date, due: x.due, gross: num(x.gross), settled: num(x.settled), credited: num(x.credited), msme: x.msme, msmeReason: x.reason ?? undefined, gigId: x.gig_id, client: x.client, clientAddress: x.caddr, country: x.country, supplier: x.supplier, supplierAddress: x.saddr, udyamNumber: x.udyam, certKey: x.cert_key, manager: x.manager };
  }

  private assess(f: Facts, asOf: string) {
    const isNote = f.type === 'CREDIT_NOTE' || f.type === 'DEBIT_NOTE';
    const outstanding = isNote || f.status === 'CANCELLED' ? 0 : Math.max(0, f.gross - f.settled - f.credited);
    const live = outstanding > TOLERANCE ? outstanding : 0;
    const st = overdueState(f.date, f.due, asOf);
    const eligibility = isNote ? ({ ok: false, reason: 'A credit note cannot be taken to ODR' } as const) : odrEligibility({ msmeEligible: f.msme, msmeReason: f.msmeReason, buyerCountry: f.country, state: live ? st.state : null, daysSinceInvoice: st.daysSinceInvoice, outstanding: live, hasUdyamCertificate: !!f.certKey });
    const calc = live && st.state !== 'NOT_DUE' ? msmeInterest({ principal: live, dueDate: f.due, asOf, annualRateBps: RATE_BPS }) : null;
    return { eligibility, principal: live, daysOverdue: st.daysOverdue, interest: calc?.interest ?? 0, schedule: calc?.schedule ?? [] };
  }

  private notice(f: Facts, a: ReturnType<OdrService['assess']>, asOf: string, cover?: string): DemandNotice {
    return demandNotice(
      { supplierName: f.supplier ?? 'The supplier', supplierAddress: f.supplierAddress ?? '', udyamNumber: f.udyamNumber ?? '', clientName: f.client, clientAddress: f.clientAddress, invoiceNumber: f.number, invoiceDate: f.date, dueDate: f.due, asOf, principal: a.principal, interest: a.interest, daysOverdue: a.daysOverdue, annualRateBps: RATE_BPS },
      cover,
    );
  }

  /** What the pack would contain and say, so the artist can read and edit the notice before exporting (AC-2). */
  preview(userId: string, invoiceId: string, cover?: string): Promise<OdrPreview> {
    const asOf = todayIST(this.now());
    return this.db.asUser(userId, async (tx) => {
      const f = await this.facts(tx, invoiceId);
      const a = this.assess(f, asOf);
      const ex = await tx.query<{ at: string; sha: string; size: string; as_of: string }>(
        `SELECT created_at::text AS at, zip_sha256 AS sha, zip_size_bytes::text AS size, to_char(as_of, 'YYYY-MM-DD') AS as_of FROM odr_exports WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 10`,
        [invoiceId],
      );
      const showFigures = a.principal > 0 && a.daysOverdue > 0;
      return {
        eligibility: a.eligibility,
        figures: showFigures ? { asOf, principalPaise: a.principal, interestPaise: a.interest, totalPaise: a.principal + a.interest, daysOverdue: a.daysOverdue, annualRateBps: RATE_BPS } : null,
        notice: showFigures ? this.notice(f, a, asOf, cover) : null,
        files: odrFiles(f.number),
        exports: ex.rows.map((e) => ({ at: new Date(e.at).toISOString(), sha256: e.sha, sizeBytes: num(e.size), asOf: e.as_of })),
      };
    });
  }

  /** Build the ZIP, store it, and log the export with its SHA-256 (AC-1, AC-4, AC-5). */
  async export(userId: string, invoiceId: string, cover?: string): Promise<{ bytes: Uint8Array; sha256: string; name: string }> {
    const asOf = todayIST(this.now());
    const gathered = await this.db.asUser(userId, async (tx) => {
      const f = await this.facts(tx, invoiceId);
      const a = this.assess(f, asOf);
      if (!a.eligibility.ok) throw new WsError('INVALID', a.eligibility.reason);
      const pay = await tx.query<{ on: string; credit: string; tds: string; utr: string | null }>(`SELECT to_char(received_on, 'YYYY-MM-DD') AS on, credit_paise::text AS credit, tds_paise::text AS tds, utr FROM payments WHERE invoice_id = $1 ORDER BY received_on, created_at`, [invoiceId]);
      const cn = await tx.query<{ on: string; number: string; gross: string }>(`SELECT to_char(invoice_date, 'YYYY-MM-DD') AS on, invoice_number AS number, gross_total_paise::text AS gross FROM invoices WHERE original_invoice_id = $1 AND invoice_type = 'CREDIT_NOTE' AND status <> 'CANCELLED' ORDER BY invoice_date`, [invoiceId]);
      const sent = await tx.query<{ at: string; channel: string; step: ReminderStep }>(`SELECT sent_at::text AS at, channel, step FROM payment_reminders WHERE invoice_id = $1 AND status = 'SENT' ORDER BY sent_at`, [invoiceId]);
      const notes = await tx.query<{ at: string; channel: string }>(`SELECT created_at::text AS at, channel FROM invoice_notices WHERE invoice_id = $1 AND status = 'SENT' ORDER BY created_at`, [invoiceId]);
      const receipts = await tx.query<{ status: string; at: string }>(`SELECT status, COALESCE(read_at, delivered_at, updated_at)::text AS at FROM wa_messages WHERE invoice_id = $1 AND status IN ('DELIVERED', 'READ') ORDER BY COALESCE(read_at, delivered_at)`, [invoiceId]);
      return { f, a, pay: pay.rows, cn: cn.rows, sent: sent.rows, notes: notes.rows, receipts: receipts.rows };
    });
    const { f, a } = gathered;
    const invoicePdf = await this.store.get(`invoices/${f.ws}/${invoiceId}.pdf`);
    const cert = await this.store.get(f.certKey!);
    const notice = this.notice(f, a, asOf, cover);
    const noticePdf = await renderNoticePdf(notice, { name: f.supplier ?? '', address: f.supplierAddress ?? '', udyam: f.udyamNumber ?? '' }, asOf, f.number);

    const ledger: LedgerRow[] = [{ date: f.date, kind: 'INVOICE', reference: f.number, amount: f.gross }];
    for (const c of gathered.cn) ledger.push({ date: c.on, kind: 'CREDIT_NOTE', reference: c.number, amount: num(c.gross) });
    for (const p of gathered.pay) {
      ledger.push({ date: p.on, kind: 'PAYMENT', reference: p.utr ?? 'Payment', amount: num(p.credit) });
      if (num(p.tds) > 0) ledger.push({ date: p.on, kind: 'TDS_DEDUCTED', reference: p.utr ?? 'TDS', amount: num(p.tds) });
    }
    ledger.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    const ist = (iso: string) => `${formatDateIN(new Date(iso))} ${formatTimeIST(new Date(iso))}`;
    const proof: ProofRow[] = [
      { at: formatDateIN(f.date), channel: 'Invoice issued', what: `Invoice ${f.number} issued to ${f.client}` },
      ...gathered.sent.map((s) => ({ at: ist(s.at), channel: s.channel === 'EMAIL' ? 'Email' : 'WhatsApp', what: `Payment reminder: ${STEP_WORDS[s.step]}` })),
      ...gathered.receipts.map((r) => ({ at: ist(r.at), channel: 'WhatsApp', what: `Delivery receipt from WhatsApp: ${r.status === 'READ' ? 'read by the recipient' : 'delivered to the recipient\'s phone'}` })),
      ...gathered.notes.map((n) => ({ at: ist(n.at), channel: n.channel === 'EMAIL' ? 'Email' : 'WhatsApp', what: 'Gentle s.43B(h) payment notice with the invoice' })),
    ];

    const names = odrFiles(f.number).map((x) => x.path);
    const enc = (s: string) => new TextEncoder().encode(s);
    const content: Record<string, Uint8Array> = {
      [names[0]!]: enc(odrReadme(f.number, asOf)),
      [names[1]!]: cert,
      [names[2]!]: invoicePdf,
      [names[3]!]: enc(proofCsv(proof)),
      [names[4]!]: enc(interestCsv(a.schedule, a.principal)),
      [names[5]!]: noticePdf,
      [names[6]!]: enc(ledgerCsv(ledger)),
    };
    content[names[7]!] = enc(Object.entries(content).map(([p, b]) => `${sha256Hex(b)}  ${p}`).join('\n') + '\n');
    // A fixed timestamp on every entry makes the same inputs give the same ZIP, so its hash is reproducible.
    const mtime = new Date(`${asOf}T00:00:00Z`);
    const zip = zipSync(Object.fromEntries(Object.entries(content).map(([p, b]) => [p, [b, { mtime }] as [Uint8Array, { mtime: Date }]])), { level: 6 });
    const sha = sha256Hex(zip);
    const key = `odr/${f.ws}/${invoiceId}/${sha}.zip`;
    await this.store.putOnce(key, zip);
    await this.db
      .asUser(userId, (tx) => tx.query(`SELECT app.record_odr_export($1, $2, $3, $4, $5, $6, $7)`, [invoiceId, asOf, a.principal, a.interest, key, sha, zip.length]))
      .catch((e) => {
        if (/ODR_FORBIDDEN/.test((e as Error).message ?? '')) throw new WsError('FORBIDDEN');
        return mapDbError(e);
      });
    return { bytes: zip, sha256: sha, name: `ODR_Pack_${f.number.replace(/[^A-Za-z0-9._-]/g, '_')}.zip` };
  }
}
