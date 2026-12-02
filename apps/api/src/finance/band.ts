import { buildUpiUri, computeSplit, formatDateIN, isValidVpa, payoutStatus, type PayoutStatus, type SplitMode } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import type { PnlOut } from './repo.js';

const num = (v: string | number | null | undefined) => Number(v ?? 0);
type Pnl = (userId: string, gigId: string) => Promise<PnlOut>;

export interface BandRule { mode: SplitMode; fundBps: number; scope: 'GIG' | 'WORKSPACE' | 'DEFAULT' }
export interface BandMember { userId: string; name: string | null; role: string; shareBps: number; upiVpa: string | null }
export interface PayoutPayment { amountPaise: number; utr: string; paidOn: string }
export interface PayoutLine {
  lineId: string; userId: string; name: string | null; roleLabel: string; amountPaise: number; paidPaise: number; remainingPaise: number; status: PayoutStatus;
  /** Managers only: opens the member's UPI app with the exact amount (US-06.07). The app never moves money itself. */
  upiLink?: string | null; payments?: PayoutPayment[];
}
export interface GigPayouts {
  eligible: boolean; reason: string | null;
  run: { mode: SplitMode; fundBps: number; poolPaise: number; fundPaise: number; shortfallPaise: number } | null;
  lines: PayoutLine[];
}
export interface MyPayout { lineId: string; gigId: string; title: string; date: string; roleLabel: string; amountPaise: number; paidPaise: number; status: PayoutStatus; payments: PayoutPayment[] }

/** What the member is told when a payment is recorded for them. */
export interface PaidInfo { title: string; date: string; amountPaise: number; utr: string; settled: boolean }

const MODES: SplitMode[] = ['EQUAL', 'FIXED_FEE', 'PERCENT_AFTER_FUND'];

export class BandService {
  constructor(private readonly db: Db, private readonly pnl: Pnl, private readonly onPaid?: (userId: string, info: PaidInfo) => Promise<unknown>) {}

  private async access(tx: Db, ws: string): Promise<{ m: boolean; ca: boolean }> {
    const r = await tx.query<{ m: boolean; ca: boolean; mem: boolean }>(`SELECT app.can_manage($1) AS m, app.is_ca($1) AS ca, app.is_member($1) AS mem`, [ws]);
    const x = r.rows[0];
    if (!x || !(x.m || x.ca || x.mem)) throw new WsError('FORBIDDEN');
    return { m: x.m, ca: x.ca };
  }
  private async manager(tx: Db, ws: string): Promise<void> {
    if (!(await this.access(tx, ws)).m) throw new WsError('FORBIDDEN');
  }

  // ---- rules and members -------------------------------------------------------------------------------------

  async rule(userId: string, ws: string, gigId?: string): Promise<BandRule> {
    return this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws);
      return this.effectiveRule(tx, ws, gigId);
    }).catch(mapDbError);
  }

  private async effectiveRule(tx: Db, ws: string, gigId?: string): Promise<BandRule> {
    if (gigId) {
      const g = await tx.query<{ mode: SplitMode; f: number }>(`SELECT mode, fund_bps AS f FROM band_split_rules WHERE gig_id = $1`, [gigId]);
      if (g.rows[0]) return { mode: g.rows[0].mode, fundBps: g.rows[0].f, scope: 'GIG' };
    }
    const w = await tx.query<{ mode: SplitMode; f: number }>(`SELECT mode, fund_bps AS f FROM band_split_rules WHERE workspace_id = $1 AND gig_id IS NULL`, [ws]);
    if (w.rows[0]) return { mode: w.rows[0].mode, fundBps: w.rows[0].f, scope: 'WORKSPACE' };
    return { mode: 'EQUAL', fundBps: 0, scope: 'DEFAULT' };
  }

  async saveRule(userId: string, ws: string, p: { gigId?: string | null; mode: SplitMode; fundBps: number }): Promise<BandRule> {
    if (!MODES.includes(p.mode)) throw new WsError('INVALID', 'Pick equal, fixed fee or percentage');
    if (!Number.isInteger(p.fundBps) || p.fundBps < 0 || p.fundBps > 10_000) throw new WsError('INVALID', 'The band fund must be between 0% and 100%');
    return this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws);
      if (p.gigId) {
        const g = await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1 AND workspace_id = $2`, [p.gigId, ws]);
        if (!g.rows.length) throw new WsError('NOT_FOUND');
        const done = await tx.query(`SELECT 1 FROM band_payout_runs WHERE gig_id = $1`, [p.gigId]);
        if (done.rows.length) throw new WsError('INVALID', 'The payouts for this gig are already worked out');
      }
      const upd = p.gigId
        ? await tx.query(`UPDATE band_split_rules SET mode = $2, fund_bps = $3, updated_at = now() WHERE gig_id = $1 RETURNING rule_id`, [p.gigId, p.mode, p.fundBps])
        : await tx.query(`UPDATE band_split_rules SET mode = $2, fund_bps = $3, updated_at = now() WHERE workspace_id = $1 AND gig_id IS NULL RETURNING rule_id`, [ws, p.mode, p.fundBps]);
      if (!upd.rows.length) await tx.query(`INSERT INTO band_split_rules (workspace_id, gig_id, mode, fund_bps) VALUES ($1,$2,$3,$4)`, [ws, p.gigId ?? null, p.mode, p.fundBps]);
      return this.effectiveRule(tx, ws, p.gigId ?? undefined);
    }).catch(mapDbError);
  }

  async members(userId: string, ws: string): Promise<BandMember[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws);
      const r = await tx.query<{ id: string; name: string | null; role: string; s: number | null; v: string | null }>(
        `SELECT d.user_id AS id, COALESCE(d.stage_name, d.legal_name) AS name, d.role, b.share_bps AS s, b.upi_vpa AS v
         FROM member_directory d LEFT JOIN band_members b ON b.workspace_id = d.workspace_id AND b.user_id = d.user_id
         WHERE d.workspace_id = $1 AND d.role <> 'ROLE_CA_READONLY' ORDER BY COALESCE(d.stage_name, d.legal_name), d.user_id`, [ws]);
      return r.rows.map((x) => ({ userId: x.id, name: x.name, role: x.role, shareBps: x.s ?? 0, upiVpa: x.v }));
    }).catch(mapDbError);
  }

  async saveMember(userId: string, ws: string, member: string, p: { shareBps?: number; upiVpa?: string | null }): Promise<BandMember[]> {
    if (p.shareBps !== undefined && (!Number.isInteger(p.shareBps) || p.shareBps < 0 || p.shareBps > 10_000)) throw new WsError('INVALID', 'A share must be between 0% and 100%');
    if (p.upiVpa && !isValidVpa(p.upiVpa)) throw new WsError('INVALID', 'That does not look like a UPI address');
    await this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws);
      const m = await tx.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND role <> 'ROLE_CA_READONLY'`, [ws, member]);
      if (!m.rows.length) throw new WsError('NOT_FOUND');
      await tx.query(
        `INSERT INTO band_members (workspace_id, user_id, share_bps, upi_vpa) VALUES ($1,$2,COALESCE($3,0),$4)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET share_bps = COALESCE($3, band_members.share_bps), upi_vpa = CASE WHEN $5 THEN $4 ELSE band_members.upi_vpa END`,
        [ws, member, p.shareBps ?? null, p.upiVpa ?? null, p.upiVpa !== undefined],
      );
    }).catch(mapDbError);
    return this.members(userId, ws);
  }

  // ---- gig payouts ---------------------------------------------------------------------------------------------

  async forGig(userId: string, gigId: string): Promise<GigPayouts> {
    const info = await this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ ws: string; title: string; date: string; m: boolean }>(`SELECT workspace_id AS ws, title, to_char(event_date, 'YYYY-MM-DD') AS date, app.can_manage(workspace_id) AS m FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows[0]) throw new WsError('NOT_FOUND');
      const run = await tx.query(`SELECT 1 FROM band_payout_runs WHERE gig_id = $1`, [gigId]);
      return { ...g.rows[0], hasRun: run.rows.length > 0 };
    }).catch(mapDbError);

    let reason: string | null = null;
    if (info.m && !info.hasRun) {
      const pnl = await this.pnl(userId, gigId).catch(() => null);
      reason = await this.db.asUser(userId, (tx) => this.generate(tx, info.ws, gigId, pnl ? pnl.result.net + pnl.crewPayoutsPaise : null)).catch(mapDbError);
    }
    return this.db.asUser(userId, async (tx) => {
      const run = await tx.query<{ mode: SplitMode; f: number; pool: string; fund: string; short: string }>(`SELECT mode, fund_bps AS f, pool_paise::text AS pool, fund_paise::text AS fund, shortfall_paise::text AS short FROM band_payout_runs WHERE gig_id = $1`, [gigId]);
      const lines = await this.lines(tx, `l.gig_id = $1`, [gigId], info.m, `${info.title} ${formatDateIN(info.date)}`);
      const r = run.rows[0];
      return {
        eligible: Boolean(r), reason: r ? null : reason,
        run: info.m && r ? { mode: r.mode, fundBps: r.f, poolPaise: num(r.pool), fundPaise: num(r.fund), shortfallPaise: num(r.short) } : null,
        lines,
      };
    }).catch(mapDbError);
  }

  /** Works the payouts out once every client invoice for the gig is paid (US-06.06 AC-2). Returns why not, if it cannot. */
  private async generate(tx: Db, ws: string, gigId: string, poolPaise: number | null): Promise<string | null> {
    const inv = await tx.query<{ open: number; paid: number }>(
      `SELECT count(*) FILTER (WHERE status IN ('DRAFT', 'ISSUED', 'PARTIALLY_PAID'))::int AS open, count(*) FILTER (WHERE status = 'PAID')::int AS paid
       FROM invoices WHERE gig_id = $1 AND invoice_type NOT IN ('CREDIT_NOTE', 'DEBIT_NOTE')`, [gigId]);
    const i = inv.rows[0] as { open: number; paid: number };
    if (i.paid === 0 || i.open > 0) return i.paid === 0 ? 'The payouts are worked out once the client has paid the invoice' : 'Some invoices for this gig are not paid yet';
    if (poolPaise === null) return 'Could not work out the money for this gig';
    const lineup = await tx.query<{ user: string; role: string; payout: string }>(`SELECT user_id AS "user", role_label AS role, payout_paise::text AS payout FROM gig_lineup_splits WHERE gig_id = $1 AND offer_status = 'ACCEPTED' ORDER BY role_label, user_id`, [gigId]);
    if (!lineup.rows.length) return 'Nobody has accepted a place on this gig yet';
    const rule = await this.effectiveRule(tx, ws, gigId);
    const shares = await tx.query<{ user: string; s: number }>(`SELECT user_id AS "user", share_bps AS s FROM band_members WHERE workspace_id = $1`, [ws]);
    const share = new Map(shares.rows.map((x) => [x.user, x.s]));
    let result;
    try {
      result = computeSplit({
        mode: rule.mode, poolPaise: Math.max(0, poolPaise), fundBps: rule.fundBps,
        members: lineup.rows.map((x, n) => ({ id: String(n), shareBps: share.get(x.user) ?? 0, fixedPaise: num(x.payout) })),
      });
    } catch (e) {
      return e instanceof RangeError ? 'Set each member’s share so they add up to 100% or less' : 'Could not work out the split';
    }
    await tx.query(`INSERT INTO band_payout_runs (gig_id, workspace_id, mode, fund_bps, pool_paise, fund_paise, shortfall_paise) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [gigId, ws, rule.mode, rule.fundBps, Math.max(0, poolPaise), result.fundPaise, result.shortfallPaise]);
    for (const l of result.lines) {
      const m = lineup.rows[Number(l.id)] as { user: string; role: string };
      await tx.query(`INSERT INTO band_payout_lines (workspace_id, gig_id, user_id, role_label, amount_paise) VALUES ($1,$2,$3,$4,$5)`, [ws, gigId, m.user, m.role, l.amountPaise]);
    }
    return null;
  }

  private async lines(tx: Db, where: string, params: unknown[], manager: boolean, note: string): Promise<PayoutLine[]> {
    const r = await tx.query<{ id: string; user: string; name: string | null; role: string; amt: string; paid: string; vpa: string | null }>(
      `SELECT l.line_id AS id, l.user_id AS "user", (SELECT COALESCE(d.stage_name, d.legal_name) FROM member_directory d WHERE d.workspace_id = l.workspace_id AND d.user_id = l.user_id) AS name,
              l.role_label AS role, l.amount_paise::text AS amt, l.paid_paise::text AS paid, b.upi_vpa AS vpa
       FROM band_payout_lines l LEFT JOIN band_members b ON b.workspace_id = l.workspace_id AND b.user_id = l.user_id
       WHERE ${where} ORDER BY l.seq`, params);
    const out: PayoutLine[] = [];
    for (const x of r.rows) {
      const amount = num(x.amt);
      const paid = num(x.paid);
      const remaining = Math.max(0, amount - paid);
      const line: PayoutLine = { lineId: x.id, userId: x.user, name: x.name, roleLabel: x.role, amountPaise: amount, paidPaise: paid, remainingPaise: remaining, status: payoutStatus(amount, paid) };
      if (manager) {
        line.upiLink = remaining > 0 && x.vpa && isValidVpa(x.vpa) ? buildUpiUri({ vpa: x.vpa, payeeName: x.name ?? 'Bandmate', amount: remaining, note }) : null;
        const p = await tx.query<{ a: string; u: string; d: string }>(`SELECT amount_paise::text AS a, utr AS u, to_char(paid_on, 'YYYY-MM-DD') AS d FROM band_payments WHERE line_id = $1 ORDER BY seq`, [x.id]);
        line.payments = p.rows.map((q) => ({ amountPaise: num(q.a), utr: q.u, paidOn: q.d }));
      }
      out.push(line);
    }
    return out;
  }

  /** Records money the manager sent from their own UPI app. The UTR is the proof (US-06.07 AC-2). */
  async pay(userId: string, lineId: string, p: { amountPaise?: number; utr: string; paidOn: string }): Promise<PayoutLine> {
    const utr = p.utr.trim();
    if (utr.length < 6) throw new WsError('INVALID', 'Enter the UTR from your payment app');
    let tell: { member: string; info: PaidInfo } | null = null;
    const result = await this.db.asUser(userId, async (tx) => {
      const l = await tx.query<{ ws: string; gig: string; user: string; amt: string; paid: string }>(`SELECT workspace_id AS ws, gig_id AS gig, user_id AS "user", amount_paise::text AS amt, paid_paise::text AS paid FROM band_payout_lines WHERE line_id = $1`, [lineId]);
      const row = l.rows[0];
      if (!row) throw new WsError('NOT_FOUND');
      await this.manager(tx, row.ws);
      const remaining = num(row.amt) - num(row.paid);
      const amount = p.amountPaise ?? remaining;
      if (!Number.isInteger(amount) || amount <= 0) throw new WsError('INVALID', 'Enter the amount you paid');
      if (amount > remaining) throw new WsError('INVALID', 'That is more than is owed on this line');
      try {
        await tx.query(`INSERT INTO band_payments (line_id, workspace_id, user_id, amount_paise, utr, paid_on, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [lineId, row.ws, row.user, amount, utr, p.paidOn, userId]);
      } catch (e) {
        if (/band_payments_utr_once/.test((e as Error).message)) throw new WsError('DUPLICATE', 'That UTR is already recorded');
        throw e;
      }
      const paid = num(row.paid) + amount;
      const status = payoutStatus(num(row.amt), paid);
      await tx.query(`UPDATE band_payout_lines SET paid_paise = $2, status = $3 WHERE line_id = $1`, [lineId, paid, status]);
      await tx.query(`UPDATE gig_lineup_splits s SET payout_status = $2, utr_reference = $3 FROM band_payout_lines l WHERE l.line_id = $1 AND s.gig_id = l.gig_id AND s.user_id = l.user_id AND s.role_label = l.role_label`, [lineId, status, utr]);
      const g = await tx.query<{ title: string; date: string }>(`SELECT title, to_char(event_date, 'YYYY-MM-DD') AS date FROM gigs WHERE gig_id = $1`, [row.gig]);
      const out = await this.lines(tx, `l.line_id = $1`, [lineId], true, `${g.rows[0]?.title ?? ''} ${formatDateIN(g.rows[0]?.date ?? '')}`);
      tell = { member: row.user, info: { title: g.rows[0]?.title ?? '', date: g.rows[0]?.date ?? '', amountPaise: amount, utr, settled: status === 'SETTLED' } };
      return out[0] as PayoutLine;
    }).catch(mapDbError);
    // Told only after the payment is saved. A failed message never undoes the record, and the member can always see it in the app.
    const t = tell as { member: string; info: PaidInfo } | null;
    if (t && t.member !== userId && this.onPaid) await this.onPaid(t.member, t.info).catch(() => undefined);
    return result;
  }

  /** What the signed-in member is owed and has been paid, with the UTRs. Their own lines only (US-00.06). */
  mine(userId: string): Promise<MyPayout[]> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ id: string; gig: string; title: string; date: string; role: string; amt: string; paid: string }>(
        `SELECT l.line_id AS id, l.gig_id AS gig, g.title, to_char(g.event_date, 'YYYY-MM-DD') AS date, l.role_label AS role, l.amount_paise::text AS amt, l.paid_paise::text AS paid
         FROM band_payout_lines l JOIN gigs g ON g.gig_id = l.gig_id WHERE l.user_id = $1 ORDER BY g.event_date DESC, l.seq DESC`, [userId]);
      const out: MyPayout[] = [];
      for (const x of r.rows) {
        const p = await tx.query<{ a: string; u: string; d: string }>(`SELECT amount_paise::text AS a, utr AS u, to_char(paid_on, 'YYYY-MM-DD') AS d FROM band_payments WHERE line_id = $1 ORDER BY seq`, [x.id]);
        out.push({ lineId: x.id, gigId: x.gig, title: x.title, date: x.date, roleLabel: x.role, amountPaise: num(x.amt), paidPaise: num(x.paid), status: payoutStatus(num(x.amt), num(x.paid)), payments: p.rows.map((q) => ({ amountPaise: num(q.a), utr: q.u, paidOn: q.d })) });
      }
      return out;
    }).catch(mapDbError);
  }

  /** The band fund so far: what each worked-out gig put aside. */
  fund(userId: string, ws: string): Promise<{ totalPaise: number; gigs: { gigId: string; title: string; date: string; fundPaise: number }[] }> {
    return this.db.asUser(userId, async (tx) => {
      const a = await this.access(tx, ws);
      if (!a.m && !a.ca) throw new WsError('FORBIDDEN');
      const r = await tx.query<{ gig: string; title: string; date: string; f: string }>(
        `SELECT r.gig_id AS gig, g.title, to_char(g.event_date, 'YYYY-MM-DD') AS date, r.fund_paise::text AS f FROM band_payout_runs r JOIN gigs g ON g.gig_id = r.gig_id WHERE r.workspace_id = $1 ORDER BY g.event_date DESC`, [ws]);
      const gigs = r.rows.map((x) => ({ gigId: x.gig, title: x.title, date: x.date, fundPaise: num(x.f) }));
      return { totalPaise: gigs.reduce((a2, g) => a2 + g.fundPaise, 0), gigs };
    }).catch(mapDbError);
  }
}
