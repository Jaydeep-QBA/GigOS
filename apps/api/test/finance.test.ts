import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryEvidenceRepo, MemoryEvidenceStore, sha256Hex } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { FinanceRepo, sniffReceipt } from '../src/finance/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', arjun: '00000000-0000-4000-8000-0000000000a1', dev: '00000000-0000-4000-8000-0000000000a4' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const CLIENT_GSTIN = (() => { const f = '27AAACB8921K1Z'; return f + gstinCheckDigit(f); })();
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 1)]);

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES
      ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'),
      ('${U.arjun}', '+919820000001', 'Arjun', '1990-01-01'), ('${U.dev}', '+919820000004', 'Dev', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.arjun}', 'ROLE_CREW'), ('${WB}', '${U.dev}', 'ROLE_CREW');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const tok: Record<string, string> = {};
  for (const [k, id] of Object.entries(U)) tok[k] = (await tokens.issue(id, NOW)).accessToken;
  const app: FastifyInstance = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    finance: { finance: new FinanceRepo(db, store), tokens, now: () => NOW },
  });
  const call = (as: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, payload: payload as never, headers: { ...(as ? { authorization: `Bearer ${tok[as]}` } : {}), ...headers } });
  const gig = (await call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', cityIata: 'PNQ', status: 'CONFIRMED', grossFeePaise: 12_500_000, dealStructure: 'LANDED' })).json().gig.id as string;
  await pg.exec(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, payout_paise) VALUES ('${gig}', '${WB}', '${U.rohan}', 'FOH', 1200000), ('${gig}', '${WB}', '${U.arjun}', 'Lead Guitar', 1600000)`);
  const exp = (as: string, body: object, id = gig) => call(as, 'POST', `/gigs/${id}/expenses`, body);
  return { pg, db, store, app, call, gig, exp };
}

const cab = { category: 'CAB_TOLL', amountPaise: 425_000, classification: 'LANDED_COST' };

describe('logging expenses (FR-04.4)', () => {
  it('crew expenses wait for approval; the bandleader’s own are approved at once', async () => {
    const t = await setup();
    expect((await t.exp('rohan', { ...cab, merchant: 'Ola', date: '2026-12-14' })).json().expense).toMatchObject({ approvalStatus: 'SUBMITTED', merchant: 'Ola', amountPaise: 425_000, paidBy: { name: 'Rohan' } });
    expect((await t.exp('meera', cab)).json().expense.approvalStatus).toBe('APPROVED');
  });
  it('needs sign-in, a real gig you are on, and sensible numbers', async () => {
    const t = await setup();
    expect((await t.call(null, 'POST', `/gigs/${t.gig}/expenses`, cab)).statusCode).toBe(401);
    expect((await t.exp('dev', cab)).statusCode).toBe(404); // in the band but not on this gig
    expect((await t.exp('rohan', { ...cab, amountPaise: 0 })).statusCode).toBe(400);
    expect((await t.exp('rohan', { ...cab, category: 'YACHT' })).statusCode).toBe(400);
    expect((await t.exp('rohan', { ...cab, gstPaise: 999_999_999 })).statusCode).toBe(400);
  });
  it('a pure-agent expense must carry the client’s valid GSTIN as printed on the bill', async () => {
    const t = await setup();
    const pa = { category: 'FLIGHT', amountPaise: 1_840_000, classification: 'PURE_AGENT_RULE33' };
    expect((await t.exp('meera', pa)).json().message).toMatch(/GSTIN/);
    expect((await t.exp('meera', { ...pa, clientGstinOnBill: '27AAACB8921K1Z0' })).statusCode).toBe(400); // wrong check digit
    // typed in lower case is fine — it is normalised and stored in upper case
    expect((await t.exp('meera', { ...pa, clientGstinOnBill: CLIENT_GSTIN.toLowerCase() })).statusCode).toBe(201);
    expect((await t.pg.query<{ g: string }>(`SELECT client_gstin_on_bill AS g FROM expenses`)).rows[0]!.g).toBe(CLIENT_GSTIN);
  });
  it('a retried upload from the offline queue never creates a duplicate (US-00.07)', async () => {
    const t = await setup();
    const op = '11111111-1111-4111-8111-111111111111';
    expect((await t.exp('rohan', { ...cab, clientOpId: op })).statusCode).toBe(201);
    const again = await t.exp('rohan', { ...cab, clientOpId: op });
    expect(again.statusCode).toBe(200);
    expect(again.json().created).toBe(false);
    expect((await t.pg.query('SELECT 1 FROM expenses')).rows).toHaveLength(1);
  });
  it('crew see only their own expenses; the bandleader sees all, with totals', async () => {
    const t = await setup();
    await t.exp('rohan', cab);
    await t.exp('arjun', { ...cab, amountPaise: 100_000 });
    await t.exp('meera', { category: 'HOTEL', amountPaise: 1_000_000, classification: 'LANDED_COST' });
    const rohan = (await t.call('rohan', 'GET', `/gigs/${t.gig}/expenses`)).json();
    expect(rohan.expenses.map((e: { paidBy: { name: string } }) => e.paidBy.name)).toEqual(['Rohan']);
    const admin = (await t.call('meera', 'GET', `/gigs/${t.gig}/expenses`)).json();
    expect(admin.expenses).toHaveLength(3);
    expect(admin).toMatchObject({ approvedPaise: 1_000_000, pendingPaise: 525_000 });
  });
});

describe('approving and withdrawing', () => {
  it('only the bandleader approves or rejects; after that the owner cannot withdraw it', async () => {
    const t = await setup();
    const id = (await t.exp('rohan', cab)).json().expense.id;
    expect((await t.call('rohan', 'POST', `/expenses/${id}/review`, { decision: 'APPROVED' })).statusCode).toBe(403);
    expect((await t.call('meera', 'POST', `/expenses/${id}/review`, { decision: 'APPROVED' })).statusCode).toBe(204);
    expect((await t.call('rohan', 'DELETE', `/expenses/${id}`)).statusCode).toBe(404); // approved: no longer his to withdraw
    const id2 = (await t.exp('rohan', cab)).json().expense.id;
    expect((await t.call('rohan', 'DELETE', `/expenses/${id2}`)).statusCode).toBe(204);
    const id3 = (await t.exp('arjun', cab)).json().expense.id;
    expect((await t.call('meera', 'POST', `/expenses/${id3}/review`, { decision: 'REJECTED' })).statusCode).toBe(204);
    expect((await t.call('meera', 'GET', `/gigs/${t.gig}/expenses`)).json().expenses.find((e: { id: string }) => e.id === id3).approvalStatus).toBe('REJECTED');
  });
  it('an expense already on an invoice cannot be changed', async () => {
    const t = await setup();
    const id = (await t.exp('meera', cab)).json().expense.id;
    // an expense can only be marked billed against a real invoice (foreign key)
    const inv = '22222222-2222-4222-8222-222222222222';
    await t.pg.exec(`INSERT INTO clients_promoters (client_id, workspace_id, entity_name) VALUES ('33333333-3333-4333-8333-333333333333', '${WB}', 'Client');
      INSERT INTO invoices (invoice_id, gig_id, workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type, document_title, sac_code, pos_state_code, taxable_paise, gross_total_paise, net_receivable_paise, due_date, status)
      VALUES ('${inv}', '${t.gig}', '${WB}', '33333333-3333-4333-8333-333333333333', '2026-27', 'INV-2026-27/001', '2026-12-01', 'FULL', 'TAX_INVOICE', '999631', '27', 1, 1, 1, '2027-01-01', 'ISSUED');
      UPDATE expenses SET billed_invoice_id = '${inv}' WHERE expense_id = '${id}';`);
    expect((await t.call('meera', 'POST', `/expenses/${id}/review`, { decision: 'REJECTED' })).statusCode).toBe(400);
    expect((await t.call('meera', 'DELETE', `/expenses/${id}`)).statusCode).toBe(404);
  });
});

describe('receipt photos are hashed evidence (NFR-05)', () => {
  it('stores the photo write-once, records its SHA-256 in the evidence ledger, and serves it back with the right type', async () => {
    const t = await setup();
    const id = (await t.exp('rohan', cab)).json().expense.id;
    const up = await t.call('rohan', 'PUT', `/expenses/${id}/receipt`, JPEG, { 'content-type': 'image/jpeg' });
    expect(up.statusCode).toBe(201);
    expect(up.json()).toEqual({ sha256: sha256Hex(JPEG), contentType: 'image/jpeg', sizeBytes: JPEG.length });
    const ev = await t.pg.query<{ sha256_hex: string; source_channel: string }>(`SELECT sha256_hex, source_channel FROM evidence_artifacts`);
    expect(ev.rows).toEqual([{ sha256_hex: sha256Hex(JPEG), source_channel: 'APP' }]);
    expect([...t.store.objects.values()].some((b) => sha256Hex(b) === sha256Hex(JPEG))).toBe(true);
    const got = await t.call('rohan', 'GET', `/expenses/${id}/receipt`);
    expect(got.headers['content-type']).toBe('image/jpeg');
    expect(sha256Hex(got.rawPayload)).toBe(sha256Hex(JPEG));
    expect((await t.call('meera', 'GET', `/expenses/${id}/receipt`)).statusCode).toBe(200); // the bandleader can see it
    expect((await t.call('arjun', 'GET', `/expenses/${id}/receipt`)).statusCode).toBe(404); // another crew member cannot
    expect((await t.call('meera', 'GET', `/expenses/${(await t.exp('meera', cab)).json().expense.id}/receipt`)).statusCode).toBe(404); // none attached
  });
  it('accepts a PDF, trusts the file’s bytes rather than its label, and refuses anything else', async () => {
    const t = await setup();
    const id = (await t.exp('rohan', cab)).json().expense.id;
    expect((await t.call('rohan', 'PUT', `/expenses/${id}/receipt`, PDF, { 'content-type': 'application/octet-stream' })).json().contentType).toBe('application/pdf');
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]);
    expect((await t.call('rohan', 'PUT', `/expenses/${id}/receipt`, exe, { 'content-type': 'image/jpeg' })).statusCode).toBe(400); // lies about being a photo
    expect((await t.call('rohan', 'PUT', `/expenses/${id}/receipt`, Buffer.alloc(0), { 'content-type': 'image/jpeg' })).statusCode).toBe(400);
  });
  it('rejects files over 10 MB without storing them', async () => {
    const t = await setup();
    const id = (await t.exp('rohan', cab)).json().expense.id;
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(10 * 1024 * 1024 + 10, 1)]);
    expect((await t.call('rohan', 'PUT', `/expenses/${id}/receipt`, big, { 'content-type': 'image/jpeg' })).statusCode).toBe(413);
    expect(t.store.objects.size).toBe(0);
  });
  it('someone else cannot attach to it, and after approval the owner cannot swap it', async () => {
    const t = await setup();
    const id = (await t.exp('rohan', cab)).json().expense.id;
    expect((await t.call('arjun', 'PUT', `/expenses/${id}/receipt`, JPEG, { 'content-type': 'image/jpeg' })).statusCode).toBe(404);
    await t.call('meera', 'POST', `/expenses/${id}/review`, { decision: 'APPROVED' });
    expect((await t.call('rohan', 'PUT', `/expenses/${id}/receipt`, JPEG, { 'content-type': 'image/jpeg' })).statusCode).toBe(403);
    expect((await t.call('meera', 'PUT', `/expenses/${id}/receipt`, JPEG, { 'content-type': 'image/jpeg' })).statusCode).toBe(201); // the bandleader can
  });
  it('recognises real file signatures', () => {
    expect(sniffReceipt(JPEG)).toBe('image/jpeg');
    expect(sniffReceipt(Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(20)]))).toBe('image/png');
    expect(sniffReceipt(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]))).toBe('image/webp');
    expect(sniffReceipt(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(8)]))).toBe('image/heic');
    expect(sniffReceipt(PDF)).toBe('application/pdf');
    expect(sniffReceipt(Buffer.from('hello world, not a file'))).toBeNull();
  });
});

describe('travel and the instrument-baggage guardrail (FR-04.2)', () => {
  const gear = async (t: Awaited<ReturnType<typeof setup>>, as = 'arjun') => {
    await t.call(as, 'POST', '/me/gear', { name: 'Fender Stratocaster in ATA case', weightGrams: 11_500 });
    await t.call(as, 'POST', '/me/gear', { name: 'Quad Cortex pedalboard', weightGrams: 8_000, lithium: true });
  };
  it('gear is private and validated', async () => {
    const t = await setup();
    await gear(t);
    expect((await t.call('arjun', 'GET', '/me/gear')).json().gear).toHaveLength(2);
    expect((await t.call('rohan', 'GET', '/me/gear')).json().gear).toEqual([]);
    expect((await t.call('arjun', 'POST', '/me/gear', { name: '', weightGrams: 100 })).statusCode).toBe(400);
    expect((await t.call('arjun', 'POST', '/me/gear', { name: 'x', weightGrams: 0 })).statusCode).toBe(400);
    const id = (await t.call('arjun', 'GET', '/me/gear')).json().gear[0].id;
    expect((await t.call('rohan', 'DELETE', `/me/gear/${id}`)).statusCode).toBe(404);
    expect((await t.call('arjun', 'DELETE', `/me/gear/${id}`)).statusCode).toBe(204);
  });
  it('19.5 kg on IndiGo: 4.5 kg over, ₹2,250 prepaid vs ₹4,500 at the airport — the prototype’s example', async () => {
    const t = await setup();
    await gear(t);
    await t.call('arjun', 'POST', `/gigs/${t.gig}/travel`, { mode: 'FLIGHT', carrierCode: '6e', flightNumber: '6142', originIata: 'BLR', destIata: 'PNQ', depAt: '2026-12-14T10:15:00+05:30' });
    const b = (await t.call('arjun', 'GET', `/gigs/${t.gig}/baggage`)).json();
    expect(b.gear).toEqual({ count: 2, totalGrams: 19_500 });
    expect(b.flights).toHaveLength(1);
    expect(b.flights[0]).toMatchObject({ label: '6E-6142 BLR → PNQ', alertDue: false, check: { carrier: 'IndiGo', excessGrams: 4500, prepaidCost: 225_000, airportCost: 450_000, saving: 225_000, alerts: ['CHECKIN_EXCESS', 'LITHIUM_ITEM'] } });
  });
  it('the 48-hour checklist window opens two days before departure', async () => {
    const t = await setup();
    await gear(t);
    await t.call('arjun', 'POST', `/gigs/${t.gig}/travel`, { mode: 'FLIGHT', carrierCode: 'AI', flightNumber: '804', depAt: '2026-12-02T10:00:00+05:30' }); // ~29 h after "now"
    expect((await t.call('arjun', 'GET', `/gigs/${t.gig}/baggage`)).json().flights[0].alertDue).toBe(true);
  });
  it('explains itself when there is nothing to check: no gear, or an airline we have no rules for', async () => {
    const t = await setup();
    await t.call('rohan', 'POST', `/gigs/${t.gig}/travel`, { mode: 'FLIGHT', carrierCode: '6E', flightNumber: '1' });
    expect((await t.call('rohan', 'GET', `/gigs/${t.gig}/baggage`)).json().flights[0]).toMatchObject({ check: null, note: 'Add your gear to check the baggage allowance' });
    await gear(t, 'rohan');
    await t.call('rohan', 'POST', `/gigs/${t.gig}/travel`, { mode: 'FLIGHT', carrierCode: 'ZZ', flightNumber: '9' });
    expect((await t.call('rohan', 'GET', `/gigs/${t.gig}/baggage`)).json().flights.find((f: { label: string }) => f.label.startsWith('ZZ')).note).toMatch(/No baggage rules/);
  });
  it('only my own flights are checked, never a teammate’s', async () => {
    const t = await setup();
    await gear(t);
    await t.call('arjun', 'POST', `/gigs/${t.gig}/travel`, { mode: 'FLIGHT', carrierCode: '6E', flightNumber: '6142' });
    expect((await t.call('rohan', 'GET', `/gigs/${t.gig}/baggage`)).json().flights).toEqual([]);
    expect((await t.call('dev', 'GET', `/gigs/${t.gig}/baggage`)).statusCode).toBe(404);
  });
});

describe('the real deal P&L (FR-05.1) — the prototype’s Pune example', () => {
  async function pune() {
    const t = await setup();
    await t.call('meera', 'PATCH', `/gigs/${t.gig}/financials`, { commissionBps: 1500, commissionBase: 'GROSS_FEE' });
    await t.exp('meera', { category: 'FLIGHT', amountPaise: 3_900_000, classification: 'LANDED_COST' });
    await t.exp('meera', { category: 'EXCESS_BAGGAGE', amountPaise: 225_000, classification: 'LANDED_COST' });
    await t.exp('meera', { category: 'CAB_TOLL', amountPaise: 425_000, classification: 'LANDED_COST' });
    return t;
  }
  // The lineup in `setup` is ₹12,000 + ₹16,000 = ₹28,000.
  it('₹1,25,000 landed − ₹45,500 travel − ₹28,000 crew − ₹18,750 commission = ₹32,750 (26.2%), and warns that travel is 36.4%', async () => {
    const t = await pune();
    const p = (await t.call('meera', 'GET', `/gigs/${t.gig}/pnl`)).json();
    expect(p).toMatchObject({ structure: 'LANDED', grossFeePaise: 12_500_000, travelStayPaise: 3_900_000, baggageCabPaise: 650_000, crewPayoutsPaise: 2_800_000, commissionBps: 1500 });
    expect(p.result).toMatchObject({ commission: 1_875_000, net: 3_275_000, marginPercent: 26.2, travelPercent: 36.4, band: 'AMBER' });
    expect(p.result.warning).toEqual({ travelPercent: 36.4, thresholdPercent: 35, counterOfferFee: 13_000_000 });
  });
  it('a crew member’s submitted expense is shown as pending and not counted until approved', async () => {
    const t = await pune();
    const id = (await t.exp('rohan', { category: 'MEALS', amountPaise: 100_000, classification: 'LANDED_COST' })).json().expense.id;
    let p = (await t.call('meera', 'GET', `/gigs/${t.gig}/pnl`)).json();
    expect(p.pendingApprovalPaise).toBe(100_000);
    expect(p.result.net).toBe(3_275_000);
    await t.call('meera', 'POST', `/expenses/${id}/review`, { decision: 'APPROVED' });
    p = (await t.call('meera', 'GET', `/gigs/${t.gig}/pnl`)).json();
    expect(p).toMatchObject({ pendingApprovalPaise: 0, otherCostsPaise: 100_000 });
    expect(p.result.net).toBe(3_175_000);
  });
  it('a rejected expense never counts', async () => {
    const t = await pune();
    const id = (await t.exp('rohan', { category: 'MEALS', amountPaise: 100_000, classification: 'LANDED_COST' })).json().expense.id;
    await t.call('meera', 'POST', `/expenses/${id}/review`, { decision: 'REJECTED' });
    expect((await t.call('meera', 'GET', `/gigs/${t.gig}/pnl`)).json().result.net).toBe(3_275_000);
  });
  it('on a plus-travel deal, travel billed back to the client is passed through — and shows up as unbilled', async () => {
    const t = await setup();
    await t.call('meera', 'PATCH', `/gigs/${t.gig}/financials`, { dealStructure: 'PLUS_TRAVEL', commissionBps: 1500 });
    await t.exp('meera', { category: 'FLIGHT', amountPaise: 3_900_000, classification: 'INCIDENTAL_TAXABLE' });
    await t.exp('meera', { category: 'MEALS', amountPaise: 100_000, classification: 'LANDED_COST' }); // the artist's own cost
    const p = (await t.call('meera', 'GET', `/gigs/${t.gig}/pnl`)).json();
    expect(p).toMatchObject({ structure: 'PLUS_TRAVEL', travelStayPaise: 0, reimbursedByClientPaise: 3_900_000, otherCostsPaise: 100_000, unbilledReimbursablePaise: 3_900_000 });
    expect(p.result.warning).toBeUndefined();
    expect(p.result.net).toBe(12_500_000 - 100_000 - 2_800_000 - 1_875_000);
    expect((await t.call('meera', 'GET', '/finance/unbilled')).json()).toEqual({ totalPaise: 3_900_000, count: 1 });
    expect((await t.call('rohan', 'GET', '/finance/unbilled')).json()).toEqual({ totalPaise: 0, count: 0 });
  });
  it('a declined bandmate’s payout is not counted', async () => {
    const t = await pune();
    await t.pg.exec(`UPDATE gig_lineup_splits SET offer_status = 'DECLINED' WHERE user_id = '${U.rohan}'`);
    expect((await t.call('meera', 'GET', `/gigs/${t.gig}/pnl`)).json().crewPayoutsPaise).toBe(1_600_000);
  });
  it('crew can never see the P&L or change the numbers; gig outsiders cannot even see the gig exists', async () => {
    const t = await pune();
    expect((await t.call('rohan', 'GET', `/gigs/${t.gig}/pnl`)).statusCode).toBe(403);
    expect((await t.call('rohan', 'PATCH', `/gigs/${t.gig}/financials`, { grossFeePaise: 1 })).statusCode).toBe(403);
    expect((await t.call('dev', 'GET', `/gigs/${t.gig}/pnl`)).statusCode).toBe(404);
    expect((await t.call('meera', 'PATCH', `/gigs/${t.gig}/financials`, { commissionBps: 9000 })).statusCode).toBe(400);
  });
});
