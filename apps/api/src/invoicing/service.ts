import { randomUUID } from 'node:crypto';
import {
  amountInWords,
  buildCreditNote,
  buildGstr1,
  buildInvoice,
  checkCredit,
  fyCode,
  fyQuarter,
  InvoiceError,
  msmeInterest,
  overdueState,
  thresholdStatus,
  todayIST,
  type BuiltInvoice,
  type GigCategory,
  type Gstr1Doc,
  type Gstr1Result,
  type Paise,
  type TaxedLine,
  type TdsNature,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import { renderInvoicePdf, type InvoiceDoc } from './pdf.js';
import type { SupplierSecrets, TaxProfileRepo } from './profile.js';

const TOLERANCE = 100; // ₹1 of bank rounding
const CATEGORY_WORDS: Record<string, string> = { FLIGHT: 'Flight', TRAIN: 'Train', HOTEL: 'Hotel', CAB_TOLL: 'Cab / toll', EXCESS_BAGGAGE: 'Excess baggage', MEALS: 'Meals', BACKLINE: 'Backline rental', OTHER: 'Other expense' };
const num = (v: string | number | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

export interface InvoiceRequest {
  kind: 'FULL' | 'ADVANCE' | 'BALANCE';
  /** ADVANCE only: percentage of the fee, e.g. 50. */
  advancePercent?: number;
  /** Which approved, reimbursable expenses to bill. Default: all of them. */
  expenseIds?: string[];
  invoiceDate?: string;
  agreedCreditDays?: number | null;
  tdsNature?: TdsNature | 'NONE';
}

export interface ExpenseLineOut {
  id: string;
  description: string;
  amountPaise: number;
  claimed: 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33';
  treatment: 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33';
  /** Why a pure-agent claim was refused, in words. */
  problems: string[];
  hasAuthorization: boolean;
}

export interface PreviewOut {
  invoice: BuiltInvoice;
  supplier: { name: string; gstStatus: string; stateCode: string };
  client: { id: string; name: string; gstin: string | null };
  gig: { id: string; title: string; eventDate: string };
  fyCode: string;
  invoiceDate: string;
  expenses: ExpenseLineOut[];
  /** Eligible expenses that were left out, so the user can see what is still unbilled (US-05.08). */
  unbilledNotIncluded: number;
  warnings: string[];
}

export interface InvoiceOut {
  id: string;
  number: string;
  kind: string;
  status: string;
  title: string;
  date: string;
  dueDate: string;
  gigId: string | null;
  gigTitle: string | null;
  client: { id: string; name: string };
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  pureAgentPaise: number;
  grossPaise: number;
  expectedTdsPaise: number;
  netReceivablePaise: number;
  settledPaise: number;
  outstandingPaise: number;
  msmeEligible: boolean;
  overdue: { state: 'NOT_DUE' | 'OVERDUE' | 'MSME_BREACH'; daysOverdue: number; interestPaise: number } | null;
  originalInvoiceId: string | null;
  reason: string | null;
}

export interface PaymentInput {
  creditPaise: number;
  tdsPaise?: number;
  receivedOn: string;
  utr?: string;
  method?: 'UPI' | 'NEFT' | 'RTGS' | 'CASH' | 'CHEQUE' | 'OTHER';
}

export interface PaymentOut {
  status: 'PARTIALLY_PAID' | 'PAID';
  settledPaise: number;
  outstandingPaise: number;
  tdsPaise: number;
  /** How the client's TDS compares with what was expected (US-08.02). */
  tdsCheck: { status: string; message: string; differencePaise: number } | null;
}

interface InvRow {
  invoice_id: string; invoice_number: string; invoice_type: string; status: string; document_title: string; invoice_date: string; due_date: string; gig_id: string | null;
  client_id: string; client_name: string | null; taxable: string; cgst: string; sgst: string; igst: string; pure: string; gross: string; tds: string; net: string; settled: string;
  credited: string; msme: boolean; original: string | null; reason: string | null; gig_title: string | null;
}
const INV_COLS = `i.invoice_id, i.invoice_number, i.invoice_type, i.status, i.document_title, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.gig_id,
  i.client_id, c.entity_name AS client_name, i.taxable_paise::text AS taxable, i.cgst_paise::text AS cgst, i.sgst_paise::text AS sgst, i.igst_paise::text AS igst, i.pure_agent_paise::text AS pure,
  i.gross_total_paise::text AS gross, i.expected_tds_paise::text AS tds, i.net_receivable_paise::text AS net, i.amount_settled_paise::text AS settled, i.msme_eligible AS msme,
  i.original_invoice_id AS original, i.reason, i.snapshot->'gig'->>'title' AS gig_title,
  COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0)::text AS credited`;
const INV_FROM = `FROM invoices i LEFT JOIN clients_promoters c ON c.client_id = i.client_id`;

const mapCategory = (c: string): GigCategory => (c === 'STUDIO_SESSION' ? 'STUDIO_SESSION' : c === 'TEACHING' ? 'TEACHING' : 'LIVE');

/** GST invoicing: preview, issue, pay, credit, register. Everything runs under the caller's row-level security. */
export class InvoiceService {
  constructor(
    private readonly db: Db,
    private readonly store: EvidenceStore,
    private readonly profiles: TaxProfileRepo,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---------------------------------------------------------------------------------------------------------
  // Preview and issue
  // ---------------------------------------------------------------------------------------------------------

  private async prepare(tx: Db, userId: string, gigId: string, req: InvoiceRequest, invoiceNumber?: string) {
    const g = await tx.query<{ workspace_id: string; title: string; category: string; event_date: string; venue_state: string | null; client_id: string | null; fee: string | null; folk: boolean | null; not_ba: boolean | null; ok: boolean }>(
      `SELECT g.workspace_id, g.title, g.category, to_char(g.event_date, 'YYYY-MM-DD') AS event_date, g.venue_state_code AS venue_state, g.client_id, f.gross_fee_paise::text AS fee,
              f.is_folk_classical_exempt AS folk, f.not_brand_ambassador AS not_ba, app.can_manage(g.workspace_id) AS ok
       FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id WHERE g.gig_id = $1`,
      [gigId],
    );
    const gig = g.rows[0];
    if (!gig) throw new WsError('NOT_FOUND');
    if (!gig.ok) throw new WsError('FORBIDDEN');
    if (!gig.client_id) throw new WsError('INVALID', 'Choose who this gig is billed to');
    const supplier = await this.profiles.secrets(tx, gig.workspace_id);
    if (!supplier) throw new WsError('INVALID', 'Complete your tax profile before invoicing');
    const c = await tx.query<{ client_id: string; entity_name: string; billing_address: string | null; gstin: string | null; tan: string | null; country_code: string }>(
      `SELECT client_id, entity_name, billing_address, gstin, tan, country_code FROM clients_promoters WHERE client_id = $1`,
      [gig.client_id],
    );
    const client = c.rows[0];
    if (!client) throw new WsError('NOT_FOUND');

    const today = todayIST(this.now());
    const invoiceDate = req.invoiceDate ?? today;
    const fy = fyCode(invoiceDate);

    const prior = await tx.query<{ invoice_type: string; fee: string }>(
      `SELECT invoice_type, fee_base_paise::text AS fee FROM invoices WHERE gig_id = $1 AND invoice_type IN ('FULL','ADVANCE','BALANCE') AND status <> 'CANCELLED'`,
      [gigId],
    );
    const has = (t: string) => prior.rows.some((p) => p.invoice_type === t);
    if (req.kind === 'FULL' && prior.rows.length) throw new WsError('INVALID', 'This gig already has an invoice. Invoice the balance, or issue a credit note first.');
    if (req.kind === 'ADVANCE' && prior.rows.length) throw new WsError('INVALID', 'This gig already has an invoice');
    if (req.kind === 'BALANCE' && (!has('ADVANCE') || has('FULL') || has('BALANCE'))) throw new WsError('INVALID', 'A balance invoice follows an advance invoice, once');
    const advanceDone = prior.rows.filter((p) => p.invoice_type === 'ADVANCE').reduce((a, p) => a + num(p.fee), 0);

    // Approved, reimbursable, not yet billed.
    const ex = await tx.query<{ expense_id: string; category: string; merchant: string | null; amount: string; classification: 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33'; gstin: string | null; auth: string | null }>(
      `SELECT expense_id, category, merchant, amount_paise::text AS amount, classification, client_gstin_on_bill AS gstin, prior_auth_evidence_id AS auth FROM expenses
       WHERE gig_id = $1 AND approval_status = 'APPROVED' AND billed_invoice_id IS NULL AND classification IN ('INCIDENTAL_TAXABLE','PURE_AGENT_RULE33') ORDER BY created_at`,
      [gigId],
    );
    if (req.expenseIds) for (const id of req.expenseIds) if (!ex.rows.some((e) => e.expense_id === id)) throw new WsError('INVALID', 'An expense you chose is not available to bill');
    const chosen = req.kind === 'ADVANCE' ? [] : req.expenseIds ? ex.rows.filter((e) => req.expenseIds!.includes(e.expense_id)) : ex.rows;
    const unbilledNotIncluded = req.kind === 'ADVANCE' ? ex.rows.length : ex.rows.length - chosen.length;

    const pf = await tx.query<{ billed: string }>(
      `SELECT COALESCE(sum(CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -fee_base_paise ELSE fee_base_paise END), 0)::text AS billed FROM invoices
       WHERE workspace_id = $1 AND client_id = $2 AND fy_code = $3 AND status <> 'CANCELLED'`,
      [gig.workspace_id, client.client_id, fy],
    );

    let built: BuiltInvoice;
    try {
      built = buildInvoice({
        supplier: { name: supplier.legalName, address: supplier.address, stateCode: supplier.stateCode, gstStatus: supplier.gstStatus, gstin: supplier.gstin, pan: supplier.pan, udyamNumber: supplier.udyamNumber, udyamRegDate: supplier.udyamRegDate, upiVpa: supplier.upiVpa },
        client: { name: client.entity_name, address: client.billing_address, gstin: client.gstin, tan: client.tan, country: client.country_code },
        venueStateCode: gig.venue_state ?? supplier.stateCode,
        gigTitle: gig.title,
        eventDate: gig.event_date,
        category: mapCategory(gig.category),
        feePaise: num(gig.fee),
        folkClassical: !!gig.folk,
        notBrandAmbassador: !!gig.not_ba,
        kind: req.kind,
        advanceBps: req.advancePercent === undefined ? undefined : Math.round(req.advancePercent * 100),
        advanceAlreadyInvoicedPaise: advanceDone,
        expenses: chosen.map((e) => ({ id: e.expense_id, description: `${CATEGORY_WORDS[e.category] ?? 'Expense'}${e.merchant ? ` — ${e.merchant}` : ''} (at cost)`, amount: num(e.amount), classification: e.classification, priorAuthorizationEvidenceId: e.auth, billGstin: e.gstin })),
        invoiceDate,
        invoiceNumber,
        agreedCreditDays: req.agreedCreditDays,
        tds: { nature: req.tdsNature ?? 'PROFESSIONAL', priorFyBilledToClient: num(pf.rows[0]?.billed) },
      });
    } catch (e) {
      if (e instanceof InvoiceError) throw new WsError('INVALID', e.message);
      throw e;
    }
    if (built.isB2B === false && !gig.venue_state) throw new WsError('INVALID', 'Set the event’s state — it decides the place of supply for an unregistered client');

    const warnings: string[] = [];
    if (supplier.gstStatus === 'UNREGISTERED') {
      const t = await this.turnover(tx, supplier.panHash, fy);
      const after = t + built.feeBasePaise;
      const s = thresholdStatus(after, supplier.stateCode);
      if (s.level !== 'OK') warnings.push(s.level === 'EXCEEDED' ? `This invoice takes your turnover past ₹${s.threshold / 100 / 100000} lakh — you must register for GST. Talk to your CA.` : `Your turnover would reach ${s.percent}% of the GST registration threshold.`);
    }
    return { built, supplier, client, gig, gigId, fy, invoiceDate, chosen, unbilledNotIncluded, warnings };
  }

  async preview(userId: string, gigId: string, req: InvoiceRequest): Promise<PreviewOut> {
    return this.db
      .asUser(userId, async (tx) => {
        const p = await this.prepare(tx, userId, gigId, req);
        const wizard = new Map(p.built.wizard.map((w) => [w.expenseId, w]));
        return {
          invoice: p.built,
          supplier: { name: p.supplier.legalName, gstStatus: p.supplier.gstStatus, stateCode: p.supplier.stateCode },
          client: { id: p.client.client_id, name: p.client.entity_name, gstin: p.client.gstin },
          gig: { id: gigId, title: p.gig.title, eventDate: p.gig.event_date },
          fyCode: p.fy,
          invoiceDate: p.invoiceDate,
          expenses: p.chosen.map((e) => {
            const w = wizard.get(e.expense_id)!;
            return { id: e.expense_id, description: `${CATEGORY_WORDS[e.category] ?? 'Expense'}${e.merchant ? ` — ${e.merchant}` : ''}`, amountPaise: num(e.amount), claimed: e.classification, treatment: w.treatment, problems: w.failures.map(failureWords), hasAuthorization: !!e.auth };
          }),
          unbilledNotIncluded: p.unbilledNotIncluded,
          warnings: p.warnings,
        };
      })
      .catch(mapDbError);
  }

  async issue(userId: string, gigId: string, req: InvoiceRequest): Promise<{ invoice: InvoiceOut; built: BuiltInvoice }> {
    return this.db
      .asUser(userId, async (tx) => {
        // 1. validate and size the invoice, 2. take the next gap-free number in this transaction, 3. rebuild with the number.
        const dry = await this.prepare(tx, userId, gigId, req);
        const number = (await tx.query<{ n: string }>(`SELECT app.next_invoice_number($1, $2, 'INV') AS n`, [dry.gig.workspace_id, dry.fy])).rows[0]!.n;
        const p = await this.prepare(tx, userId, gigId, req, number);
        const built = p.built;
        const id = randomUUID();

        const doc = this.toDoc(built, p.supplier, p.client, p.gig, number, p.invoiceDate);
        const pdf = await renderInvoicePdf(doc);
        const sha = sha256Hex(pdf);
        const key = `invoices/${p.gig.workspace_id}/${id}.pdf`;
        await this.store.putOnce(key, pdf);

        const lines = built.lines;
        const snapshot = {
          doc,
          built,
          supplier: { name: p.supplier.legalName, stateCode: p.supplier.stateCode, gstStatus: p.supplier.gstStatus },
          client: { id: p.client.client_id, name: p.client.entity_name, gstin: p.client.gstin, tan: p.client.tan },
          gig: { id: gigId, title: p.gig.title, eventDate: p.gig.event_date },
          expenseIds: p.chosen.map((e) => e.expense_id),
        };
        await tx.query(
          `INSERT INTO invoices (invoice_id, gig_id, workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type, document_title, sac_code, pos_state_code, taxable_paise, cgst_paise, sgst_paise, igst_paise,
              pure_agent_paise, gross_total_paise, expected_tds_section, expected_tds_paise, net_receivable_paise, due_date, msme_eligible, status, pdf_sha256, issued_at, issued_by, snapshot, fee_base_paise)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'ISSUED',$23, now(), $24, $25::jsonb, $26)`,
          [id, gigId, p.gig.workspace_id, p.client.client_id, p.fy, number, p.invoiceDate, req.kind, built.documentTitle, lines[0]?.sac ?? '999631', built.placeOfSupply.stateCode, built.taxableValue, built.cgst, built.sgst, built.igst,
           built.pureAgentTotal, built.grossTotal, built.tds.applies ? built.tds.label : null, built.tds.amount, built.netReceivable, built.dueDate, built.msme.eligible, sha, userId, JSON.stringify(snapshot), built.feeBasePaise],
        );
        await tx.query(
          `INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
           VALUES ($1,$2,'APP',$3,$4,'application/pdf',$5,$6::jsonb,'APPROVED')`,
          [p.gig.workspace_id, gigId, key, sha, pdf.length, JSON.stringify({ userId, kind: 'INVOICE_PDF', invoiceId: id, number })],
        );
        if (built.tds.applies) {
          await tx.query(
            `INSERT INTO tds_ledger (invoice_id, workspace_id, fy_code, quarter, deductor_tan, section_code, tds_expected_paise) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [id, p.gig.workspace_id, p.fy, fyQuarter(p.invoiceDate), p.client.tan, (req.tdsNature ?? 'PROFESSIONAL').startsWith('CONTRACT') ? '194C' : '393_1', built.tds.amount],
          );
        }
        for (const e of p.chosen) await tx.query(`UPDATE expenses SET billed_invoice_id = $2 WHERE expense_id = $1`, [e.expense_id, id]);
        return { invoice: await this.getInTx(tx, id), built };
      })
      .catch(mapDbError);
  }

  private toDoc(b: BuiltInvoice, s: SupplierSecrets, c: { entity_name: string; billing_address: string | null; gstin: string | null }, g: { title: string; event_date: string }, number: string, date: string): InvoiceDoc {
    return {
      title: b.documentTitle === 'TAX_INVOICE' ? 'TAX INVOICE' : b.documentTitle === 'BILL_OF_SUPPLY' ? 'BILL OF SUPPLY' : 'INVOICE',
      number,
      date,
      dueDate: b.dueDate,
      supplier: { name: s.legalName, tradeName: s.tradeName, address: s.address, stateCode: s.stateCode, gstin: s.gstin, pan: s.pan, udyamNumber: s.udyamNumber },
      client: { name: c.entity_name, address: c.billing_address, gstin: c.gstin },
      eventTitle: g.title,
      eventDate: g.event_date,
      placeOfSupply: b.placeOfSupply,
      supplyType: b.supplyType,
      lines: b.lines.map((l) => ({ description: l.description, sac: l.sac, amount: l.taxableValue, rateBps: l.rateBps, note: l.exemptionNote && l.rateBps === 0 ? l.exemptionNote : undefined })),
      pureAgentLines: b.pureAgentLines,
      taxableValue: b.taxableValue,
      cgst: b.cgst,
      sgst: b.sgst,
      igst: b.igst,
      grossTotal: b.grossTotal,
      tds: { applies: b.tds.applies, label: b.tds.label, amount: b.tds.amount },
      netReceivable: b.netReceivable,
      amountInWords: b.amountInWords,
      msme: { eligible: b.msme.eligible, clause: b.msme.eligible ? 'MSMED Act 2006 s.15/16: payment is due within 45 days of acceptance (15 days if no written term); delays attract compound interest at 3× the RBI Bank Rate, and the buyer cannot claim the expense as a deduction (s.43B(h)).' : null },
      payment: { primary: b.payment.primary, upiUri: b.payment.upiUri, vpa: s.upiVpa, bank: s.bank },
      notes: b.notes,
    };
  }

  // ---------------------------------------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------------------------------------

  private toOut(r: InvRow): InvoiceOut {
    const today = todayIST(this.now());
    const isNote = r.invoice_type === 'CREDIT_NOTE' || r.invoice_type === 'DEBIT_NOTE';
    const gross = num(r.gross);
    const settled = num(r.settled);
    const outstanding = isNote || r.status === 'CANCELLED' ? 0 : Math.max(0, gross - settled - num(r.credited));
    let overdue: InvoiceOut['overdue'] = null;
    if (outstanding > TOLERANCE && r.msme) {
      const st = overdueState(r.invoice_date, r.due_date, today);
      const interest = st.state === 'NOT_DUE' ? 0 : msmeInterest({ principal: outstanding, dueDate: r.due_date, asOf: today }).interest;
      overdue = { state: st.state, daysOverdue: st.daysOverdue, interestPaise: interest };
    }
    return {
      id: r.invoice_id, number: r.invoice_number, kind: r.invoice_type, status: r.status, title: r.document_title, date: r.invoice_date, dueDate: r.due_date, gigId: r.gig_id, gigTitle: r.gig_title,
      client: { id: r.client_id, name: r.client_name ?? '' }, taxablePaise: num(r.taxable), cgstPaise: num(r.cgst), sgstPaise: num(r.sgst), igstPaise: num(r.igst), pureAgentPaise: num(r.pure), grossPaise: gross,
      expectedTdsPaise: num(r.tds), netReceivablePaise: num(r.net), settledPaise: settled, outstandingPaise: outstanding, msmeEligible: r.msme, overdue, originalInvoiceId: r.original, reason: r.reason,
    };
  }

  private async getInTx(tx: Db, id: string): Promise<InvoiceOut> {
    const r = await tx.query<InvRow>(`SELECT ${INV_COLS} ${INV_FROM} WHERE i.invoice_id = $1`, [id]);
    if (!r.rows[0]) throw new WsError('NOT_FOUND');
    return this.toOut(r.rows[0]);
  }

  get(userId: string, id: string): Promise<{ invoice: InvoiceOut; payments: { id: string; creditPaise: number; tdsPaise: number; receivedOn: string; utr: string | null; method: string; tdsCheck: string | null }[]; wizard: unknown; lines: unknown }> {
    return this.db.asUser(userId, async (tx) => {
      const invoice = await this.getInTx(tx, id);
      const p = await tx.query<{ payment_id: string; credit: string; tds: string; on: string; utr: string | null; method: string; chk: string | null }>(
        `SELECT payment_id, credit_paise::text AS credit, tds_paise::text AS tds, to_char(received_on, 'YYYY-MM-DD') AS on, utr, method, tds_check AS chk FROM payments WHERE invoice_id = $1 ORDER BY created_at`,
        [id],
      );
      const s = await tx.query<{ snap: { built?: BuiltInvoice } }>(`SELECT snapshot AS snap FROM invoices WHERE invoice_id = $1`, [id]);
      return {
        invoice,
        payments: p.rows.map((x) => ({ id: x.payment_id, creditPaise: num(x.credit), tdsPaise: num(x.tds), receivedOn: x.on, utr: x.utr, method: x.method, tdsCheck: x.chk })),
        wizard: s.rows[0]?.snap.built?.wizard ?? [],
        lines: s.rows[0]?.snap.built?.lines ?? [],
      };
    });
  }

  async pdf(userId: string, id: string): Promise<{ bytes: Uint8Array; number: string }> {
    const r = await this.db.asUser(userId, (tx) => tx.query<{ workspace_id: string; invoice_number: string }>(`SELECT workspace_id, invoice_number FROM invoices WHERE invoice_id = $1`, [id]));
    const row = r.rows[0];
    if (!row) throw new WsError('NOT_FOUND');
    return { bytes: await this.store.get(`invoices/${row.workspace_id}/${id}.pdf`), number: row.invoice_number };
  }

  register(userId: string, wsId: string, range: { from?: string; to?: string } = {}): Promise<{ invoices: InvoiceOut[]; totals: { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; pureAgentPaise: number; grossPaise: number; outstandingPaise: number } }> {
    return this.db.asUser(userId, async (tx) => {
      if (!(await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r) throw new WsError('NOT_FOUND');
      const r = await tx.query<InvRow>(
        `SELECT ${INV_COLS} ${INV_FROM} WHERE i.workspace_id = $1 AND i.invoice_date >= COALESCE($2::date, '1900-01-01') AND i.invoice_date <= COALESCE($3::date, '9999-12-31') ORDER BY i.invoice_date, i.invoice_number`,
        [wsId, range.from ?? null, range.to ?? null],
      );
      const invoices = r.rows.map((x) => this.toOut(x));
      const t = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, pureAgentPaise: 0, grossPaise: 0, outstandingPaise: 0 };
      for (const i of invoices) {
        if (i.status === 'CANCELLED') continue;
        const sign = i.kind === 'CREDIT_NOTE' ? -1 : 1;
        t.taxablePaise += sign * i.taxablePaise; t.cgstPaise += sign * i.cgstPaise; t.sgstPaise += sign * i.sgstPaise; t.igstPaise += sign * i.igstPaise;
        t.pureAgentPaise += sign * i.pureAgentPaise; t.grossPaise += sign * i.grossPaise; t.outstandingPaise += i.outstandingPaise;
      }
      return { invoices, totals: t };
    });
  }

  // ---------------------------------------------------------------------------------------------------------
  // Payments (US-07.10) and the TDS check (US-08.02)
  // ---------------------------------------------------------------------------------------------------------

  recordPayment(userId: string, invoiceId: string, p: PaymentInput): Promise<PaymentOut> {
    return this.db
      .asUser(userId, (tx) => this.applyPayment(tx, invoiceId, p, userId))
      .catch((e) => {
        if (/payments_utr_once|duplicate/i.test((e as Error).message ?? '')) throw new WsError('DUPLICATE', 'That UTR has already been recorded');
        return mapDbError(e);
      });
  }

  /**
   * Record a payment inside the caller's transaction. `userId` is null for a payment confirmed by the gateway webhook, which
   * runs as the system role; people are always checked to be managers of the workspace.
   */
  async applyPayment(tx: Db, invoiceId: string, p: PaymentInput, userId: string | null, source: 'MANUAL' | 'GATEWAY' = 'MANUAL'): Promise<PaymentOut> {
    {
        const i = await tx.query<{ workspace_id: string; type: string; status: string; gross: string; net: string; tds: string; tax: string; fee: string; settled: string; credited: string; rate: string | null; ok: boolean }>(
          `SELECT i.workspace_id, i.invoice_type AS type, i.status, i.gross_total_paise::text AS gross, i.net_receivable_paise::text AS net, i.expected_tds_paise::text AS tds,
                  (i.cgst_paise + i.sgst_paise + i.igst_paise)::text AS tax, i.fee_base_paise::text AS fee, i.amount_settled_paise::text AS settled,
                  COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0)::text AS credited,
                  i.snapshot->'built'->'tds'->>'rateBps' AS rate, app.can_manage(i.workspace_id) AS ok
           FROM invoices i WHERE i.invoice_id = $1`,
          [invoiceId],
        );
        const inv = i.rows[0];
        if (!inv) throw new WsError('NOT_FOUND');
        if (userId && !inv.ok) throw new WsError('FORBIDDEN');
        if (inv.type === 'CREDIT_NOTE' || inv.type === 'DEBIT_NOTE') throw new WsError('INVALID', 'Payments are recorded against invoices, not credit notes');
        if (inv.status === 'CANCELLED' || inv.status === 'PAID') throw new WsError('INVALID', inv.status === 'PAID' ? 'This invoice is already paid in full' : 'This invoice is cancelled');

        const due = num(inv.gross) - num(inv.credited); // what the client owes after any credit notes
        const priorSettled = num(inv.settled);
        const prior = await tx.query<{ c: string }>(`SELECT COALESCE(sum(credit_paise), 0)::text AS c FROM payments WHERE invoice_id = $1`, [invoiceId]);
        const priorCredits = num(prior.rows[0]?.c);
        const expectedTds = num(inv.tds);
        const netExpected = due - expectedTds;

        // TDS: use what was entered; otherwise infer it only when this payment settles the invoice net of expected TDS.
        let tds = p.tdsPaise;
        const check = (netCredit: number) => checkCredit({ invoiceTotal: due, tdsBase: num(inv.fee), gst: num(inv.tax), expectedTds, expectedRateBps: num(inv.rate) || 1000, netCredit });
        if (tds === undefined) {
          // A credit that matches a known wrong-deduction pattern (TDS on the GST, or the no-PAN rate) is the client's final
          // payment with too much withheld: settle it and flag it, so it is not left looking like an unexplained part payment.
          const knownWrong = expectedTds > 0 && priorSettled === 0 && ['TDS_ON_GST', 'NO_PAN_206AA'].includes(check(p.creditPaise).status);
          tds = priorCredits + p.creditPaise >= netExpected - TOLERANCE || knownWrong ? Math.max(0, due - priorSettled - p.creditPaise) : 0;
        }
        const settled = priorSettled + p.creditPaise + tds;
        if (settled > due + TOLERANCE) throw new WsError('INVALID', 'That is more than the invoice outstanding');
        const status: 'PAID' | 'PARTIALLY_PAID' = settled >= due - TOLERANCE ? 'PAID' : 'PARTIALLY_PAID';

        let tdsCheck: PaymentOut['tdsCheck'] = null;
        if (status === 'PAID' && expectedTds > 0) {
          const chk = check(priorCredits + p.creditPaise);
          tdsCheck = { status: chk.status, message: chk.message, differencePaise: chk.difference };
        }
        await tx.query(
          `INSERT INTO payments (invoice_id, workspace_id, credit_paise, tds_paise, received_on, utr, method, tds_check, recorded_by, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [invoiceId, inv.workspace_id, p.creditPaise, tds, p.receivedOn, p.utr ?? null, p.method ?? 'UPI', tdsCheck?.status ?? null, userId, source],
        );
        await tx.query(`UPDATE invoices SET status = $2, amount_settled_paise = $3 WHERE invoice_id = $1`, [invoiceId, status, settled]);
        // TDS belongs to the quarter in which it was deducted, which is when the money was credited.
        if (tds > 0) await tx.query(`UPDATE tds_ledger SET tds_deducted_paise = tds_deducted_paise + $2, fy_code = $3, quarter = $4 WHERE invoice_id = $1`, [invoiceId, tds, fyCode(p.receivedOn), fyQuarter(p.receivedOn)]);
        return { status, settledPaise: settled, outstandingPaise: Math.max(0, due - settled), tdsPaise: tds, tdsCheck };
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Credit notes (US-07.15)
  // ---------------------------------------------------------------------------------------------------------

  async creditNote(userId: string, invoiceId: string, p: { creditTaxablePaise?: number; reason: string }): Promise<InvoiceOut> {
    return this.db
      .asUser(userId, async (tx) => {
        const o = await tx.query<{ workspace_id: string; client_id: string; gig_id: string | null; type: string; status: string; taxable: string; cgst: string; sgst: string; igst: string; settled: string; fy: string; date: string; snap: { doc?: InvoiceDoc; built?: BuiltInvoice; client?: { gstin: string | null } }; credited: string; ok: boolean }>(
          `SELECT i.workspace_id, i.client_id, i.gig_id, i.invoice_type AS type, i.status, i.taxable_paise::text AS taxable, i.cgst_paise::text AS cgst, i.sgst_paise::text AS sgst, i.igst_paise::text AS igst,
                  i.amount_settled_paise::text AS settled, i.fy_code AS fy, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, i.snapshot AS snap,
                  COALESCE((SELECT sum(n.taxable_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0)::text AS credited, app.can_manage(i.workspace_id) AS ok
           FROM invoices i WHERE i.invoice_id = $1`,
          [invoiceId],
        );
        const orig = o.rows[0];
        if (!orig) throw new WsError('NOT_FOUND');
        if (!orig.ok) throw new WsError('FORBIDDEN');
        if (['CREDIT_NOTE', 'DEBIT_NOTE'].includes(orig.type) || orig.status === 'CANCELLED') throw new WsError('INVALID', 'Only an issued invoice can be credited');
        if (!p.reason.trim()) throw new WsError('INVALID', 'Give a reason for the credit note');
        const remaining = num(orig.taxable) - num(orig.credited);
        const amount = p.creditTaxablePaise ?? remaining;
        if (amount <= 0 || amount > remaining) throw new WsError('INVALID', `You can credit at most the remaining taxable value`);
        const built = orig.snap.built!;
        const note = buildCreditNote({ taxableValue: num(orig.taxable), cgst: num(orig.cgst), sgst: num(orig.sgst), igst: num(orig.igst), lines: built.lines }, amount);

        const today = todayIST(this.now());
        const fy = fyCode(today);
        const number = (await tx.query<{ n: string }>(`SELECT app.next_invoice_number($1, $2, 'CN') AS n`, [orig.workspace_id, fy])).rows[0]!.n;
        const id = randomUUID();
        const origDoc = orig.snap.doc!;
        const doc: InvoiceDoc = {
          ...origDoc, title: 'CREDIT NOTE', number, date: today, dueDate: today, originalNumber: origDoc.number, originalDate: origDoc.date, reason: p.reason.trim(),
          lines: note.lines.map((l) => ({ description: `Credit: ${l.description}`, sac: l.sac, amount: l.taxableValue, rateBps: l.rateBps })), pureAgentLines: [],
          taxableValue: note.taxableValue, cgst: note.cgst, sgst: note.sgst, igst: note.igst, grossTotal: note.total, tds: { applies: false, label: '', amount: 0 }, netReceivable: 0,
          amountInWords: amountInWords(note.total), msme: { eligible: false, clause: null }, payment: { primary: 'UPI', upiUri: null, vpa: null, bank: null }, notes: [],
        };
        const pdf = await renderInvoicePdf(doc);
        const sha = sha256Hex(pdf);
        const key = `invoices/${orig.workspace_id}/${id}.pdf`;
        await this.store.putOnce(key, pdf);
        const snapshot = { doc, lines: note.lines, client: orig.snap.client, placeOfSupply: built.placeOfSupply, supplierState: origDoc.supplier.stateCode, originalNumber: origDoc.number };
        await tx.query(
          `INSERT INTO invoices (invoice_id, gig_id, workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type, original_invoice_id, document_title, sac_code, pos_state_code, taxable_paise, cgst_paise, sgst_paise, igst_paise,
              pure_agent_paise, gross_total_paise, expected_tds_paise, net_receivable_paise, due_date, msme_eligible, status, pdf_sha256, issued_at, issued_by, snapshot, fee_base_paise, reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'CREDIT_NOTE',$8,'CREDIT_NOTE',$9,$10,$11,$12,$13,$14,0,$15,0,0,$7,false,'ISSUED',$16, now(), $17, $18::jsonb, $11, $19)`,
          [id, orig.gig_id, orig.workspace_id, orig.client_id, fy, number, today, invoiceId, note.lines[0]?.sac ?? '999631', built.placeOfSupply.stateCode, note.taxableValue, note.cgst, note.sgst, note.igst, note.total, sha, userId, JSON.stringify(snapshot), p.reason.trim()],
        );
        await tx.query(
          `INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status) VALUES ($1,$2,'APP',$3,$4,'application/pdf',$5,$6::jsonb,'APPROVED')`,
          [orig.workspace_id, orig.gig_id, key, sha, pdf.length, JSON.stringify({ userId, kind: 'CREDIT_NOTE_PDF', invoiceId: id, number })],
        );
        // Crediting an unpaid invoice in full cancels it.
        if (amount === remaining && num(orig.settled) === 0 && amount === num(orig.taxable)) await tx.query(`UPDATE invoices SET status = 'CANCELLED' WHERE invoice_id = $1`, [invoiceId]);
        return this.getInTx(tx, id);
      })
      .catch(mapDbError);
  }

  // ---------------------------------------------------------------------------------------------------------
  // GSTR-1 working papers and the registration-threshold guardian
  // ---------------------------------------------------------------------------------------------------------

  async gstr1(userId: string, wsId: string, range: { from: string; to: string }): Promise<Gstr1Result> {
    return buildGstr1(await this.gstr1Docs(userId, wsId, range));
  }

  /** The issued invoices and notes of a period, in the shape both the CSV and the portal JSON are built from. */
  gstr1Docs(userId: string, wsId: string, range: { from: string; to: string }): Promise<Gstr1Doc[]> {
    return this.db.asUser(userId, async (tx) => {
      if (!(await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r) throw new WsError('NOT_FOUND');
      const r = await tx.query<{ number: string; date: string; type: string; status: string; gross: string; pure: string; snap: { client?: { gstin: string | null; name?: string }; built?: BuiltInvoice; doc?: InvoiceDoc; lines?: TaxedLine[]; placeOfSupply?: { stateCode: string }; supplierState?: string; originalNumber?: string }; orig_number: string | null; orig_date: string | null; reason: string | null }>(
        `SELECT i.invoice_number AS number, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, i.invoice_type AS type, i.status, i.gross_total_paise::text AS gross, i.pure_agent_paise::text AS pure, i.snapshot AS snap,
                o.invoice_number AS orig_number, to_char(o.invoice_date, 'YYYY-MM-DD') AS orig_date, i.reason
         FROM invoices i LEFT JOIN invoices o ON o.invoice_id = i.original_invoice_id
         WHERE i.workspace_id = $1 AND i.invoice_date >= $2::date AND i.invoice_date <= $3::date AND i.status <> 'DRAFT' ORDER BY i.invoice_date, i.invoice_number`,
        [wsId, range.from, range.to],
      );
      const docs: Gstr1Doc[] = r.rows.map((x) => {
        const isNote = x.type === 'CREDIT_NOTE' || x.type === 'DEBIT_NOTE';
        const lines = isNote ? (x.snap.lines ?? []) : (x.snap.built?.lines ?? []);
        const pos = isNote ? x.snap.placeOfSupply!.stateCode : x.snap.built!.placeOfSupply.stateCode;
        const supplierState = isNote ? (x.snap.supplierState ?? pos) : x.snap.doc!.supplier.stateCode;
        return {
          number: x.number, date: x.date, kind: x.type === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : x.type === 'DEBIT_NOTE' ? 'DEBIT_NOTE' : 'INVOICE', status: x.status, recipientGstin: x.snap.client?.gstin ?? null,
          recipientName: x.snap.client?.name ?? x.snap.doc?.client.name ?? '', placeOfSupplyState: pos, supplierState,
          lines: lines.map((l) => ({ rateBps: l.rateBps, taxable: l.taxableValue, cgst: l.cgst, sgst: l.sgst, igst: l.igst, sac: l.sac })),
          grossTotal: num(x.gross), pureAgent: num(x.pure), originalNumber: x.orig_number, originalDate: x.orig_date, reason: x.reason,
        };
      });
      return docs;
    });
  }

  private async turnover(tx: Db, panHash: string, fy: string): Promise<Paise> {
    const r = await tx.query<{ t: string }>(
      `SELECT COALESCE(sum(CASE WHEN i.invoice_type = 'CREDIT_NOTE' THEN -i.taxable_paise ELSE i.taxable_paise END), 0)::text AS t
       FROM invoices i JOIN workspace_tax_profiles p ON p.workspace_id = i.workspace_id
       WHERE p.pan_hash = $1 AND i.fy_code = $2 AND i.status NOT IN ('DRAFT', 'CANCELLED')`,
      [panHash, fy],
    );
    return num(r.rows[0]?.t);
  }

  /** PAN-wide turnover for the financial year against the GST registration threshold (US-07.02). */
  taxStatus(userId: string, wsId: string): Promise<{ fyCode: string; turnoverPaise: number; thresholdPaise: number; percent: number; level: string; gstStatus: string }> {
    return this.db.asUser(userId, async (tx) => {
      const s = await this.profiles.secrets(tx, wsId);
      if (!s) throw new WsError('INVALID', 'Complete your tax profile first');
      const fy = fyCode(todayIST(this.now()));
      const t = await this.turnover(tx, s.panHash, fy);
      const th = thresholdStatus(t, s.stateCode);
      return { fyCode: fy, turnoverPaise: t, thresholdPaise: th.threshold, percent: th.percent, level: th.level, gstStatus: s.gstStatus };
    });
  }
}

function failureWords(f: string): string {
  switch (f) {
    case 'NO_PRIOR_AUTHORIZATION': return 'No written authorisation from the client on file';
    case 'BILL_NOT_IN_CLIENT_NAME': return 'The bill is not in the client’s name and GSTIN';
    case 'BILL_GSTIN_MISMATCH': return 'The GSTIN on the bill does not match the client';
    case 'MARKUP_CHARGED': return 'The amount recovered is not the exact cost';
    default: return f;
  }
}
