import {
  baggageAlertDue,
  bucketExpenses,
  checkBaggage,
  checkGstin,
  dealPnl,
  DEFAULT_CARRIER_RULES,
  EXPENSE_CATEGORIES,
  type BaggageCheck,
  type CommissionBase,
  type DealResult,
  type DealStructure,
  type ExpenseCategory,
  type ExpenseClassification,
  type GearItem,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

const TS = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const num = (v: string | number | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

export interface NewExpense {
  gigId: string;
  category: ExpenseCategory;
  merchant?: string;
  /** Business date on the receipt, YYYY-MM-DD. */
  date?: string;
  amountPaise: number;
  gstPaise?: number;
  classification: ExpenseClassification;
  /** GSTIN printed on the bill. Required when claiming the Rule 33 pure-agent treatment. */
  clientGstinOnBill?: string;
  /** Idempotency key from the phone's offline queue, so a retry never creates a duplicate (US-00.07). */
  clientOpId?: string;
}

export interface ExpenseOut {
  id: string;
  gigId: string;
  paidBy: { userId: string; name: string | null };
  category: ExpenseCategory;
  merchant: string | null;
  date: string | null;
  amountPaise: number;
  gstPaise: number;
  classification: ExpenseClassification;
  approvalStatus: 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  hasReceipt: boolean;
  billed: boolean;
  createdAt: string;
}

const COLS = `e.expense_id, e.gig_id, e.paid_by_user_id, COALESCE(d.stage_name, d.legal_name) AS name, e.category, e.merchant, to_char(e.expense_date, 'YYYY-MM-DD') AS date,
  e.amount_paise::text AS amount, e.gst_paise::text AS gst, e.classification, e.approval_status, (e.receipt_object_key IS NOT NULL) AS has_receipt,
  (e.billed_invoice_id IS NOT NULL) AS billed, ${TS('e.created_at')} AS created_at`;
const FROM = `FROM expenses e LEFT JOIN member_directory d ON d.user_id = e.paid_by_user_id AND d.workspace_id = e.workspace_id`;

interface Row {
  expense_id: string; gig_id: string; paid_by_user_id: string; name: string | null; category: ExpenseCategory; merchant: string | null; date: string | null; amount: string; gst: string;
  classification: ExpenseClassification; approval_status: ExpenseOut['approvalStatus']; has_receipt: boolean; billed: boolean; created_at: string;
}
const toExpense = (r: Row): ExpenseOut => ({
  id: r.expense_id, gigId: r.gig_id, paidBy: { userId: r.paid_by_user_id, name: r.name }, category: r.category, merchant: r.merchant, date: r.date, amountPaise: num(r.amount),
  gstPaise: num(r.gst), classification: r.classification, approvalStatus: r.approval_status, hasReceipt: r.has_receipt, billed: r.billed, createdAt: r.created_at,
});

/** Receipts accepted: photos and PDFs. We trust the file's own bytes, not the label the client sent. */
export function sniffReceipt(b: Uint8Array): string | null {
  const at = (i: number, s: string) => s.split('').every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b[0] === 0x89 && at(1, 'PNG')) return 'image/png';
  if (b.length > 12 && at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (b.length > 12 && at(4, 'ftyp') && (at(8, 'heic') || at(8, 'heix') || at(8, 'mif1') || at(8, 'heif'))) return 'image/heic';
  if (b.length > 8 && at(0, '%PDF')) return 'application/pdf';
  return null;
}

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

export interface BaggageReport {
  gear: { count: number; totalGrams: number };
  flights: {
    legId: string;
    label: string;
    departAt: string | null;
    check: BaggageCheck | null;
    /** The 48-hour pre-flight checklist window is open (FR-04.2). */
    alertDue: boolean;
    note?: string;
  }[];
}

export interface PnlOut {
  structure: DealStructure;
  grossFeePaise: number;
  travelStayPaise: number;
  baggageCabPaise: number;
  otherCostsPaise: number;
  reimbursedByClientPaise: number;
  crewPayoutsPaise: number;
  result: DealResult;
  /** Submitted but not yet approved — not counted above. */
  pendingApprovalPaise: number;
  /** Approved, reimbursable and not yet on an invoice (feeds the invoice prompt, US-05.08). */
  unbilledReimbursablePaise: number;
  commissionBps: number;
  commissionBase: CommissionBase;
}

/** Expenses, gear, baggage checks and the deal P&L. Everything runs under the caller's row-level security. */
export class FinanceRepo {
  constructor(
    private readonly db: Db,
    private readonly store: EvidenceStore,
  ) {}

  // ---- expenses ---------------------------------------------------------------------------------------------

  createExpense(userId: string, e: NewExpense): Promise<{ expense: ExpenseOut; created: boolean }> {
    if (!EXPENSE_CATEGORIES.includes(e.category)) throw new WsError('INVALID', 'Unknown category');
    const gst = e.gstPaise ?? 0;
    if (gst > e.amountPaise) throw new WsError('INVALID', 'GST cannot be more than the amount');
    if (e.classification === 'PURE_AGENT_RULE33') {
      // Rule 33 only applies when the bill is in the client's name and GSTIN (US-07.06); the full wizard runs at invoicing.
      if (!e.clientGstinOnBill || !checkGstin(e.clientGstinOnBill).valid) throw new WsError('INVALID', 'A pure-agent expense needs the client’s GSTIN as printed on the bill');
    }
    return this.db
      .asUser(userId, async (tx) => {
        if (e.clientOpId) {
          const dup = await tx.query<Row>(`SELECT ${COLS} ${FROM} WHERE e.client_op_id = $1 AND e.paid_by_user_id = $2`, [e.clientOpId, userId]);
          if (dup.rows[0]) return { expense: toExpense(dup.rows[0]), created: false };
        }
        const g = await tx.query<{ workspace_id: string; mgr: boolean }>(`SELECT workspace_id, app.can_manage(workspace_id) AS mgr FROM gigs WHERE gig_id = $1`, [e.gigId]);
        if (!g.rows[0]) throw new WsError('NOT_FOUND');
        // A manager's own expense needs no approval; crew expenses wait for one.
        const status = g.rows[0].mgr ? 'APPROVED' : 'SUBMITTED';
        const ins = await tx.query<{ expense_id: string }>(
          `INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, merchant, expense_date, amount_paise, gst_paise, classification, client_gstin_on_bill, approval_status, client_op_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING expense_id`,
          [e.gigId, g.rows[0].workspace_id, userId, e.category, e.merchant ?? null, e.date ?? null, e.amountPaise, gst, e.classification, e.clientGstinOnBill?.toUpperCase() ?? null, status, e.clientOpId ?? null],
        );
        const out = await tx.query<Row>(`SELECT ${COLS} ${FROM} WHERE e.expense_id = $1`, [(ins.rows[0] as { expense_id: string }).expense_id]);
        return { expense: toExpense(out.rows[0] as Row), created: true };
      })
      .catch(mapDbError);
  }

  listExpenses(userId: string, gigId: string): Promise<{ expenses: ExpenseOut[]; approvedPaise: number; pendingPaise: number }> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows.length) throw new WsError('NOT_FOUND');
      const r = await tx.query<Row>(`SELECT ${COLS} ${FROM} WHERE e.gig_id = $1 ORDER BY e.created_at`, [gigId]);
      const expenses = r.rows.map(toExpense);
      const sum = (s: string) => expenses.filter((x) => x.approvalStatus === s).reduce((a, x) => a + x.amountPaise, 0);
      return { expenses, approvedPaise: sum('APPROVED'), pendingPaise: sum('SUBMITTED') };
    });
  }

  /** Managers approve or reject crew expenses (US-05.07 AC-6). */
  review(userId: string, expenseId: string, decision: 'APPROVED' | 'REJECTED'): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        const e = await tx.query<{ ok: boolean; billed: boolean }>(`SELECT app.can_manage(workspace_id) AS ok, (billed_invoice_id IS NOT NULL) AS billed FROM expenses WHERE expense_id = $1`, [expenseId]);
        if (!e.rows[0]) throw new WsError('NOT_FOUND');
        if (!e.rows[0].ok) throw new WsError('FORBIDDEN');
        if (e.rows[0].billed) throw new WsError('INVALID', 'This expense is already on an invoice');
        await tx.query(`UPDATE expenses SET approval_status = $2 WHERE expense_id = $1`, [expenseId, decision]);
      })
      .catch(mapDbError);
  }

  /** Withdraw my own expense while it is still waiting for approval (the database enforces this). */
  deleteExpense(userId: string, expenseId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query(`DELETE FROM expenses WHERE expense_id = $1 AND (paid_by_user_id = $2 OR app.can_manage(workspace_id)) AND billed_invoice_id IS NULL RETURNING expense_id`, [expenseId, userId]);
      if (!r.rows.length) throw new WsError('NOT_FOUND');
    });
  }

  // ---- receipts -------------------------------------------------------------------------------------------

  /** Hash the bytes, store them write-once, then record the hash in the evidence ledger and point the expense at them. */
  async attachReceipt(userId: string, expenseId: string, bytes: Uint8Array): Promise<{ sha256: string; contentType: string; sizeBytes: number }> {
    if (bytes.length === 0) throw new WsError('INVALID', 'Empty file');
    if (bytes.length > MAX_RECEIPT_BYTES) throw new WsError('INVALID', 'Receipt is larger than 10 MB');
    const type = sniffReceipt(bytes);
    if (!type) throw new WsError('INVALID', 'Receipts must be a photo (JPEG, PNG, WebP, HEIC) or a PDF');
    const meta = await this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ workspace_id: string; ok: boolean }>(`SELECT workspace_id, (paid_by_user_id = $2 OR app.can_manage(workspace_id)) AS ok FROM expenses WHERE expense_id = $1`, [expenseId, userId]);
      if (!r.rows[0]) throw new WsError('NOT_FOUND');
      if (!r.rows[0].ok) throw new WsError('FORBIDDEN');
      return r.rows[0];
    });
    const sha = sha256Hex(bytes);
    const key = `receipts/${meta.workspace_id}/${expenseId}/${sha}`;
    await this.store.putOnce(key, bytes); // hashed and stored before the database learns about it (NFR-05)
    await this.db.asUser(userId, (tx) => tx.query(`SELECT app.attach_receipt($1, $2, $3, $4, $5)`, [expenseId, key, sha, type, bytes.length])).catch(mapDbError);
    return { sha256: sha, contentType: type, sizeBytes: bytes.length };
  }

  async receipt(userId: string, expenseId: string): Promise<{ bytes: Uint8Array; contentType: string }> {
    const r = await this.db.asUser(userId, (tx) => tx.query<{ k: string | null; t: string | null }>(`SELECT receipt_object_key AS k, receipt_content_type AS t FROM expenses WHERE expense_id = $1`, [expenseId]));
    const row = r.rows[0];
    if (!row?.k) throw new WsError('NOT_FOUND');
    return { bytes: await this.store.get(row.k), contentType: row.t ?? 'application/octet-stream' };
  }

  // ---- gear & baggage -------------------------------------------------------------------------------------

  gear(userId: string) {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ item_id: string; name: string; weight_grams: number; cabin: boolean; lithium: boolean }>(`SELECT item_id, name, weight_grams, cabin, lithium FROM gear_items ORDER BY created_at`);
      return r.rows.map((x) => ({ id: x.item_id, name: x.name, weightGrams: x.weight_grams, cabin: x.cabin, lithium: x.lithium }));
    });
  }

  addGear(userId: string, g: { name: string; weightGrams: number; cabin?: boolean; lithium?: boolean }): Promise<{ id: string }> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ item_id: string }>(`INSERT INTO gear_items (user_id, name, weight_grams, cabin, lithium) VALUES ($1,$2,$3,$4,$5) RETURNING item_id`, [userId, g.name, g.weightGrams, g.cabin ?? false, g.lithium ?? false]);
      return { id: (r.rows[0] as { item_id: string }).item_id };
    });
  }

  removeGear(userId: string, id: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query(`DELETE FROM gear_items WHERE item_id = $1 RETURNING item_id`, [id]);
      if (!r.rows.length) throw new WsError('NOT_FOUND');
    });
  }

  /** For each of MY flights on this gig: does my gear fit the airline's allowance, what would excess cost (FR-04.2). */
  baggage(userId: string, gigId: string, now: Date = new Date()): Promise<BaggageReport> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows.length) throw new WsError('NOT_FOUND');
      const gearRows = await tx.query<{ name: string; weight_grams: number; cabin: boolean; lithium: boolean }>(`SELECT name, weight_grams, cabin, lithium FROM gear_items`);
      const gear: GearItem[] = gearRows.rows.map((x) => ({ name: x.name, weightGrams: x.weight_grams, cabin: x.cabin, lithiumOrPedalboard: x.lithium }));
      const legs = await tx.query<{ leg_id: string; carrier_code: string | null; flight_number: string | null; origin: string | null; dest: string | null; dep: string | null }>(
        `SELECT leg_id, carrier_code, flight_number, origin_iata AS origin, dest_iata AS dest, ${TS('dep_at')} AS dep FROM travel_legs WHERE gig_id = $1 AND mode = 'FLIGHT' AND traveler_user_id = $2 ORDER BY dep_at`,
        [gigId, userId],
      );
      const flights = legs.rows.map((l) => {
        const label = `${l.carrier_code ?? ''}${l.flight_number ? '-' + l.flight_number : ''}${l.origin && l.dest ? ` ${l.origin} → ${l.dest}` : ''}`.trim() || 'Flight';
        const base = { legId: l.leg_id, label, departAt: l.dep };
        const carrier = l.carrier_code?.toUpperCase();
        if (!carrier || !DEFAULT_CARRIER_RULES[carrier]) return { ...base, check: null, alertDue: false, note: 'No baggage rules for this airline yet' };
        if (!gear.length) return { ...base, check: null, alertDue: false, note: 'Add your gear to check the baggage allowance' };
        return { ...base, check: checkBaggage(carrier, gear), alertDue: l.dep ? baggageAlertDue(l.dep, now) : false };
      });
      return { gear: { count: gear.length, totalGrams: gear.reduce((a, x) => a + x.weightGrams, 0) }, flights };
    });
  }

  // ---- deal economics -------------------------------------------------------------------------------------

  updateFinancials(userId: string, gigId: string, p: { grossFeePaise?: number; dealStructure?: DealStructure; commissionBps?: number; commissionBase?: CommissionBase }): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        const g = await tx.query<{ ok: boolean }>(`SELECT app.can_manage(workspace_id) AS ok FROM gigs WHERE gig_id = $1`, [gigId]);
        if (!g.rows[0]) throw new WsError('NOT_FOUND');
        if (!g.rows[0].ok) throw new WsError('FORBIDDEN');
        await tx.query(
          `UPDATE gig_financials SET gross_fee_paise = COALESCE($2, gross_fee_paise), deal_structure = COALESCE($3, deal_structure), commission_bps = COALESCE($4, commission_bps), commission_base = COALESCE($5, commission_base) WHERE gig_id = $1`,
          [gigId, p.grossFeePaise ?? null, p.dealStructure ?? null, p.commissionBps ?? null, p.commissionBase ?? null],
        );
      })
      .catch(mapDbError);
  }

  /** Realized margin from the gig's real numbers (FR-05.1). Managers only — crew never see money beyond their own payout. */
  pnl(userId: string, gigId: string): Promise<PnlOut> {
    return this.db
      .asUser(userId, async (tx) => {
        const g = await tx.query<{ ok: boolean; structure: DealStructure | null; gross: string | null; bps: number | null; base: CommissionBase | null; threshold: number }>(
          `SELECT app.can_manage(g.workspace_id) AS ok, f.deal_structure AS structure, f.gross_fee_paise::text AS gross, f.commission_bps AS bps, f.commission_base AS base, w.landed_travel_threshold_bps AS threshold
           FROM gigs g JOIN workspaces w ON w.workspace_id = g.workspace_id LEFT JOIN gig_financials f ON f.gig_id = g.gig_id WHERE g.gig_id = $1`,
          [gigId],
        );
        const row = g.rows[0];
        if (!row) throw new WsError('NOT_FOUND');
        if (!row.ok) throw new WsError('FORBIDDEN');
        const structure = row.structure ?? 'PLUS_TRAVEL';
        const ex = await tx.query<{ category: ExpenseCategory; classification: ExpenseClassification; amount: string; status: string; billed: boolean }>(
          `SELECT category, classification, amount_paise::text AS amount, approval_status AS status, (billed_invoice_id IS NOT NULL) AS billed FROM expenses WHERE gig_id = $1`,
          [gigId],
        );
        const approved = ex.rows.filter((x) => x.status === 'APPROVED').map((x) => ({ category: x.category, classification: x.classification, amount: num(x.amount) }));
        const pendingApprovalPaise = ex.rows.filter((x) => x.status === 'SUBMITTED').reduce((a, x) => a + num(x.amount), 0);
        const unbilledReimbursablePaise = ex.rows.filter((x) => x.status === 'APPROVED' && !x.billed && x.classification !== 'LANDED_COST').reduce((a, x) => a + num(x.amount), 0);
        const pay = await tx.query<{ p: string | null }>(`SELECT COALESCE(sum(payout_paise), 0)::text AS p FROM gig_lineup_splits WHERE gig_id = $1 AND offer_status NOT IN ('DECLINED', 'SUB_CASCADED')`, [gigId]);
        const crewPayoutsPaise = num(pay.rows[0]?.p);
        const b = bucketExpenses(approved, structure);
        const grossFeePaise = num(row.gross);
        const commissionBps = row.bps ?? 0;
        const commissionBase = row.base ?? 'GROSS_FEE';
        const cl = await tx.query<{ t: string; n: number }>(`SELECT COALESCE(sum(amount_paise), 0)::text AS t, count(*)::int AS n FROM commission_lines WHERE gig_id = $1`, [gigId]);
        const commissionOverride = (cl.rows[0]?.n ?? 0) > 0 ? num(cl.rows[0]?.t) : undefined;
        const result = dealPnl({ structure, grossFee: grossFeePaise, commissionOverride, travelStay: b.travelStay, baggageCab: b.baggageCab, otherCosts: b.other, crewPayouts: crewPayoutsPaise, commissionBps, commissionBase, travelThresholdBps: row.threshold });
        return {
          structure, grossFeePaise, travelStayPaise: b.travelStay, baggageCabPaise: b.baggageCab, otherCostsPaise: b.other, reimbursedByClientPaise: b.reimbursedByClient,
          crewPayoutsPaise, result, pendingApprovalPaise, unbilledReimbursablePaise, commissionBps, commissionBase,
        };
      })
      .catch(mapDbError);
  }

  /** Home-screen tile: approved reimbursable expenses not yet on an invoice, across everything the caller manages. */
  unbilled(userId: string): Promise<{ totalPaise: number; count: number }> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ t: string; c: number }>(
        `SELECT COALESCE(sum(amount_paise), 0)::text AS t, count(*)::int AS c FROM expenses
         WHERE approval_status = 'APPROVED' AND billed_invoice_id IS NULL AND classification <> 'LANDED_COST' AND app.can_manage(workspace_id)`,
      );
      return { totalPaise: num(r.rows[0]?.t), count: r.rows[0]?.c ?? 0 };
    });
  }
}
