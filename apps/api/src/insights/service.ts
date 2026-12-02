import {
  addDays, advancePrompt, balanceVoucher, DEFAULT_LEDGERS, DEFAULT_SLOW_PAYER_DAYS, loadSpans, msmeInterest, overdueState, pctChange, tallyXml, trialBalance, weeklyInflow,
  type LedgerMap, type LoadSpan, type TallyVoucher, type TrialBalanceRow, type Week,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import type { PnlOut } from '../finance/repo.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

type Pnl = (userId: string, gigId: string) => Promise<PnlOut>;
const num = (v: string | number | null | undefined) => Number(v ?? 0);

export interface SnapshotOut {
  asOf: string;
  /** False for crew: the tiles that show money are left out. */
  money: boolean;
  pipeline?: { count: number; grossPaise: number; netEstimatePaise: number; previousGrossPaise: number; changePercent: number | null; items: { gigId: string; title: string; date: string; feePaise: number }[] };
  holds?: { count: number; valuePaise: number; soonestExpiry: string | null; items: { gigId: string; title: string; date: string; status: string; feePaise: number; expiresAt: string | null }[] };
  unbilled?: { count: number; totalPaise: number };
  overdue?: { count: number; principalPaise: number; interestPaise: number; items: { invoiceId: string; number: string; client: string; daysOverdue: number; principalPaise: number; interestPaise: number }[] };
}

interface InvRow { id: string; number: string; client: string; date: string; due: string; gross: string; settled: string; credited: string; msme: boolean; status: string; gig: string | null }
const INV = `SELECT i.invoice_id AS id, i.invoice_number AS number, c.entity_name AS client, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, to_char(i.due_date, 'YYYY-MM-DD') AS due,
    i.gross_total_paise::text AS gross, i.amount_settled_paise::text AS settled, i.msme_eligible AS msme, i.status, i.gig_id AS gig,
    COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0)::text AS credited
  FROM invoices i JOIN clients_promoters c ON c.client_id = i.client_id
  WHERE i.workspace_id = $1 AND i.invoice_type NOT IN ('CREDIT_NOTE', 'DEBIT_NOTE') AND i.status IN ('ISSUED', 'PARTIALLY_PAID')`;
const owed = (r: InvRow) => Math.max(0, num(r.gross) - num(r.settled) - num(r.credited));
const TOLERANCE = 100;

export interface InsightSettings { troughThresholdPaise: number; slowPayerDays: number; tallyCompany: string | null; tallyLedgers: Partial<LedgerMap> }

/** Read-only views over what the workspace already records: home tiles, cash flow, payment speed, schedule load and the Tally export (EP-11). */
export class InsightsService {
  constructor(private readonly db: Db, private readonly pnl: Pnl) {}

  private async access(tx: Db, ws: string): Promise<{ manager: boolean; ca: boolean }> {
    const r = await tx.query<{ m: boolean; ca: boolean; member: boolean }>(`SELECT app.can_manage($1) AS m, app.is_ca($1) AS ca, app.is_member($1) AS member`, [ws]);
    const x = r.rows[0];
    if (!x || (!x.m && !x.ca && !x.member)) throw new WsError('FORBIDDEN');
    return { manager: x.m, ca: x.ca };
  }

  // ---- settings ------------------------------------------------------------------------------------------------

  async settings(userId: string, ws: string): Promise<InsightSettings> {
    return this.db.asUser(userId, async (tx) => {
      const a = await this.access(tx, ws);
      if (!a.manager && !a.ca) throw new WsError('FORBIDDEN');
      return this.readSettings(tx, ws);
    }).catch(mapDbError);
  }

  private async readSettings(tx: Db, ws: string): Promise<InsightSettings> {
    const r = await tx.query<{ t: string; s: number; c: string | null; l: Partial<LedgerMap> }>(`SELECT trough_threshold_paise::text AS t, slow_payer_days AS s, tally_company AS c, tally_ledgers AS l FROM workspace_insight_settings WHERE workspace_id = $1`, [ws]);
    const x = r.rows[0];
    return { troughThresholdPaise: x ? num(x.t) : 5_000_000, slowPayerDays: x?.s ?? DEFAULT_SLOW_PAYER_DAYS, tallyCompany: x?.c ?? null, tallyLedgers: x?.l ?? {} };
  }

  async saveSettings(userId: string, ws: string, p: Partial<InsightSettings>): Promise<InsightSettings> {
    return this.db.asUser(userId, async (tx) => {
      const a = await this.access(tx, ws);
      if (!a.manager) throw new WsError('FORBIDDEN');
      const cur = await this.readSettings(tx, ws);
      const next = { ...cur, ...p, tallyLedgers: { ...cur.tallyLedgers, ...(p.tallyLedgers ?? {}) } };
      await tx.query(
        `INSERT INTO workspace_insight_settings (workspace_id, trough_threshold_paise, slow_payer_days, tally_company, tally_ledgers, updated_at) VALUES ($1,$2,$3,$4,$5::jsonb, now())
         ON CONFLICT (workspace_id) DO UPDATE SET trough_threshold_paise = $2, slow_payer_days = $3, tally_company = $4, tally_ledgers = $5::jsonb, updated_at = now()`,
        [ws, next.troughThresholdPaise, next.slowPayerDays, next.tallyCompany, JSON.stringify(next.tallyLedgers)]);
      return next;
    }).catch(mapDbError);
  }

  // ---- home tiles (US-11.01) -----------------------------------------------------------------------------------

  async snapshot(userId: string, ws: string, today: string): Promise<SnapshotOut> {
    const base = await this.db.asUser(userId, async (tx) => {
      const a = await this.access(tx, ws);
      if (!a.manager) return null;
      const horizon = addDays(today, 30);
      const gigs = await tx.query<{ id: string; title: string; date: string; fee: string }>(
        `SELECT g.gig_id AS id, g.title, to_char(g.event_date, 'YYYY-MM-DD') AS date, COALESCE(f.gross_fee_paise, 0)::text AS fee FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id
         WHERE g.workspace_id = $1 AND g.status = 'CONFIRMED' AND g.event_date BETWEEN $2::date AND $3::date ORDER BY g.event_date, g.gig_id`, [ws, today, horizon]);
      const prev = await tx.query<{ t: string }>(
        `SELECT COALESCE(sum(f.gross_fee_paise), 0)::text AS t FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id
         WHERE g.workspace_id = $1 AND g.status IN ('CONFIRMED', 'COMPLETED') AND g.event_date BETWEEN $2::date AND $3::date`, [ws, addDays(today, -30), addDays(today, -1)]);
      const holds = await tx.query<{ id: string; title: string; date: string; status: string; fee: string; exp: string | null }>(
        `SELECT g.gig_id AS id, g.title, to_char(g.event_date, 'YYYY-MM-DD') AS date, g.status, COALESCE(f.gross_fee_paise, 0)::text AS fee,
                to_char(g.hold_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS exp
         FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id WHERE g.workspace_id = $1 AND g.status IN ('FIRST_HOLD', 'SECOND_HOLD') AND g.event_date >= $2::date
         ORDER BY g.hold_expires_at NULLS LAST, g.event_date, g.gig_id`, [ws, today]);
      const unb = await tx.query<{ t: string; c: number }>(
        `SELECT COALESCE(sum(amount_paise), 0)::text AS t, count(*)::int AS c FROM expenses WHERE workspace_id = $1 AND approval_status = 'APPROVED' AND billed_invoice_id IS NULL AND classification <> 'LANDED_COST'`, [ws]);
      const inv = await tx.query<InvRow>(`${INV} AND i.msme_eligible ORDER BY i.due_date, i.invoice_id`, [ws]);
      return { gigs: gigs.rows, prev: num(prev.rows[0]?.t), holds: holds.rows, unb: unb.rows[0]!, inv: inv.rows };
    }).catch(mapDbError);
    if (!base) return { asOf: today, money: false };

    let net = 0;
    for (const g of base.gigs) net += (await this.pnl(userId, g.id)).result.net;
    const gross = base.gigs.reduce((a, g) => a + num(g.fee), 0);
    const overdue = base.inv
      .map((r) => ({ r, st: overdueState(r.date, r.due, today), principal: owed(r) }))
      .filter((x) => x.st.state !== 'NOT_DUE' && x.principal > TOLERANCE)
      .map((x) => ({ invoiceId: x.r.id, number: x.r.number, client: x.r.client, daysOverdue: x.st.daysOverdue, principalPaise: x.principal, interestPaise: msmeInterest({ principal: x.principal, dueDate: x.r.due, asOf: today }).interest }));
    return {
      asOf: today,
      money: true,
      pipeline: {
        count: base.gigs.length, grossPaise: gross, netEstimatePaise: net, previousGrossPaise: base.prev, changePercent: pctChange(gross, base.prev),
        items: base.gigs.map((g) => ({ gigId: g.id, title: g.title, date: g.date, feePaise: num(g.fee) })),
      },
      holds: {
        count: base.holds.length, valuePaise: base.holds.reduce((a, h) => a + num(h.fee), 0), soonestExpiry: base.holds.find((h) => h.exp)?.exp ?? null,
        items: base.holds.map((h) => ({ gigId: h.id, title: h.title, date: h.date, status: h.status, feePaise: num(h.fee), expiresAt: h.exp })),
      },
      unbilled: { count: base.unb.c, totalPaise: num(base.unb.t) },
      overdue: { count: overdue.length, principalPaise: overdue.reduce((a, x) => a + x.principalPaise, 0), interestPaise: overdue.reduce((a, x) => a + x.interestPaise, 0), items: overdue },
    };
  }

  // ---- cash flow and yield (US-11.03) --------------------------------------------------------------------------

  async cashflow(userId: string, ws: string, today: string, thresholdOverride?: number) {
    const raw = await this.db.asUser(userId, async (tx) => {
      const a = await this.access(tx, ws);
      if (!a.manager) throw new WsError('FORBIDDEN');
      const settings = await this.readSettings(tx, ws);
      const pipeline = await tx.query<{ date: string; fee: string }>(
        `SELECT to_char(g.event_date, 'YYYY-MM-DD') AS date, COALESCE(f.gross_fee_paise, 0)::text AS fee FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id
         WHERE g.workspace_id = $1 AND g.status = 'CONFIRMED' AND g.event_date BETWEEN $2::date AND $3::date
           AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.gig_id = g.gig_id AND i.invoice_type NOT IN ('CREDIT_NOTE', 'DEBIT_NOTE') AND i.status <> 'CANCELLED')`, [ws, today, addDays(today, 90)]);
      const inv = await tx.query<InvRow>(`${INV}`, [ws]);
      const cash = await tx.query<{ date: string; paise: string }>(`SELECT to_char(received_on, 'YYYY-MM-DD') AS date, credit_paise::text AS paise FROM payments WHERE workspace_id = $1 AND received_on BETWEEN $2::date AND $3::date`, [ws, addDays(today, -90), today]);
      const done = await tx.query<{ id: string; category: string }>(`SELECT gig_id AS id, category FROM gigs WHERE workspace_id = $1 AND status IN ('COMPLETED', 'CONFIRMED') AND event_date BETWEEN $2::date AND $3::date ORDER BY event_date DESC LIMIT 200`, [ws, addDays(today, -365), today]);
      return { settings, pipeline: pipeline.rows, inv: inv.rows, cash: cash.rows, done: done.rows };
    }).catch(mapDbError);

    const open = raw.inv.map((r) => ({ r, left: owed(r) })).filter((x) => x.left > TOLERANCE);
    const horizons = [30, 60, 90].map((h) => {
      const end = addDays(today, h);
      const start = addDays(today, -h);
      const late = open.filter((x) => x.r.due < today);
      return {
        days: h,
        confirmedPipelinePaise: raw.pipeline.filter((g) => g.date <= end).reduce((a, g) => a + num(g.fee), 0),
        invoicedReceivablesPaise: open.filter((x) => x.r.due <= end).reduce((a, x) => a + x.left, 0),
        overdueOver15Paise: late.filter((x) => overdueState(x.r.date, x.r.due, today).daysOverdue > 15).reduce((a, x) => a + x.left, 0),
        overdueMsmeBreachPaise: late.filter((x) => overdueState(x.r.date, x.r.due, today).state === 'MSME_BREACH').reduce((a, x) => a + x.left, 0),
        realizedCashPaise: raw.cash.filter((p) => p.date >= start && p.date <= today).reduce((a, p) => a + num(p.paise), 0),
      };
    });

    const byCat = new Map<string, { gigs: number; grossPaise: number; netPaise: number }>();
    for (const g of raw.done) {
      const p = await this.pnl(userId, g.id);
      const c = byCat.get(g.category) ?? { gigs: 0, grossPaise: 0, netPaise: 0 };
      c.gigs++;
      c.grossPaise += p.grossFeePaise;
      c.netPaise += p.result.net;
      byCat.set(g.category, c);
    }
    const yieldByCategory = [...byCat.entries()].map(([category, c]) => ({ category, ...c, netPerGigPaise: Math.round(c.netPaise / c.gigs), marginPercent: c.grossPaise ? Math.round((c.netPaise / c.grossPaise) * 1000) / 10 : 0 })).sort((a, b) => b.netPaise - a.netPaise);

    const threshold = thresholdOverride ?? raw.settings.troughThresholdPaise;
    const items = [
      ...open.map((x) => ({ date: x.r.due < today ? today : x.r.due, paise: x.left })),
      ...raw.pipeline.map((g) => ({ date: g.date, paise: num(g.fee) })),
    ];
    const weeks: Week[] = weeklyInflow(items, today, 13, threshold);
    return { asOf: today, horizons, yieldByCategory, weeks, thresholdPaise: threshold };
  }

  // ---- payment speed (US-11.04) --------------------------------------------------------------------------------

  async clientSpeed(userId: string, ws: string): Promise<{ clients: { clientId: string; name: string; avgDays: number | null; paidInvoices: number }[]; thresholdDays: number }> {
    return this.db.asUser(userId, async (tx) => {
      const a = await this.access(tx, ws);
      if (!a.manager) throw new WsError('FORBIDDEN');
      const s = await this.readSettings(tx, ws);
      const r = await tx.query<{ id: string; name: string; avg: string | null; n: number }>(
        `SELECT c.client_id AS id, c.entity_name AS name, avg(x.d)::text AS avg, count(x.d)::int AS n
         FROM clients_promoters c LEFT JOIN (
           SELECT i.client_id, (max(p.received_on) - i.invoice_date) AS d FROM invoices i JOIN payments p ON p.invoice_id = i.invoice_id
           WHERE i.workspace_id = $1 AND i.status = 'PAID' AND i.invoice_type NOT IN ('CREDIT_NOTE', 'DEBIT_NOTE') GROUP BY i.invoice_id, i.client_id, i.invoice_date) x ON x.client_id = c.client_id
         WHERE c.workspace_id = $1 GROUP BY c.client_id, c.entity_name ORDER BY c.entity_name`, [ws]);
      return { thresholdDays: s.slowPayerDays, clients: r.rows.map((x) => ({ clientId: x.id, name: x.name, avgDays: x.avg === null ? null : Math.round(Number(x.avg)), paidInvoices: x.n })) };
    }).catch(mapDbError);
  }

  /** The prompt shown when an inquiry is made for a client who pays slowly. */
  async advancePrompt(userId: string, gigId: string): Promise<{ show: boolean; text: string | null; avgDays: number | null }> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ ws: string; client: string | null }>(`SELECT workspace_id AS ws, client_id AS client FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows[0]) throw new WsError('NOT_FOUND');
      const a = await this.access(tx, g.rows[0].ws);
      if (!a.manager) throw new WsError('FORBIDDEN');
      if (!g.rows[0].client) return { show: false, text: null, avgDays: null };
      const s = await this.readSettings(tx, g.rows[0].ws);
      const r = await tx.query<{ avg: string | null }>(
        `SELECT avg(d)::text AS avg FROM (SELECT (max(p.received_on) - i.invoice_date) AS d FROM invoices i JOIN payments p ON p.invoice_id = i.invoice_id
          WHERE i.client_id = $1 AND i.status = 'PAID' AND i.invoice_type NOT IN ('CREDIT_NOTE', 'DEBIT_NOTE') GROUP BY i.invoice_id, i.invoice_date) x`, [g.rows[0].client]);
      const avg = r.rows[0]?.avg == null ? null : Math.round(Number(r.rows[0].avg));
      return { ...advancePrompt(avg, s.slowPayerDays), avgDays: avg };
    }).catch(mapDbError);
  }

  // ---- schedule load (US-11.05) --------------------------------------------------------------------------------

  /** Days the person is on a show (their gigs, held or confirmed) between two dates. */
  private async showDays(tx: Db, userId: string, from: string, to: string, extra?: string): Promise<string[]> {
    const r = await tx.query<{ d: string }>(
      `SELECT DISTINCT to_char(g.event_date, 'YYYY-MM-DD') AS d FROM gigs g
       WHERE g.event_date BETWEEN $2::date AND $3::date AND g.status IN ('FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED')
         AND (EXISTS (SELECT 1 FROM gig_lineup_splits s WHERE s.gig_id = g.gig_id AND s.user_id = $1 AND s.offer_status NOT IN ('DECLINED', 'SUB_CASCADED'))
              OR EXISTS (SELECT 1 FROM workspaces w WHERE w.workspace_id = g.workspace_id AND w.type = 'SOLO' AND app.can_manage(w.workspace_id)))
       ORDER BY 1`, [userId, from, to]);
    return [...r.rows.map((x) => x.d), ...(extra ? [extra] : [])];
  }

  /** Stretches of more than five show days in a row, across everything the person works on. */
  async scheduleLoad(userId: string, from: string, to: string): Promise<LoadSpan[]> {
    return this.db.asUser(userId, async (tx) => loadSpans(await this.showDays(tx, userId, addDays(from, -10), addDays(to, 10)))
      .filter((s) => s.to >= from && s.from <= to)).catch(mapDbError);
  }

  /** The warning to show before holding or confirming this gig: the stretch it falls in, counting the gig itself. */
  async loadWarning(userId: string, gigId: string): Promise<LoadSpan | null> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ d: string }>(`SELECT to_char(event_date, 'YYYY-MM-DD') AS d FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows[0]) throw new WsError('NOT_FOUND');
      const d = g.rows[0].d;
      const days = await this.showDays(tx, userId, addDays(d, -10), addDays(d, 10), d);
      return loadSpans(days).find((s) => s.from <= d && d <= s.to) ?? null;
    }).catch(mapDbError);
  }

  // ---- Tally export (US-11.06) ---------------------------------------------------------------------------------

  private async vouchers(userId: string, ws: string, from: string, to: string): Promise<{ vouchers: TallyVoucher[]; ledgers: LedgerMap; company: string; parties: Set<string> }> {
    return this.db.asUser(userId, async (tx) => {
      const a = await this.access(tx, ws);
      if (!a.manager && !a.ca) throw new WsError('FORBIDDEN');
      const s = await this.readSettings(tx, ws);
      const L: LedgerMap = { ...DEFAULT_LEDGERS, ...s.tallyLedgers, expense: { ...DEFAULT_LEDGERS.expense, ...(s.tallyLedgers.expense ?? {}) } };
      const name = (await tx.query<{ n: string }>(`SELECT COALESCE((SELECT legal_name FROM workspace_tax_profiles WHERE workspace_id = $1), (SELECT name FROM workspaces WHERE workspace_id = $1)) AS n`, [ws])).rows[0]?.n ?? 'StageLedger';
      const parties = new Set<string>();
      const out: TallyVoucher[] = [];

      const inv = await tx.query<{ number: string; type: string; date: string; client: string; taxable: string; cgst: string; sgst: string; igst: string; pure: string; gross: string }>(
        `SELECT i.invoice_number AS number, i.invoice_type AS type, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, c.entity_name AS client, i.taxable_paise::text AS taxable, i.cgst_paise::text AS cgst,
                i.sgst_paise::text AS sgst, i.igst_paise::text AS igst, i.pure_agent_paise::text AS pure, i.gross_total_paise::text AS gross
         FROM invoices i JOIN clients_promoters c ON c.client_id = i.client_id WHERE i.workspace_id = $1 AND i.status IN ('ISSUED', 'PARTIALLY_PAID', 'PAID') AND i.invoice_date BETWEEN $2::date AND $3::date
         ORDER BY i.invoice_date, i.invoice_number`, [ws, from, to]);
      for (const i of inv.rows) {
        parties.add(i.client);
        const credit = i.type === 'CREDIT_NOTE';
        const mk = (ledger: string, v: string) => (num(v) ? [{ ledger, paise: num(v), debit: credit }] : []);
        out.push({
          type: credit ? 'Credit Note' : 'Sales', date: i.date, number: i.number, narration: `${credit ? 'Credit note' : 'Invoice'} ${i.number}`,
          entries: [{ ledger: i.client, paise: num(i.gross), debit: !credit }, ...mk(credit ? L.salesReturns : L.sales, i.taxable), ...mk(L.pureAgent, i.pure), ...mk(L.outputCgst, i.cgst), ...mk(L.outputSgst, i.sgst), ...mk(L.outputIgst, i.igst)],
        });
      }
      const pay = await tx.query<{ n: string; date: string; client: string; credit: string; tds: string; utr: string | null; id: string }>(
        `SELECT i.invoice_number AS n, to_char(p.received_on, 'YYYY-MM-DD') AS date, c.entity_name AS client, p.credit_paise::text AS credit, p.tds_paise::text AS tds, p.utr, p.payment_id AS id
         FROM payments p JOIN invoices i ON i.invoice_id = p.invoice_id JOIN clients_promoters c ON c.client_id = i.client_id
         WHERE p.workspace_id = $1 AND p.received_on BETWEEN $2::date AND $3::date ORDER BY p.received_on, p.created_at, p.payment_id`, [ws, from, to]);
      for (const p of pay.rows) {
        parties.add(p.client);
        out.push({
          type: 'Receipt', date: p.date, number: `RCPT-${p.id.slice(0, 8)}`, narration: `Payment for ${p.n}${p.utr ? `, UTR ${p.utr}` : ''}`,
          entries: [{ ledger: L.bank, paise: num(p.credit), debit: true }, ...(num(p.tds) ? [{ ledger: L.tdsReceivable, paise: num(p.tds), debit: true }] : []), { ledger: p.client, paise: num(p.credit) + num(p.tds), debit: false }],
        });
      }
      const exp = await tx.query<{ id: string; date: string; cat: string; merchant: string | null; amount: string }>(
        `SELECT expense_id AS id, to_char(COALESCE(expense_date, created_at::date), 'YYYY-MM-DD') AS date, category AS cat, merchant, amount_paise::text AS amount FROM expenses
         WHERE workspace_id = $1 AND approval_status = 'APPROVED' AND COALESCE(expense_date, created_at::date) BETWEEN $2::date AND $3::date ORDER BY 2, expense_id`, [ws, from, to]);
      for (const e of exp.rows) {
        out.push({
          type: 'Payment', date: e.date, number: `EXP-${e.id.slice(0, 8)}`, narration: `${e.cat.replace(/_/g, ' ').toLowerCase()}${e.merchant ? `: ${e.merchant}` : ''}`,
          entries: [{ ledger: L.expense[e.cat] ?? L.expenseDefault, paise: num(e.amount), debit: true }, { ledger: L.cash, paise: num(e.amount), debit: false }],
        });
      }
      return { vouchers: out.map((v) => balanceVoucher(v, L.roundOff)), ledgers: L, company: s.tallyCompany ?? name, parties };
    }).catch(mapDbError);
  }

  async tally(userId: string, ws: string, from: string, to: string): Promise<{ xml: string; vouchers: number }> {
    const v = await this.vouchers(userId, ws, from, to);
    return { xml: tallyXml(v.company, v.vouchers, v.ledgers, v.parties), vouchers: v.vouchers.length };
  }

  async tallyTrialBalance(userId: string, ws: string, from: string, to: string): Promise<{ rows: TrialBalanceRow[]; debitPaise: number; creditPaise: number }> {
    const v = await this.vouchers(userId, ws, from, to);
    const rows = trialBalance(v.vouchers, v.ledgers.roundOff);
    return { rows, debitPaise: rows.reduce((a, r) => a + r.debit, 0), creditPaise: rows.reduce((a, r) => a + r.credit, 0) };
  }
}
