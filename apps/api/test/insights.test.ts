import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { SecretBox } from '../src/crypto/secretbox.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { FinanceRepo } from '../src/finance/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { InsightsService } from '../src/insights/service.js';
import { ClientRepo, TaxProfileRepo } from '../src/invoicing/profile.js';
import { InvoiceService } from '../src/invoicing/service.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const profile = { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01', upiVpa: 'kaveri@okhdfcbank' };
const day = (d: string) => Date.parse(`${d}T05:00:00Z`);

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    UPDATE workspaces SET plan = 'SOLO_PRO'; -- these tests add more gigs a month than the Free plan allows
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const profiles = new TaxProfileRepo(db, new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const finance = new FinanceRepo(db, store);
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => clock.t },
    finance: { finance, tokens, now: () => clock.t },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, store, profiles, () => new Date(clock.t)), tokens, now: () => clock.t },
    insights: { insights: new InsightsService(db, (u, gid) => finance.pnl(u, gid)), tokens, now: () => clock.t },
  });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  await call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
  const client = (await call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Percept Live', address: 'Lower Parel, Mumbai', gstin: g('27', 'AAACB8921K'), email: 'a@p.example', phone: '98200 01234' })).json().client.id as string;
  return { pg, call, clock, client };
}
type T = Awaited<ReturnType<typeof setup>>;

async function gig(t: T, o: { title: string; date: string; status?: string; fee?: number; category?: string; invoice?: string }) {
  const made = await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: o.title, eventDate: o.date, stateCode: '27', status: ['COMPLETED', 'INQUIRY'].includes(o.status ?? '') ? 'CONFIRMED' : (o.status ?? 'CONFIRMED'), grossFeePaise: (o.fee ?? 100_000) * 100, ...(o.category ? { category: o.category } : {}) });
  if (made.statusCode !== 201) throw new Error(`gig create ${made.statusCode} ${made.body}`);
  const id = made.json().gig.id as string;
  if (o.status === 'COMPLETED' || o.status === 'INQUIRY') await t.pg.query(`UPDATE gigs SET status = '${o.status}' WHERE gig_id = '${id}'`);
  await t.call('meera', 'PUT', `/gigs/${id}/client`, { clientId: t.client });
  if (o.invoice) {
    const r = await t.call('meera', 'POST', `/gigs/${id}/invoices`, { kind: 'FULL', invoiceDate: o.invoice, agreedCreditDays: 45, expenseIds: [] });
    expect(r.statusCode).toBe(201);
    return { id, inv: r.json().invoice as { id: string; number: string } };
  }
  return { id, inv: null as never };
}

describe('home tiles (US-11.01)', () => {
  it('adds up the next 30 days, the holds, the unbilled expenses and the overdue invoices, and agrees with the lists behind them', async () => {
    const t = await setup();
    t.clock.t = day('2027-02-20');
    await gig(t, { title: 'Overdue show', date: '2026-11-20', status: 'COMPLETED', fee: 125_000, invoice: '2026-11-30' });
    await gig(t, { title: 'Next week', date: '2027-02-27', fee: 80_000 });
    await gig(t, { title: 'Later', date: '2027-03-10', fee: 50_000 });
    await gig(t, { title: 'Too far', date: '2027-05-01', fee: 99_000 });
    await gig(t, { title: 'Hold one', date: '2027-03-05', status: 'FIRST_HOLD', fee: 30_000 });
    await gig(t, { title: 'Hold two', date: '2027-03-20', status: 'SECOND_HOLD', fee: 45_000 });
    await gig(t, { title: 'Last month', date: '2027-02-05', status: 'COMPLETED', fee: 100_000 });
    const s = (await t.call('meera', 'GET', `/workspaces/${WB}/snapshot`)).json();
    expect(s.money).toBe(true);
    expect(s.pipeline.count).toBe(2);
    expect(s.pipeline.grossPaise).toBe(13_000_000);
    expect(s.pipeline.items.reduce((a: number, x: { feePaise: number }) => a + x.feePaise, 0)).toBe(s.pipeline.grossPaise); // the tile agrees with its list to the paisa
    expect(s.pipeline.previousGrossPaise).toBe(10_000_000);
    expect(s.pipeline.changePercent).toBe(30);
    expect(s.pipeline.netEstimatePaise).toBeGreaterThan(0);
    expect(s.pipeline.netEstimatePaise).toBeLessThanOrEqual(s.pipeline.grossPaise);
    expect(s.holds.count).toBe(2);
    expect(s.holds.valuePaise).toBe(7_500_000);
    expect(s.holds.items.reduce((a: number, x: { feePaise: number }) => a + x.feePaise, 0)).toBe(s.holds.valuePaise);
    expect(s.overdue.count).toBe(1);
    expect(s.overdue.items[0]).toMatchObject({ client: 'Percept Live', daysOverdue: 37, principalPaise: 14_750_000 });
    expect(s.overdue.principalPaise).toBe(s.overdue.items.reduce((a: number, x: { principalPaise: number }) => a + x.principalPaise, 0));
    expect(s.overdue.interestPaise).toBeGreaterThan(0);
    expect(s.overdue.interestPaise).toBe(s.overdue.items.reduce((a: number, x: { interestPaise: number }) => a + x.interestPaise, 0));
    expect(s.unbilled).toEqual({ count: 0, totalPaise: 0 });
  });
  it('hides the money tiles from crew and from the accountant', async () => {
    const t = await setup();
    await gig(t, { title: 'Show', date: '2026-12-10', fee: 50_000 });
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/snapshot`)).json()).toEqual({ asOf: '2026-12-01', money: false });
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/snapshot`)).json().money).toBe(false);
  });
  it('refuses people outside the workspace', async () => {
    const t = await setup();
    await t.pg.query(`DELETE FROM workspace_members WHERE user_id = '${U.rohan}'`);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/snapshot`)).statusCode).toBe(403);
  });
});

describe('cash flow and yield (US-11.03)', () => {
  it('shows pipeline, receivables, overdue and cash over 30, 60 and 90 days, with yield by category and weeks below the line', async () => {
    const t = await setup();
    t.clock.t = day('2027-02-20');
    const a = await gig(t, { title: 'Overdue show', date: '2026-11-20', status: 'COMPLETED', fee: 125_000, invoice: '2026-11-30', category: 'CORPORATE' });
    await gig(t, { title: 'Next week', date: '2027-02-27', fee: 80_000, category: 'WEDDING' });
    await gig(t, { title: 'Past wedding', date: '2026-12-12', status: 'COMPLETED', fee: 90_000, category: 'WEDDING' });
    await gig(t, { title: 'In 74 days', date: '2027-05-05', fee: 60_000, category: 'WEDDING' });
    expect((await t.call('meera', 'POST', `/invoices/${a.inv.id}/payments`, { creditPaise: 2_000_000, receivedOn: '2027-02-10' })).statusCode).toBe(201);
    const c = (await t.call('meera', 'GET', `/workspaces/${WB}/cashflow?threshold=5000000`)).json();
    const h = Object.fromEntries(c.horizons.map((x: { days: number }) => [x.days, x]));
    expect(h[30].confirmedPipelinePaise).toBe(8_000_000);
    expect(h[60].confirmedPipelinePaise).toBe(8_000_000);
    expect(h[90].confirmedPipelinePaise).toBe(14_000_000);
    expect(h[30].invoicedReceivablesPaise).toBe(12_750_000); // 1,47,500 less 20,000 paid
    expect(h[30].overdueOver15Paise).toBe(12_750_000);
    expect(h[30].overdueMsmeBreachPaise).toBe(12_750_000);
    expect(h[30].realizedCashPaise).toBe(2_000_000);
    expect(c.yieldByCategory.map((y: { category: string }) => y.category).sort()).toEqual(['CORPORATE', 'WEDDING']);
    const w = c.weeks as { start: string; inflowPaise: number; trough: boolean }[];
    expect(w).toHaveLength(13);
    expect(w[0]).toMatchObject({ start: '2027-02-15', trough: false }); // the overdue money and next week's show
    expect(w.some((x) => x.trough)).toBe(true);
    expect(c.thresholdPaise).toBe(5_000_000);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/cashflow`)).statusCode).toBe(403);
  });
  it('remembers the trough line the artist sets', async () => {
    const t = await setup();
    expect((await t.call('meera', 'PUT', `/workspaces/${WB}/insight-settings`, { troughThresholdPaise: 1_000_000, slowPayerDays: 30 })).json().settings).toMatchObject({ troughThresholdPaise: 1_000_000, slowPayerDays: 30 });
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/cashflow`)).json().thresholdPaise).toBe(1_000_000);
    expect((await t.call('meera', 'PUT', `/workspaces/${WB}/insight-settings`, { slowPayerDays: 0 })).statusCode).toBe(400);
    expect((await t.call('rohan', 'PUT', `/workspaces/${WB}/insight-settings`, { slowPayerDays: 20 })).statusCode).toBe(403);
  });
});

describe('promoter payment speed (US-11.04)', () => {
  it('works out how long each client takes to pay, and prompts for an advance on the next inquiry when it is slow', async () => {
    const t = await setup();
    const a = await gig(t, { title: 'Old show', date: '2026-10-01', status: 'COMPLETED', fee: 100_000, invoice: '2026-10-01' });
    const sp = (await t.call('meera', 'GET', `/workspaces/${WB}/client-speed`)).json();
    expect(sp.clients[0]).toMatchObject({ name: 'Percept Live', avgDays: null, paidInvoices: 0 });
    const next = await gig(t, { title: 'Next inquiry', date: '2027-01-15', status: 'INQUIRY', fee: 50_000 });
    expect((await t.call('meera', 'GET', `/gigs/${next.id}/advance-prompt`)).json()).toEqual({ show: false, text: null, avgDays: null });
    expect((await t.call('meera', 'POST', `/invoices/${a.inv.id}/payments`, { creditPaise: 11_800_000, receivedOn: '2026-11-22' })).statusCode).toBe(201); // 52 days after 1 Oct
    const sp2 = (await t.call('meera', 'GET', `/workspaces/${WB}/client-speed`)).json();
    expect(sp2.clients[0]).toMatchObject({ avgDays: 52, paidInvoices: 1 });
    const p = (await t.call('meera', 'GET', `/gigs/${next.id}/advance-prompt`)).json();
    expect(p.show).toBe(true);
    expect(p.text).toContain('usually pays in 52 days');
    await t.call('meera', 'PUT', `/workspaces/${WB}/insight-settings`, { slowPayerDays: 60 });
    expect((await t.call('meera', 'GET', `/gigs/${next.id}/advance-prompt`)).json().show).toBe(false);
    expect((await t.call('rohan', 'GET', `/gigs/${next.id}/advance-prompt`)).statusCode).toBe(404);
  });
});

describe('schedule load (US-11.05)', () => {
  const run = async (t: T, days: string[]) => {
    for (const [i, d] of days.entries()) {
      const id = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: `Show ${i}`, eventDate: d, stateCode: '27', status: 'CONFIRMED', grossFeePaise: 100_000 })).json().gig.id as string;
      await t.pg.query(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${id}', '${WB}', '${U.rohan}', 'Drums', 'ACCEPTED')`);
    }
  };
  it('warns about more than five show days in a row and not about five', async () => {
    const t = await setup();
    await run(t, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
    expect((await t.call('rohan', 'GET', '/me/schedule-load?from=2026-12-01&to=2026-12-31')).json().spans).toEqual([]);
    await run(t, ['2026-12-15']);
    expect((await t.call('rohan', 'GET', '/me/schedule-load?from=2026-12-01&to=2026-12-31')).json().spans).toEqual([{ from: '2026-12-10', to: '2026-12-15', days: 6 }]);
    expect((await t.call('rohan', 'GET', '/me/schedule-load?from=2027-01-01&to=2027-01-31')).json().spans).toEqual([]);
    expect((await t.call('rohan', 'GET', '/me/schedule-load?from=2026-12-31&to=2026-12-01')).statusCode).toBe(400);
  });
  it('shows the warning before another gig is held next to a long run', async () => {
    const t = await setup();
    await run(t, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
    const hold = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Sixth day', eventDate: '2026-12-15', stateCode: '27', status: 'FIRST_HOLD', grossFeePaise: 100_000 })).json().gig.id as string;
    await t.pg.query(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${hold}', '${WB}', '${U.rohan}', 'Drums', 'ACCEPTED')`);
    expect((await t.call('rohan', 'GET', `/gigs/${hold}/load-warning`)).json().warning).toEqual({ from: '2026-12-10', to: '2026-12-15', days: 6 });
    const far = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Far away', eventDate: '2027-01-20', stateCode: '27', status: 'FIRST_HOLD', grossFeePaise: 100_000 })).json().gig.id as string;
    await t.pg.query(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${far}', '${WB}', '${U.rohan}', 'Drums', 'ACCEPTED')`);
    expect((await t.call('rohan', 'GET', `/gigs/${far}/load-warning`)).json().warning).toBeNull();
  });
});

describe('Tally export (US-11.06)', () => {
  async function books(t: T) {
    t.clock.t = day('2027-01-20');
    const a = await gig(t, { title: 'Pune show', date: '2026-11-20', status: 'COMPLETED', fee: 125_000, invoice: '2026-11-30' });
    const pr = await t.call('meera', 'POST', `/invoices/${a.inv.id}/payments`, { creditPaise: 13_500_000, tdsPaise: 1_250_000, receivedOn: '2027-01-10', utr: 'UTR100' });
    expect(pr.statusCode, pr.body).toBe(201);
    return a;
  }
  it('exports sales, receipts with TDS, and expenses as Tally XML that balances', async () => {
    const t = await setup();
    const a = await books(t);
    await t.pg.query(`INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, merchant, expense_date, amount_paise, classification, approval_status) VALUES ('${a.id}', '${WB}', '${U.meera}', 'CAB_TOLL', 'Ola', '2026-11-20', 120000, 'LANDED_COST', 'APPROVED')`);
    const r = await t.call('meera', 'GET', `/workspaces/${WB}/tally.xml?from=2026-11-01&to=2027-01-31`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('application/xml');
    expect(r.headers['x-voucher-count']).toBe('3');
    expect(r.body).toContain('<SVCURRENTCOMPANY>The Kaveri Collective LLP</SVCURRENTCOMPANY>');
    expect(r.body).toContain('<VOUCHER VCHTYPE="Sales"');
    expect(r.body).toContain('<VOUCHERNUMBER>INV-2026-27/001</VOUCHERNUMBER>');
    expect(r.body).toContain('<LEDGERNAME>Percept Live</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-147500.00</AMOUNT>');
    expect(r.body).toContain('<LEDGERNAME>TDS Receivable</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-12500.00</AMOUNT>');
    expect(r.body).toContain('<LEDGERNAME>Local Conveyance</LEDGERNAME>');
    const tb = (await t.call('meera', 'GET', `/workspaces/${WB}/tally/trial-balance?from=2026-11-01&to=2027-01-31`)).json();
    expect(tb.debitPaise).toBe(tb.creditPaise);
    expect(tb.rows.find((x: { ledger: string }) => x.ledger === 'Percept Live')).toMatchObject({ debit: 14_750_000, credit: 14_750_000 });
    expect(tb.rows.find((x: { ledger: string }) => x.ledger === 'Bank Account')).toMatchObject({ debit: 13_500_000 });
  });
  it('uses the ledger names the artist or CA chose, and lets the CA read but not change them', async () => {
    const t = await setup();
    await books(t);
    const set = await t.call('meera', 'PUT', `/workspaces/${WB}/insight-settings`, { tallyCompany: 'Kaveri Collective (FY 26-27)', tallyLedgers: { sales: 'Show Income', bank: 'HDFC Current' } });
    expect(set.statusCode).toBe(200);
    const r = await t.call('ca', 'GET', `/workspaces/${WB}/tally.xml?from=2026-11-01&to=2027-01-31`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<SVCURRENTCOMPANY>Kaveri Collective (FY 26-27)</SVCURRENTCOMPANY>');
    expect(r.body).toContain('<LEDGERNAME>Show Income</LEDGERNAME>');
    expect(r.body).toContain('<LEDGERNAME>HDFC Current</LEDGERNAME>');
    expect(r.body).not.toContain('Performance Fees');
    expect((await t.call('ca', 'PUT', `/workspaces/${WB}/insight-settings`, { slowPayerDays: 10 })).statusCode).toBe(403);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/tally.xml?from=2026-11-01&to=2027-01-31`)).statusCode).toBe(403);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tally.xml?from=2027-02-01&to=2027-01-01`)).statusCode).toBe(400);
  });
  it('turns a credit note into a Credit Note voucher', async () => {
    const t = await setup();
    t.clock.t = day('2027-01-20');
    const a = await gig(t, { title: 'Pune show', date: '2026-11-20', status: 'COMPLETED', fee: 125_000, invoice: '2026-11-30' });
    const cn = await t.call('meera', 'POST', `/invoices/${a.inv.id}/credit-note`, { creditTaxablePaise: 1_000_000, reason: 'Fee reduced' });
    expect(cn.statusCode).toBe(201);
    const r = await t.call('meera', 'GET', `/workspaces/${WB}/tally.xml?from=2026-11-01&to=2027-01-31`);
    expect(r.body).toContain('<VOUCHER VCHTYPE="Credit Note"');
    const tb = (await t.call('meera', 'GET', `/workspaces/${WB}/tally/trial-balance?from=2026-11-01&to=2027-01-31`)).json();
    expect(tb.debitPaise).toBe(tb.creditPaise);
  });
});
