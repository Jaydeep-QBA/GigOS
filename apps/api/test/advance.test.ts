import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { ReviewInbox } from '../src/advance/inbox.js';
import { RiderService } from '../src/advance/riders.js';
import { AdvanceService } from '../src/advance/service.js';
import { MemoryOtpStore, OtpService } from '../src/auth/otp.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2027-02-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const CLIENT = '00000000-0000-4000-8000-0000000000d1';
const GIG = '00000000-0000-4000-8000-0000000000c1';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY');
    INSERT INTO clients_promoters (client_id, workspace_id, entity_name, contact_name, phone) VALUES ('${CLIENT}', '${WB}', 'Percept Live', 'Asha Menon', '98200 01234');
    INSERT INTO gigs (gig_id, workspace_id, client_id, title, category, event_date, status, venue_name, venue_city_iata, load_in_at, soundcheck_at, curfew_at, poc_name, hospitality_notes, created_by)
      VALUES ('${GIG}', '${WB}', '${CLIENT}', 'Pune Arena Afterparty', 'CORPORATE', '2027-02-20', 'CONFIRMED', 'Pune Arena', 'PNQ', '2027-02-20T10:00:00Z', '2027-02-20T11:30:00Z', '2027-02-20T17:30:00Z', 'Private contact', 'Private hospitality note', '${U.meera}');
    INSERT INTO gig_financials (gig_id, workspace_id, gross_fee_paise) VALUES ('${GIG}', '${WB}', 12500000);
    INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status, payout_paise) VALUES ('${GIG}', '${WB}', '${U.rohan}', 'Drums', 'ACCEPTED', 1500000);
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const codes: string[] = [];
  const otp = new OtpService(new MemoryOtpStore(), { whatsapp: async (_p, c) => (codes.push(c), 'sent'), sms: async () => 'failed' }, { secret: 'otp-test-secret' });
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const gigs = new GigRepo(db);
  const advance = new AdvanceService(db, store, otp, gigs, 'https://app.example', 'ip-secret', () => new Date(clock.t));
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs, daySheets: new DaySheetRepo(db), tokens, now: () => clock.t },
    advance: { riders: new RiderService(db, store), advance, inbox: new ReviewInbox(db, store), tokens, now: () => clock.t },
  });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}`, ...headers } });
  };
  const pub = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = {}) => app.inject({ method, url, payload: payload as never, headers, remoteAddress: '203.0.113.9' });
  return { pg, call, pub, clock, store, codes };
}
type T = Awaited<ReturnType<typeof setup>>;

const REQS = ['2 x active monitors on stage', 'Drum riser 8ft by 8ft', '16-channel digital mixer'];
async function riderV1(t: T) {
  const rider = (await t.call('meera', 'POST', `/workspaces/${WB}/riders`, { name: 'Technical Rider & Stage Plot' })).json().rider as { riderId: string; isDefault: boolean };
  const v = (await t.call('meera', 'POST', `/workspaces/${WB}/riders/${rider.riderId}/versions`, {
    label: 'v2.4', requirements: REQS, notes: 'Load-in via the rear dock',
    inputList: [{ channel: 1, source: 'Kick', mic: 'Beta 52', stand: 'Short boom' }, { channel: 2, source: 'Vocals', mic: 'SM58', stand: 'Tall boom' }],
  })).json().version as { versionId: string };
  return { rider, v };
}

describe('riders (US-04.07)', () => {
  it('stores versioned riders with an input list, and puts the default on the Day Sheet for crew', async () => {
    const t = await setup();
    const { rider, v } = await riderV1(t);
    expect(rider.isDefault).toBe(true);
    expect((await t.call('rohan', 'POST', `/workspaces/${WB}/riders`, { name: 'Mine' })).statusCode).toBe(403);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/riders`, { name: ' technical rider & stage plot ' })).statusCode).toBe(409);

    const pdf = await t.call('meera', 'PUT', `/rider-versions/${v.versionId}/pdf`, PDF, { 'content-type': 'application/pdf' });
    expect(pdf.statusCode).toBe(201);
    expect(pdf.json().version.hasPdf).toBe(true);
    expect((await t.call('meera', 'PUT', `/rider-versions/${v.versionId}/pdf`, PDF, { 'content-type': 'application/pdf' })).statusCode).toBe(400);
    expect((await t.call('meera', 'PUT', `/rider-versions/${v.versionId}/plot`, Buffer.from('not an image'), { 'content-type': 'application/pdf' })).statusCode).toBe(400);
    expect((await t.call('meera', 'PUT', `/rider-versions/${v.versionId}/plot`, PNG, { 'content-type': 'image/png' })).statusCode).toBe(201);

    const sheet = (await t.call('rohan', 'GET', `/gigs/${GIG}/daysheet`)).json();
    expect(sheet.rider).toMatchObject({ label: 'v2.4', version: 1, source: 'DEFAULT', hasPdf: true, hasPlot: true });
    expect(sheet.rider.inputList[0]).toMatchObject({ channel: 1, source: 'Kick' });
    const file = await t.call('rohan', 'GET', `/gigs/${GIG}/rider/pdf`);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.rawPayload.equals(PDF)).toBe(true);
    expect((await t.call('rohan', 'GET', `/gigs/${GIG}/rider/plot`)).headers['content-type']).toBe('image/png');
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/riders`)).statusCode).toBe(403);
  });

  it('never changes a saved version: a change is a new version, and a gig can keep an older one', async () => {
    const t = await setup();
    const { rider, v } = await riderV1(t);
    const v2 = (await t.call('meera', 'POST', `/workspaces/${WB}/riders/${rider.riderId}/versions`, { label: 'v2.5', requirements: ['One DI box'], inputList: [] })).json().version;
    expect(v2.version).toBe(2);
    expect((await t.call('rohan', 'GET', `/gigs/${GIG}/rider`)).json().rider).toMatchObject({ version: 2, source: 'DEFAULT' });
    await t.call('meera', 'PUT', `/gigs/${GIG}/rider`, { versionId: v.versionId });
    expect((await t.call('rohan', 'GET', `/gigs/${GIG}/rider`)).json().rider).toMatchObject({ version: 1, source: 'GIG' });
    await expect(t.pg.query(`UPDATE rider_versions SET label = 'sneaky' WHERE version_id = '${v.versionId}'`)).rejects.toThrow(/RIDER_VERSION_LOCKED/);
    await t.call('meera', 'PUT', `/gigs/${GIG}/rider`, { versionId: null });
    expect((await t.call('rohan', 'GET', `/gigs/${GIG}/rider`)).json().rider.version).toBe(2);
  });
});

async function open(t: T) {
  await riderV1(t);
  const made = await t.call('meera', 'POST', `/gigs/${GIG}/advance`);
  expect(made.statusCode).toBe(201);
  const tk = /\/advance\/([A-Za-z0-9_-]+)/.exec(made.json().link)![1]!;
  return { tk, id: made.json().advanceId as string, link: made.json().link as string };
}
const mark = (t: T, tk: string, i: number, m: 'VENUE' | 'GAP' = 'VENUE', comment?: string) => t.pub('POST', `/public/advance/${tk}/marks`, { itemIndex: i, mark: m, ...(comment ? { comment } : {}) });

describe('promoter advance link (US-04.08)', () => {
  it('opens without an account and shows the rider and times, never splits, payouts, contacts or notes', async () => {
    const t = await setup();
    const { tk, link } = await open(t);
    expect(link).toMatch(/^https:\/\/app\.example\/advance\//);
    const page = await t.pub('GET', `/advance/${tk}`);
    expect(page.headers['content-type']).toContain('text/html');
    const v = await t.pub('GET', `/public/advance/${tk}`);
    expect(v.statusCode).toBe(200);
    expect(v.json()).toMatchObject({ phoneHint: '•••• 1234', gig: { title: 'Pune Arena Afterparty', eventDate: '2027-02-20' } });
    expect(v.json().rider.requirements.map((r: { text: string }) => r.text)).toEqual(REQS);
    const body = v.body.toLowerCase();
    for (const secret of ['payout', 'split', 'grossfee', 'margin', 'private contact', 'private hospitality', '12500000', '1500000']) expect(body).not.toContain(secret);
    expect((await t.pub('GET', `/public/advance/${'x'.repeat(30)}`)).statusCode).toBe(404);
  });

  it('records each rider answer, needs a reason for a gap, and shows it to the artist', async () => {
    const t = await setup();
    const { tk, id } = await open(t);
    expect((await mark(t, tk, 1, 'GAP')).statusCode).toBe(400);
    expect((await mark(t, tk, 9)).statusCode).toBe(400);
    expect((await mark(t, tk, 0)).statusCode).toBe(200);
    expect((await mark(t, tk, 1, 'GAP', 'Only a 6ft riser in stock')).statusCode).toBe(200);
    const seen = (await t.call('meera', 'GET', `/gigs/${GIG}/advance`)).json().advances[0];
    expect(seen.advanceId).toBe(id);
    expect(seen.marks).toEqual([{ itemIndex: 0, text: REQS[0], mark: 'VENUE', comment: null }, { itemIndex: 1, text: REQS[1], mark: 'GAP', comment: 'Only a 6ft riser in stock' }]);
    expect((await t.call('rohan', 'GET', `/gigs/${GIG}/advance`)).statusCode).toBe(403);
  });

  it('puts uploaded tickets in the review inbox as drafts, and only the artist can approve them', async () => {
    const t = await setup();
    const { tk } = await open(t);
    const send = (body: Buffer, type: string, name = 'ticket.pdf', kind = 'FLIGHT') => t.pub('POST', `/public/advance/${tk}/files?kind=${kind}&name=${encodeURIComponent(name)}`, body, { 'content-type': type });
    expect((await send(Buffer.from('<html>'), 'text/html')).statusCode).toBe(415);
    expect((await send(Buffer.from('not really a pdf'), 'application/pdf')).statusCode).toBe(400);
    const ok = await send(PDF, 'application/pdf');
    expect(ok.statusCode).toBe(201);
    expect((await send(PDF, 'application/pdf')).statusCode).toBe(409);

    const inbox = (await t.call('meera', 'GET', `/workspaces/${WB}/review-inbox`)).json().items;
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ gigTitle: 'Pune Arena Afterparty', name: 'ticket.pdf', approvalStatus: 'PENDING_REVIEW', sha256: ok.json().sha256 });
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/review-inbox/${inbox[0].artifactId}/file`)).rawPayload.equals(PDF)).toBe(true);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/review-inbox`)).statusCode).toBe(403);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/review-inbox/${inbox[0].artifactId}`, { decision: 'APPROVED' })).statusCode).toBe(200);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/review-inbox`)).json().items).toHaveLength(0);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/review-inbox/${inbox[0].artifactId}`, { decision: 'ARCHIVED' })).statusCode).toBe(404);
  });

  it('locks the advance with a code: addendum PDF, evidence hash, and changed times go out as crew alerts', async () => {
    const t = await setup();
    const { tk, id } = await open(t);
    const before = (await t.call('rohan', 'GET', `/gigs/${GIG}/daysheet`)).json().version as number;

    expect((await t.pub('POST', `/public/advance/${tk}/times`, { field: 'LOAD_IN', at: '2027-02-20T09:00:00Z' })).statusCode).toBe(200);
    expect((await t.pub('POST', `/public/advance/${tk}/times`, { field: 'CURFEW', at: '2027-03-30T09:00:00Z' })).statusCode).toBe(400);
    // Nothing moves until the promoter locks it.
    expect((await t.call('rohan', 'GET', `/gigs/${GIG}/daysheet`)).json().version).toBe(before);

    await t.pub('POST', `/public/advance/${tk}/otp`);
    const code = t.codes.at(-1)!;
    expect((await t.pub('POST', `/public/advance/${tk}/confirm`, { code, name: 'Asha Menon' })).statusCode).toBe(400); // rider not marked yet
    for (const i of [0, 1, 2]) await mark(t, tk, i, i === 1 ? 'GAP' : 'VENUE', i === 1 ? 'Six foot riser only' : undefined);
    expect((await t.pub('POST', `/public/advance/${tk}/confirm`, { code: '000000', name: 'Asha Menon' })).statusCode).toBe(400);
    const done = await t.pub('POST', `/public/advance/${tk}/confirm`, { code, name: 'Asha Menon' });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'CONFIRMED', timesChanged: ['Load-in'] });

    // The new load-in is a normal critical change: version bumped, before and after recorded.
    const sheet = (await t.call('rohan', 'GET', `/gigs/${GIG}/daysheet`)).json();
    expect(sheet.version).toBe(before + 1);
    expect(sheet.gig.loadInAt).toBe('2027-02-20T09:00:00.000Z');
    expect(sheet.changes.at(-1)).toMatchObject({ field: 'LOAD_IN', newValue: '2027-02-20T09:00:00.000Z' });

    const adv = (await t.call('meera', 'GET', `/gigs/${GIG}/advance`)).json().advances[0];
    expect(adv).toMatchObject({ status: 'CONFIRMED', promoterName: 'Asha Menon' });
    expect(adv.addendumSha256).toBe(done.json().sha256);
    const pdf = await t.call('meera', 'GET', `/advances/${id}/addendum`);
    expect(pdf.statusCode).toBe(200);
    expect(Buffer.from(pdf.rawPayload.subarray(0, 5)).toString()).toBe('%PDF-');
    const ev = await t.pg.query<{ sha256_hex: string; approval_status: string; source_channel: string }>(`SELECT sha256_hex, approval_status, source_channel FROM evidence_artifacts WHERE sender_meta->>'kind' = 'ADVANCE_ADDENDUM'`);
    expect(ev.rows[0]).toMatchObject({ sha256_hex: done.json().sha256, approval_status: 'APPROVED', source_channel: 'MAGIC_LINK' });
    const log = await t.pg.query<{ kind: string; ip_hash: string | null }>(`SELECT kind, ip_hash FROM advance_events WHERE advance_id = '${id}' ORDER BY seq`);
    expect(log.rows.map((r) => r.kind)).toEqual(expect.arrayContaining(['CREATED', 'TIME_PROPOSED', 'RIDER_MARKED', 'OTP_SENT', 'OTP_VERIFIED', 'CONFIRMED', 'TIMES_APPLIED']));
    expect(log.rows.find((r) => r.kind === 'CONFIRMED')?.ip_hash).toMatch(/^[0-9a-f]{32}$/);

    // The link is dead once the advance is locked.
    expect((await t.pub('GET', `/public/advance/${tk}`)).statusCode).toBe(404);
  });

  it('can be revoked, replaced and expires after the show', async () => {
    const t = await setup();
    const first = await open(t);
    const second = (await t.call('meera', 'POST', `/gigs/${GIG}/advance`, { phone: '98200 05678' })).json();
    expect((await t.pub('GET', `/public/advance/${first.tk}`)).statusCode).toBe(404);
    const tk2 = /\/advance\/([A-Za-z0-9_-]+)/.exec(second.link)![1]!;
    expect((await t.pub('GET', `/public/advance/${tk2}`)).json().phoneHint).toBe('•••• 5678');
    expect((await t.call('meera', 'DELETE', `/advances/${second.advanceId}`)).statusCode).toBe(200);
    expect((await t.pub('GET', `/public/advance/${tk2}`)).statusCode).toBe(404);
    expect((await t.call('meera', 'DELETE', `/advances/${second.advanceId}`)).statusCode).toBe(404);

    const third = (await t.call('meera', 'POST', `/gigs/${GIG}/advance`)).json();
    const tk3 = /\/advance\/([A-Za-z0-9_-]+)/.exec(third.link)![1]!;
    expect(Date.parse(third.expiresAt)).toBe(Date.parse('2027-02-22T23:59:59+05:30'));
    t.clock.t = Date.parse('2027-02-23T00:00:00Z') + 19_800_000 + 1000;
    expect((await t.pub('GET', `/public/advance/${tk3}`)).statusCode).toBe(404);
  });

  it('needs a phone number for the code', async () => {
    const t = await setup();
    await t.pg.exec(`UPDATE clients_promoters SET phone = NULL`);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/advance`)).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/advance`, { phone: '98200 01234' })).statusCode).toBe(201);
  });
});
