import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { gstinCheckDigit } from '@stageledger/domain';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { SecretBox } from '../src/crypto/secretbox.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { BandService } from '../src/finance/band.js';
import { CommissionService } from '../src/finance/commission.js';
import { FinanceRepo } from '../src/finance/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { ClientRepo, TaxProfileRepo } from '../src/invoicing/profile.js';
import { InvoiceService } from '../src/invoicing/service.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', tara: '00000000-0000-4000-8000-0000000000a4', ca: '00000000-0000-4000-8000-0000000000a5' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const profile = { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01', upiVpa: 'kaveri@okhdfcbank' };

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.tara}', '+919820000004', 'Tara', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.tara}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const profiles = new TaxProfileRepo(db, new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'));
  const told: { member: string; title: string; amountPaise: number; utr: string; settled: boolean }[] = [];
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const finance = new FinanceRepo(db, store);
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => clock.t },
    finance: { finance, tokens, now: () => clock.t },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, store, profiles, () => new Date(clock.t)), tokens, now: () => clock.t },
    econ: { commission: new CommissionService(db), band: new BandService(db, (u, gid) => finance.pnl(u, gid), async (member, info) => { told.push({ member, ...info }); }), tokens, now: () => clock.t },
  });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  await call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
  const client = (await call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Percept Live', address: 'Lower Parel, Mumbai', gstin: g('27', 'AAACB8921K'), email: 'a@p.example', phone: '98200 01234' })).json().client.id as string;
  return { pg, call, client, told };
}
type T = Awaited<ReturnType<typeof setup>>;

async function gig(t: T, o: { title: string; date: string; fee: number; category?: string; invoice?: boolean }) {
  const made = await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: o.title, eventDate: o.date, stateCode: '27', status: 'CONFIRMED', grossFeePaise: o.fee * 100, ...(o.category ? { category: o.category } : {}) });
  if (made.statusCode !== 201) throw new Error(`gig create ${made.statusCode} ${made.body}`);
  const id = made.json().gig.id as string;
  await t.call('meera', 'PUT', `/gigs/${id}/client`, { clientId: t.client });
  let inv: string | null = null;
  if (o.invoice) {
    const r = await t.call('meera', 'POST', `/gigs/${id}/invoices`, { kind: 'FULL', invoiceDate: o.date, agreedCreditDays: 45, expenseIds: [] });
    expect(r.statusCode).toBe(201);
    inv = r.json().invoice.id as string;
  }
  return { id, inv };
}
const complete = async (t: T, id: string) => expect((await t.call('meera', 'POST', `/gigs/${id}/status`, { to: 'COMPLETED' })).statusCode).toBe(200);
const rule = (o: Record<string, unknown> = {}) => ({ payee: 'Asha Menon', role: 'MANAGER', bps: 1500, base: 'GROSS_FEE', categories: null, termEndsOn: null, sunset: [], ...o });

describe('commission rules and lines (US-06.04, 06.05)', () => {
  it('snapshots the rules when the gig is confirmed and turns them into lines when it is completed', async () => {
    const t = await setup();
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule())).statusCode).toBe(201);
    const a = await gig(t, { title: 'Wedding sangeet', date: '2026-12-10', fee: 100_000, category: 'WEDDING' });
    // Changing the default afterwards does not touch a confirmed gig.
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule({ payee: 'Late Agent', role: 'BOOKING_AGENT', bps: 1000 }))).statusCode).toBe(201);
    const preview = (await t.call('meera', 'GET', `/gigs/${a.id}/commission`)).json();
    expect(preview).toMatchObject({ stored: false, rulesFrom: 'SNAPSHOT', totalPaise: 1_500_000 });
    expect(preview.lines).toHaveLength(1);
    await complete(t, a.id);
    const done = (await t.call('meera', 'GET', `/gigs/${a.id}/commission`)).json();
    expect(done).toMatchObject({ stored: true, totalPaise: 1_500_000 });
    expect(done.lines[0]).toMatchObject({ payee: 'Asha Menon', rateBps: 1500, amountPaise: 1_500_000, tier: 'In term' });
    const pnl = (await t.call('meera', 'GET', `/gigs/${a.id}/pnl`)).json();
    expect(pnl.result.commission).toBe(1_500_000);
  });

  it('lets a gig’s own rules replace the default, and fixes the rule once the gig is confirmed', async () => {
    const t = await setup();
    await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule());
    const first = await gig(t, { title: 'Club night', date: '2026-12-12', fee: 100_000 });
    const locked = await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule({ gigId: first.id, bps: 500 }));
    expect(locked.statusCode).toBe(400);
    expect(locked.json().message).toContain('fixed');
    const held = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Held show', eventDate: '2026-12-20', stateCode: '27', status: 'FIRST_HOLD', grossFeePaise: 10_000_000 })).json().gig.id as string;
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule({ gigId: held, payee: 'Own agent', role: 'BOOKING_AGENT', bps: 1000 }))).statusCode).toBe(201);
    const p = (await t.call('meera', 'GET', `/gigs/${held}/commission`)).json();
    expect(p.lines.map((l: { payee: string }) => l.payee)).toEqual(['Own agent']);
    expect(p.totalPaise).toBe(1_000_000);
  });

  it('applies the scope and the sunset tiers', async () => {
    const t = await setup();
    await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule({ categories: ['WEDDING'] }));
    await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule({ payee: 'Old Manager', bps: 2000, termEndsOn: '2026-01-31', sunset: [{ fromMonth: 0, percentOfRate: 100 }, { fromMonth: 12, percentOfRate: 50 }] }));
    const club = await gig(t, { title: 'Club night', date: '2026-12-12', fee: 100_000, category: 'CLUB' });
    const c = (await t.call('meera', 'GET', `/gigs/${club.id}/commission`)).json();
    expect(c.lines[0]).toMatchObject({ payee: 'Asha Menon', applies: false, amountPaise: 0 });
    expect(c.lines[1]).toMatchObject({ payee: 'Old Manager', rateBps: 2000, amountPaise: 2_000_000 });
    const late = await gig(t, { title: 'Next year', date: '2027-03-05', fee: 100_000, category: 'CLUB' });
    const l = (await t.call('meera', 'GET', `/gigs/${late.id}/commission`)).json();
    expect(l.lines[1]).toMatchObject({ rateBps: 1000, amountPaise: 1_000_000 });
    expect(l.lines[1].tier).toContain('50%');
  });

  it('refuses rates above the cap for the role, and crew and strangers', async () => {
    const t = await setup();
    const r = await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule({ role: 'BOOKING_AGENT', bps: 1600 }));
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toContain('15%');
    expect((await t.call('rohan', 'POST', `/workspaces/${WB}/commission-rules`, rule())).statusCode).toBe(403);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/commission-rules`)).statusCode).toBe(403);
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/commission-rules`)).statusCode).toBe(200);
    expect((await t.call('ca', 'POST', `/workspaces/${WB}/commission-rules`, rule())).statusCode).toBe(403);
  });

  it('exports a statement as JSON, CSV and PDF with totals by payee', async () => {
    const t = await setup();
    await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule());
    await t.call('meera', 'POST', `/workspaces/${WB}/commission-rules`, rule({ payee: 'Agent Ravi', role: 'BOOKING_AGENT', bps: 1000, base: 'NET_AFTER_AGREED_EXPENSES' }));
    const a = await gig(t, { title: 'Show A', date: '2026-12-05', fee: 100_000 });
    const b = await gig(t, { title: 'Show B', date: '2026-12-15', fee: 50_000 });
    await complete(t, a.id);
    await complete(t, b.id);
    const q = `from=2026-12-01&to=2026-12-31`;
    const s = (await t.call('meera', 'GET', `/workspaces/${WB}/commission-statement?${q}`)).json();
    expect(s.rows).toHaveLength(4);
    expect(s.totalPaise).toBe(1_500_000 + 1_000_000 + 750_000 + 500_000);
    expect(s.totalsByPayee).toEqual([{ payee: 'Agent Ravi', amountPaise: 1_500_000 }, { payee: 'Asha Menon', amountPaise: 2_250_000 }]);
    const only = (await t.call('meera', 'GET', `/workspaces/${WB}/commission-statement?${q}&payee=Asha%20Menon`)).json();
    expect(only.rows).toHaveLength(2);
    const csv = await t.call('ca', 'GET', `/workspaces/${WB}/commission-statement.csv?${q}`);
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split('\n')[0]).toContain('Commission (INR)');
    expect(csv.body).toContain('15000.00');
    const pdf = await t.call('meera', 'GET', `/workspaces/${WB}/commission-statement.pdf?${q}`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/commission-statement?${q}`)).statusCode).toBe(403);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/commission-statement?from=2026-12-31&to=2026-12-01`)).statusCode).toBe(400);
  });
});

async function lineup(t: T, gigId: string, rows: { user: keyof typeof U; role: string; fee?: number; answer?: string }[]) {
  for (const r of rows) await t.pg.query(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, payout_paise, offer_status) VALUES ('${gigId}', '${WB}', '${U[r.user]}', '${r.role}', ${(r.fee ?? 0) * 100}, '${r.answer ?? 'ACCEPTED'}')`);
}
const markPaid = (t: T, inv: string) => t.pg.query(`UPDATE invoices SET status = 'PAID' WHERE invoice_id = '${inv}'`);

describe('band payouts (US-06.06, 06.07)', () => {
  it('waits for the client to pay, then splits equally with the rounding going to the band fund', async () => {
    const t = await setup();
    expect((await t.call('meera', 'PUT', `/workspaces/${WB}/band-rule`, { mode: 'EQUAL', fundBps: 1000 })).statusCode).toBe(200);
    const a = await gig(t, { title: 'Festival', date: '2026-12-10', fee: 100_000, invoice: true });
    await lineup(t, a.id, [{ user: 'rohan', role: 'Drums' }, { user: 'tara', role: 'Bass' }, { user: 'meera', role: 'Keys' }]);
    const before = (await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json();
    expect(before.eligible).toBe(false);
    expect(before.reason).toContain('paid');
    await markPaid(t, a.inv!);
    const out = (await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json();
    expect(out.eligible).toBe(true);
    expect(out.run.poolPaise).toBe(10_000_000);
    expect(out.run.fundPaise + out.lines.reduce((s: number, l: { amountPaise: number }) => s + l.amountPaise, 0)).toBe(out.run.poolPaise); // to the paisa
    expect(out.lines.map((l: { amountPaise: number }) => l.amountPaise)).toEqual([3_000_000, 3_000_000, 3_000_000]);
    expect(out.run.fundPaise).toBe(1_000_000);
    expect(out.lines.every((l: { status: string }) => l.status === 'OWED')).toBe(true);
    // asking again does not work it out a second time
    expect((await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json().lines).toHaveLength(3);
    const fund = (await t.call('meera', 'GET', `/workspaces/${WB}/band-fund`)).json();
    expect(fund.totalPaise).toBe(1_000_000);
  });

  it('shows crew only their own line and refuses everything else', async () => {
    const t = await setup();
    const a = await gig(t, { title: 'Festival', date: '2026-12-10', fee: 100_000, invoice: true });
    await lineup(t, a.id, [{ user: 'rohan', role: 'Drums' }, { user: 'tara', role: 'Bass' }]);
    await markPaid(t, a.inv!);
    await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`);
    const mine = (await t.call('rohan', 'GET', `/gigs/${a.id}/band-payouts`)).json();
    expect(mine.lines).toHaveLength(1);
    expect(mine.lines[0].name).toBe('Rohan');
    expect(mine.run).toBeNull();
    expect(mine.lines[0].upiLink).toBeUndefined();
    const list = (await t.call('rohan', 'GET', '/me/band-payouts')).json().payouts;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ amountPaise: 5_000_000, status: 'OWED' });
    expect((await t.call('rohan', 'PUT', `/workspaces/${WB}/band-rule`, { mode: 'EQUAL', fundBps: 0 })).statusCode).toBe(403);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/band-members`)).statusCode).toBe(403);
    const line = (await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json().lines[0].lineId as string;
    expect((await t.call('rohan', 'POST', `/band-payout-lines/${line}/pay`, { utr: 'UTR123456', paidOn: '2026-12-12' })).statusCode).toBe(404);
  });

  it('splits by percentage after the fund, and says what to fix when the shares do not add up', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/band-rule`, { mode: 'PERCENT_AFTER_FUND', fundBps: 2000 });
    const a = await gig(t, { title: 'Festival', date: '2026-12-10', fee: 100_000, invoice: true });
    await lineup(t, a.id, [{ user: 'rohan', role: 'Drums' }, { user: 'tara', role: 'Bass' }]);
    await markPaid(t, a.inv!);
    await t.call('meera', 'PUT', `/workspaces/${WB}/band-members/${U.rohan}`, { shareBps: 7000 });
    await t.call('meera', 'PUT', `/workspaces/${WB}/band-members/${U.tara}`, { shareBps: 4000 });
    const bad = (await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json();
    expect(bad.eligible).toBe(false);
    expect(bad.reason).toContain('100%');
    await t.call('meera', 'PUT', `/workspaces/${WB}/band-members/${U.tara}`, { shareBps: 3000 });
    const ok = (await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json();
    expect(ok.lines.map((l: { amountPaise: number }) => l.amountPaise)).toEqual([2_400_000, 5_600_000]);
    expect(ok.run.fundPaise).toBe(2_000_000);
  });

  it('pays through a UPI link, records the UTR, and moves the line to partly paid and then settled', async () => {
    const t = await setup();
    const a = await gig(t, { title: 'Festival', date: '2026-12-10', fee: 100_000, invoice: true });
    await lineup(t, a.id, [{ user: 'rohan', role: 'Drums' }]);
    await markPaid(t, a.inv!);
    expect((await t.call('meera', 'PUT', `/workspaces/${WB}/band-members/${U.rohan}`, { upiVpa: 'not a vpa' })).statusCode).toBe(400);
    expect((await t.call('meera', 'PUT', `/workspaces/${WB}/band-members/${U.rohan}`, { upiVpa: 'rohan@okaxis' })).statusCode).toBe(200);
    const first = (await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json().lines[0];
    expect(first.upiLink).toContain('upi://pay?pa=rohan%40okaxis');
    expect(first.upiLink).toContain('am=100000.00');
    const id = first.lineId as string;
    expect((await t.call('meera', 'POST', `/band-payout-lines/${id}/pay`, { amountPaise: 4_000_000, utr: 'UTR100001', paidOn: '2026-12-12' })).json().line).toMatchObject({ status: 'PARTIALLY_PAID', paidPaise: 4_000_000, remainingPaise: 6_000_000 });
    expect((await t.call('meera', 'POST', `/band-payout-lines/${id}/pay`, { amountPaise: 6_000_001, utr: 'UTR100002', paidOn: '2026-12-13' })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/band-payout-lines/${id}/pay`, { amountPaise: 1_000_000, utr: 'UTR100001', paidOn: '2026-12-13' })).statusCode).toBe(409);
    const done = (await t.call('meera', 'POST', `/band-payout-lines/${id}/pay`, { utr: 'UTR100003', paidOn: '2026-12-14' })).json().line;
    expect(done).toMatchObject({ status: 'SETTLED', remainingPaise: 0, upiLink: null });
    expect(done.payments.map((p: { utr: string }) => p.utr)).toEqual(['UTR100001', 'UTR100003']);
    // the member is told after each payment that was saved, and not for the ones that were refused
    expect(t.told.map((x) => [x.member, x.amountPaise, x.utr, x.settled])).toEqual([[U.rohan, 4_000_000, 'UTR100001', false], [U.rohan, 6_000_000, 'UTR100003', true]]);
    const mine = (await t.call('rohan', 'GET', '/me/band-payouts')).json().payouts[0];
    expect(mine).toMatchObject({ status: 'SETTLED', paidPaise: 10_000_000 });
    expect(mine.payments).toHaveLength(2);
    const split = await t.pg.query<{ payout_status: string; utr_reference: string }>(`SELECT payout_status, utr_reference FROM gig_lineup_splits WHERE gig_id = '${a.id}'`);
    expect(split.rows[0]).toMatchObject({ payout_status: 'SETTLED', utr_reference: 'UTR100003' });
    // the amount owed can never be edited, and payments cannot be rewritten
    await expect(t.pg.query(`UPDATE band_payout_lines SET amount_paise = 1`)).rejects.toThrow(/PAYOUT_LINE_LOCKED/);
    await expect(t.pg.query(`UPDATE band_payments SET amount_paise = 1`)).rejects.toThrow();
  });

  it('pays fixed fees from the lineup and reports a shortfall', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/band-rule`, { mode: 'FIXED_FEE', fundBps: 0 });
    const a = await gig(t, { title: 'Small show', date: '2026-12-10', fee: 10_000, invoice: true });
    await lineup(t, a.id, [{ user: 'rohan', role: 'Drums', fee: 8_000 }, { user: 'tara', role: 'Bass', fee: 8_000 }]);
    await markPaid(t, a.inv!);
    const out = (await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`)).json();
    expect(out.lines.map((l: { amountPaise: number }) => l.amountPaise)).toEqual([800_000, 200_000]);
    expect(out.run.shortfallPaise).toBe(600_000);
  });

  it('keeps an accountant read-only', async () => {
    const t = await setup();
    const a = await gig(t, { title: 'Festival', date: '2026-12-10', fee: 100_000, invoice: true });
    await lineup(t, a.id, [{ user: 'rohan', role: 'Drums' }]);
    await markPaid(t, a.inv!);
    await t.call('meera', 'GET', `/gigs/${a.id}/band-payouts`);
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/band-fund`)).statusCode).toBe(200);
    expect((await t.call('ca', 'PUT', `/workspaces/${WB}/band-rule`, { mode: 'EQUAL', fundBps: 0 })).statusCode).toBe(403);
  });
});
