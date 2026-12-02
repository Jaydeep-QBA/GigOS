import fontkit from '@pdf-lib/fontkit';
import {
  bucketExpenses, commissionLine, dealPnl, formatDateIN, formatINR, validateRule,
  type CommissionBase, type CommissionLine, type CommissionRole, type CommissionRule, type DealStructure, type ExpenseCategory, type ExpenseClassification, type SunsetStep,
} from '@stageledger/domain';
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import type { Db } from '../auth/users.js';
import { draw, loadFonts, wrap, type Face } from '../invoicing/pdf.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

const num = (v: string | number | null | undefined) => Number(v ?? 0);

export interface RuleOut extends CommissionRule { ruleId: string; gigId: string | null }
export interface RuleIn extends CommissionRule { gigId?: string | null }

interface RuleRow { rule_id: string; gig_id: string | null; payee_name: string; role: CommissionRole; bps: number; base: CommissionBase; categories: string[] | null; term_ends_on: string | null; sunset: SunsetStep[] }
const RULE_COLS = `rule_id, gig_id, payee_name, role, bps, base, categories, to_char(term_ends_on, 'YYYY-MM-DD') AS term_ends_on, sunset`;
const toRule = (r: RuleRow): RuleOut => ({ ruleId: r.rule_id, gigId: r.gig_id, payee: r.payee_name, role: r.role, bps: r.bps, base: r.base, categories: r.categories, termEndsOn: r.term_ends_on, sunset: r.sunset });
const plain = (r: RuleOut): CommissionRule => ({ payee: r.payee, role: r.role, bps: r.bps, base: r.base, categories: r.categories, termEndsOn: r.termEndsOn, sunset: r.sunset });

/** A gig's own rules replace the workspace defaults entirely (US-06.04 AC-2). */
async function rulesInForce(tx: Db, ws: string, gigId: string): Promise<CommissionRule[]> {
  const own = await tx.query<RuleRow>(`SELECT ${RULE_COLS} FROM commission_rules WHERE gig_id = $1 ORDER BY created_at, rule_id`, [gigId]);
  if (own.rows.length) return own.rows.map(toRule).map(plain);
  const def = await tx.query<RuleRow>(`SELECT ${RULE_COLS} FROM commission_rules WHERE workspace_id = $1 AND gig_id IS NULL ORDER BY created_at, rule_id`, [ws]);
  return def.rows.map(toRule).map(plain);
}

/** Called inside the status change when a gig is confirmed: freezes the rules in force onto the gig. */
export async function snapshotCommission(tx: Db, gigId: string): Promise<void> {
  const g = await tx.query<{ ws: string }>(`SELECT workspace_id AS ws FROM gigs WHERE gig_id = $1`, [gigId]);
  const ws = g.rows[0]?.ws;
  if (!ws) return;
  const rules = await rulesInForce(tx, ws, gigId);
  await tx.query(
    `INSERT INTO gig_financials (gig_id, workspace_id, commission_snapshot) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (gig_id) DO UPDATE SET commission_snapshot = EXCLUDED.commission_snapshot`,
    [gigId, ws, JSON.stringify(rules)],
  );
}

interface Computed { title: string; rulesFrom: 'SNAPSHOT' | 'CURRENT'; lines: CommissionLine[]; eventDate: string; workspaceId: string }

async function compute(tx: Db, gigId: string): Promise<Computed> {
  const g = await tx.query<{ ws: string; title: string; category: string; date: string; gross: string | null; structure: DealStructure | null; snap: CommissionRule[] | null }>(
    `SELECT g.workspace_id AS ws, g.title, g.category, to_char(g.event_date, 'YYYY-MM-DD') AS date, f.gross_fee_paise::text AS gross, f.deal_structure AS structure, f.commission_snapshot AS snap
     FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id WHERE g.gig_id = $1`,
    [gigId],
  );
  const row = g.rows[0];
  if (!row) throw new WsError('NOT_FOUND');
  const rules = row.snap ?? (await rulesInForce(tx, row.ws, gigId));
  const structure = row.structure ?? 'PLUS_TRAVEL';
  const ex = await tx.query<{ category: ExpenseCategory; classification: ExpenseClassification; amount: string }>(
    `SELECT category, classification, amount_paise::text AS amount FROM expenses WHERE gig_id = $1 AND approval_status = 'APPROVED'`, [gigId]);
  const b = bucketExpenses(ex.rows.map((x) => ({ category: x.category, classification: x.classification, amount: num(x.amount) })), structure);
  const gross = num(row.gross);
  const { travelCost } = dealPnl({ structure, grossFee: gross, travelStay: b.travelStay, baggageCab: b.baggageCab, otherCosts: b.other, crewPayouts: 0, commissionBps: 0, commissionBase: 'GROSS_FEE', travelReimbursedByClient: b.reimbursedByClient });
  const lines = rules.map((r) => commissionLine(r, { grossFee: gross, travelCost, category: row.category, eventDate: row.date }));
  return { title: row.title, rulesFrom: row.snap ? 'SNAPSHOT' : 'CURRENT', lines, eventDate: row.date, workspaceId: row.ws };
}

/** Called inside the status change when a gig is completed: the commission lines that feed the P&L and the statements. */
export async function storeCommissionLines(tx: Db, gigId: string): Promise<CommissionLine[]> {
  const c = await compute(tx, gigId);
  await tx.query(`DELETE FROM commission_lines WHERE gig_id = $1`, [gigId]);
  let i = 0;
  for (const l of c.lines) {
    await tx.query(
      `INSERT INTO commission_lines (workspace_id, gig_id, rule_index, payee_name, role, base, base_paise, rate_bps, amount_paise, tier, event_date, gig_title) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [c.workspaceId, gigId, i++, l.payee, l.role, l.base, l.basePaise, l.rateBps, l.amountPaise, l.tier, c.eventDate, c.title],
    );
  }
  return c.lines;
}

export interface StatementRow { gigId: string; title: string; date: string; payee: string; role: string; base: string; basePaise: number; rateBps: number; amountPaise: number; tier: string }
export interface Statement { from: string; to: string; payee: string | null; rows: StatementRow[]; totalsByPayee: { payee: string; amountPaise: number }[]; totalPaise: number }

export class CommissionService {
  constructor(private readonly db: Db) {}

  private async manager(tx: Db, ws: string, allowCa = false): Promise<void> {
    const r = await tx.query<{ m: boolean; ca: boolean }>(`SELECT app.can_manage($1) AS m, app.is_ca($1) AS ca`, [ws]);
    if (!r.rows[0] || !(r.rows[0].m || (allowCa && r.rows[0].ca))) throw new WsError('FORBIDDEN');
  }

  rules(userId: string, ws: string, gigId?: string): Promise<RuleOut[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws, true);
      const r = await tx.query<RuleRow>(
        gigId ? `SELECT ${RULE_COLS} FROM commission_rules WHERE workspace_id = $1 AND gig_id = $2 ORDER BY created_at, rule_id` : `SELECT ${RULE_COLS} FROM commission_rules WHERE workspace_id = $1 AND gig_id IS NULL ORDER BY created_at, rule_id`,
        gigId ? [ws, gigId] : [ws],
      );
      return r.rows.map(toRule);
    }).catch(mapDbError);
  }

  addRule(userId: string, ws: string, p: RuleIn): Promise<RuleOut> {
    const bad = validateRule(p);
    if (bad) throw new WsError('INVALID', bad);
    return this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws);
      if (p.gigId) {
        const g = await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1 AND workspace_id = $2`, [p.gigId, ws]);
        if (!g.rows.length) throw new WsError('NOT_FOUND');
        const locked = await tx.query(`SELECT 1 FROM gig_financials WHERE gig_id = $1 AND commission_snapshot IS NOT NULL`, [p.gigId]);
        if (locked.rows.length) throw new WsError('INVALID', 'This gig is confirmed, so its commission is fixed. Cancel and re-confirm it to change the rule.');
      }
      const r = await tx.query<RuleRow>(
        `INSERT INTO commission_rules (workspace_id, gig_id, payee_name, role, bps, base, categories, term_ends_on, sunset, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING ${RULE_COLS}`,
        [ws, p.gigId ?? null, p.payee.trim(), p.role, p.bps, p.base, p.categories, p.termEndsOn, JSON.stringify(p.sunset), userId],
      );
      return toRule(r.rows[0] as RuleRow);
    }).catch(mapDbError);
  }

  removeRule(userId: string, ws: string, ruleId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws);
      const r = await tx.query(`DELETE FROM commission_rules WHERE rule_id = $1 AND workspace_id = $2 RETURNING rule_id`, [ruleId, ws]);
      if (!r.rows.length) throw new WsError('NOT_FOUND');
    }).catch(mapDbError);
  }

  /** The lines for one gig: the stored ones once it is completed, otherwise a preview from the rules that will apply. */
  forGig(userId: string, gigId: string): Promise<{ stored: boolean; rulesFrom: string; lines: CommissionLine[]; totalPaise: number }> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ ws: string }>(`SELECT workspace_id AS ws FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows[0]) throw new WsError('NOT_FOUND');
      await this.manager(tx, g.rows[0].ws, true);
      const s = await tx.query<{ payee_name: string; role: CommissionRole; base: CommissionBase; base_paise: string; rate_bps: number; amount_paise: string; tier: string }>(
        `SELECT payee_name, role, base, base_paise::text, rate_bps, amount_paise::text, tier FROM commission_lines WHERE gig_id = $1 ORDER BY rule_index`, [gigId]);
      if (s.rows.length) {
        const lines = s.rows.map((x) => ({ payee: x.payee_name, role: x.role, base: x.base, basePaise: num(x.base_paise), rateBps: x.rate_bps, amountPaise: num(x.amount_paise), tier: x.tier, applies: x.rate_bps > 0 }));
        return { stored: true, rulesFrom: 'SNAPSHOT', lines, totalPaise: lines.reduce((a, l) => a + l.amountPaise, 0) };
      }
      const c = await compute(tx, gigId);
      return { stored: false, rulesFrom: c.rulesFrom, lines: c.lines, totalPaise: c.lines.reduce((a, l) => a + l.amountPaise, 0) };
    }).catch(mapDbError);
  }

  /** Recalculate after a late expense approval or a fee change. Only for completed gigs. */
  recalculate(userId: string, gigId: string): Promise<{ lines: CommissionLine[] }> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ ws: string; status: string }>(`SELECT workspace_id AS ws, status FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows[0]) throw new WsError('NOT_FOUND');
      await this.manager(tx, g.rows[0].ws);
      if (g.rows[0].status !== 'COMPLETED') throw new WsError('INVALID', 'Commission is calculated once the gig is completed');
      return { lines: await storeCommissionLines(tx, gigId) };
    }).catch(mapDbError);
  }

  statement(userId: string, ws: string, from: string, to: string, payee?: string): Promise<Statement> {
    return this.db.asUser(userId, async (tx) => {
      await this.manager(tx, ws, true);
      const r = await tx.query<{ gig: string; title: string; date: string; payee: string; role: string; base: string; bp: string; rate: number; amt: string; tier: string }>(
        `SELECT l.gig_id AS gig, l.gig_title AS title, to_char(l.event_date, 'YYYY-MM-DD') AS date, l.payee_name AS payee, l.role, l.base, l.base_paise::text AS bp, l.rate_bps AS rate, l.amount_paise::text AS amt, l.tier
         FROM commission_lines l
         WHERE l.workspace_id = $1 AND l.event_date BETWEEN $2 AND $3 AND ($4::text IS NULL OR l.payee_name = $4)
         ORDER BY l.payee_name, l.event_date, l.seq`,
        [ws, from, to, payee ?? null],
      );
      const rows = r.rows.map((x) => ({ gigId: x.gig, title: x.title, date: x.date, payee: x.payee, role: x.role, base: x.base, basePaise: num(x.bp), rateBps: x.rate, amountPaise: num(x.amt), tier: x.tier }));
      const by = new Map<string, number>();
      for (const x of rows) by.set(x.payee, (by.get(x.payee) ?? 0) + x.amountPaise);
      return { from, to, payee: payee ?? null, rows, totalsByPayee: [...by].map(([p, a]) => ({ payee: p, amountPaise: a })), totalPaise: rows.reduce((a, x) => a + x.amountPaise, 0) };
    }).catch(mapDbError);
  }

  async statementCsv(userId: string, ws: string, from: string, to: string, payee?: string): Promise<string> {
    const s = await this.statement(userId, ws, from, to, payee);
    const cell = (v: unknown) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const head = ['Payee', 'Role', 'Gig', 'Date', 'Base', 'Base amount (INR)', 'Rate %', 'Commission (INR)', 'Sunset tier'];
    const rupees = (p: number) => `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;
    const body = s.rows.map((x) => [x.payee, x.role, x.title, x.date, x.base === 'GROSS_FEE' ? 'Gross fee' : 'Net after agreed expenses', rupees(x.basePaise), (x.rateBps / 100).toFixed(2), rupees(x.amountPaise), x.tier].map(cell).join(','));
    return [head.join(','), ...body].join('\n') + '\n';
  }

  async statementPdf(userId: string, ws: string, from: string, to: string, payee?: string): Promise<Uint8Array> {
    const s = await this.statement(userId, ws, from, to, payee);
    const name = await this.db.asUser(userId, async (tx) => (await tx.query<{ n: string }>(`SELECT name AS n FROM workspaces WHERE workspace_id = $1`, [ws])).rows[0]?.n ?? '');
    return renderStatementPdf(s, name);
  }
}

export async function renderStatementPdf(s: Statement, workspaceName: string): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Commission statement ${s.from} to ${s.to}`);
  pdf.setProducer('StageLedger');
  pdf.setCreationDate(new Date(`${s.to}T00:00:00Z`));
  pdf.setModificationDate(new Date(`${s.to}T00:00:00Z`));
  const reg: Face = { base: await pdf.embedFont(fx.latin, { subset: true }), rupee: await pdf.embedFont(fx.ext, { subset: true }) };
  const bold: Face = { base: await pdf.embedFont(fx.latinBold, { subset: true }), rupee: await pdf.embedFont(fx.extBold, { subset: true }) };
  const M = 50;
  const max = 595 - 2 * M;
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = pdf.addPage([595, 842]); y = 790; };
  const para = (face: Face, text: string, size: number, gap = 4, color = rgb(0.1, 0.1, 0.12), indent = 0) => {
    for (const line of wrap(face, text, size, max - indent)) {
      if (y < 60) newPage();
      draw(page, face, line, M + indent, y, size, color);
      y -= size + 3;
    }
    y -= gap;
  };
  newPage();
  para(bold, 'Commission statement', 16, 2);
  para(reg, `${workspaceName}. ${formatDateIN(s.from)} to ${formatDateIN(s.to)}${s.payee ? `. For ${s.payee}` : ''}`, 10, 12, rgb(0.4, 0.42, 0.47));
  let current = '';
  for (const r of s.rows) {
    if (r.payee !== current) {
      current = r.payee;
      para(bold, `${r.payee} (${r.role === 'BOOKING_AGENT' ? 'booking agent' : r.role === 'MANAGER' ? 'manager' : 'manager and agent'})`, 11, 4);
    }
    para(bold, `${formatDateIN(r.date)}  ${r.title}`, 10, 1, undefined, 8);
    para(reg, `${r.base === 'GROSS_FEE' ? 'Gross fee' : 'Net after agreed expenses'} ${formatINR(r.basePaise)} at ${(r.rateBps / 100).toFixed(2)}% = ${formatINR(r.amountPaise)}. ${r.tier}`, 9.5, 5, undefined, 8);
  }
  if (!s.rows.length) para(reg, 'No commission in this period.', 10);
  y -= 6;
  for (const t of s.totalsByPayee) para(bold, `${t.payee}: ${formatINR(t.amountPaise)}`, 10.5, 2);
  para(bold, `Total: ${formatINR(s.totalPaise)}`, 12, 6);
  return pdf.save();
}
