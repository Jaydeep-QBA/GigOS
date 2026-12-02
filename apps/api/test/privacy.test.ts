import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { SecretBox } from '../src/crypto/secretbox.js';
import { ClientRepo, TaxProfileRepo } from '../src/invoicing/profile.js';
import { InvoiceService } from '../src/invoicing/service.js';
import { PrivacyService } from '../src/privacy/service.js';
import type { EmailSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', dev: '00000000-0000-4000-8000-0000000000a4' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const WS = '00000000-0000-4000-8000-0000000000b3';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const profile = { legalName: 'Meera Rao', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F' };
const OPS = 'ops-secret-token';

class Mail implements EmailSender {
  sent: { to: string; subject: string; body: string }[] = [];
  async send(to: string, subject: string, body: string): Promise<SendResult> { this.sent.push({ to, subject, body }); return { ok: true, id: 'm' }; }
}
class Whats implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  async sendTemplate(to: string, template: string, params: string[]): Promise<SendResult> { this.sent.push({ to, template, params }); return { ok: true, id: 'w' }; }
}

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, email, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'meera@example.com', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', NULL, 'Rohan', '1990-01-01'), ('${U.dev}', '+919820000004', NULL, 'Dev', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}'), ('${WS}', 'SOLO', 'Meera', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_ADMIN'), ('${WS}', '${U.meera}', 'ROLE_SOLO');
    INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${U.meera}', 'CORE_ACCOUNT', 'v1', 'en', 'GRANTED');
    INSERT INTO gear_items (user_id, name, weight_grams) VALUES ('${U.meera}', 'Telecaster', 3500);
    INSERT INTO push_tokens (user_id, token, platform) VALUES ('${U.meera}', 'ExponentPushToken[abc]', 'android');
    INSERT INTO clients_promoters (workspace_id, entity_name, phone, email) VALUES ('${WB}', 'Percept Live', '+919820001234', 'Accounts@Percept.example');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const mail = new Mail();
  const wa = new Whats();
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const privacy = new PrivacyService(db, store, { email: mail, whatsapp: wa }, () => new Date(clock.t));
  const profiles = new TaxProfileRepo(db, new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'));
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    privacy: { privacy, tokens, opsToken: OPS, now: () => clock.t },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, store, profiles, () => new Date(clock.t)), tokens, now: () => clock.t },
  });
  const call = async (as: string | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const h = { ...headers, ...(as ? { authorization: `Bearer ${(await tokens.issue(U[as as keyof typeof U], clock.t)).accessToken}` } : {}) };
    return app.inject({ method, url, payload: payload as never, headers: h });
  };
  return { pg, call, clock, mail, wa, privacy, store };
}
const ops = { 'x-ops-token': OPS };
const H = 3_600_000;

describe('Privacy Centre: export, rights log and corrections', () => {
  it('exports what is linked to the user, with their uploaded files, and logs the request', async () => {
    const t = await setup();
    await t.store.putOnce('receipts/r1.jpg', new Uint8Array([1, 2, 3]));
    await t.pg.query(`INSERT INTO evidence_artifacts (workspace_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta) VALUES ('${WB}', 'APP', 'receipts/r1.jpg', '${'a'.repeat(64)}', 'image/jpeg', 3, '{"userId":"${U.meera}"}')`);
    const r = await t.call('meera', 'GET', '/me/data-export');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    const files = unzipSync(new Uint8Array(r.rawPayload));
    expect(Object.keys(files).sort()).toEqual(expect.arrayContaining(['README.txt', 'blackouts.csv', 'consents.csv', 'expenses.csv', 'files/receipts/r1.jpg', 'gear.csv', 'gigs.csv', 'invoices.csv', 'nominee.json', 'profile.json', 'rights-requests.csv', 'workspaces.csv']));
    expect(JSON.parse(strFromU8(files['profile.json']!))).toMatchObject({ phone_e164: '+919820000002', stage_name: 'Meera' });
    expect(strFromU8(files['gear.csv']!)).toContain('Telecaster');
    expect(strFromU8(files['consents.csv']!)).toContain('CORE_ACCOUNT');
    expect([...files['files/receipts/r1.jpg']!]).toEqual([1, 2, 3]);
    expect(strFromU8(files['profile.json']!)).not.toContain('pan_encrypted');
    const log = (await t.call('meera', 'GET', '/me/privacy')).json().requests;
    expect(log[0]).toMatchObject({ kind: 'EXPORT', status: 'DONE' });
    expect((await t.call('rohan', 'GET', '/me/data-export')).rawPayload.length).toBeGreaterThan(0);
    expect(strFromU8(unzipSync(new Uint8Array((await t.call('rohan', 'GET', '/me/data-export')).rawPayload))['gear.csv']!)).not.toContain('Telecaster'); // nobody else's data
    expect((await t.call(null, 'GET', '/me/data-export')).statusCode).toBe(401);
  });
  it('logs corrections to legal name, PAN and GSTIN without copying the values', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WS}/tax-profile`, profile);
    expect((await t.call('meera', 'GET', '/me/privacy')).json().requests).toEqual([]); // the first entry is not a correction
    const put = (p: object) => t.call('meera', 'PUT', `/workspaces/${WS}/tax-profile`, p);
    expect((await put({ ...profile, legalName: 'Meera R. Rao' })).statusCode).toBe(204);
    expect((await put({ ...profile, legalName: 'Meera R. Rao', pan: 'AABCM4120G', gstin: g('29', 'AABCM4120G') })).statusCode).toBe(204);
    expect((await put({ ...profile, legalName: 'Meera R. Rao', pan: 'AABCM4120G', gstin: g('29', 'AABCM4120G'), address: 'New address' })).statusCode).toBe(204); // not a logged field
    const log = (await t.call('meera', 'GET', '/me/privacy')).json().requests;
    expect(log).toHaveLength(2);
    expect(log.map((x: any) => x.detail.fields)).toEqual([['pan', 'gstin'], ['legalName']].map((f) => expect.arrayContaining(f)));
    expect(JSON.stringify(log)).not.toContain('AABCM4120');
  });
  it('logs a withdrawn consent as a rights request', async () => {
    const t = await setup();
    const { UserRepo } = await import('../src/auth/users.js');
    const users = new UserRepo(adaptPglite(t.pg));
    await users.setConsent(U.meera, 'PRODUCT_ANALYTICS', false, 'en', null);
    expect((await t.call('meera', 'GET', '/me/privacy')).json().requests[0]).toMatchObject({ kind: 'WITHDRAWAL', detail: { purpose: 'PRODUCT_ANALYTICS' } });
  });
});

describe('nominee', () => {
  it('can be named, changed and removed, and every change is logged', async () => {
    const t = await setup();
    expect((await t.call('meera', 'PUT', '/me/nominee', { name: 'Anil Rao', phone: '98200 00099', relationship: 'Brother' })).statusCode).toBe(204);
    expect((await t.call('meera', 'GET', '/me/privacy')).json().nominee).toEqual({ name: 'Anil Rao', phone: '+919820000099', relationship: 'Brother' });
    await t.call('meera', 'PUT', '/me/nominee', { name: 'Anil Rao', phone: '98200 00098', relationship: 'Brother' });
    await t.call('meera', 'DELETE', '/me/nominee');
    const p = (await t.call('meera', 'GET', '/me/privacy')).json();
    expect(p.nominee).toBeNull();
    expect(p.requests.map((r: any) => r.detail.action)).toEqual(['REMOVED', 'SET', 'SET']);
    expect((await t.call('meera', 'PUT', '/me/nominee', { name: 'x', phone: 'abc12345', relationship: 'y' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'GET', '/me/privacy')).json().nominee).toBeNull(); // not visible to others
  });
  it('lets the nominee start a claim that waits for a support document check', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', '/me/nominee', { name: 'Dev', phone: '+919820000004', relationship: 'Friend' });
    expect((await t.call('rohan', 'POST', '/nominee-claims', { ownerPhone: '+919820000002', reason: 'Meera has passed away' })).statusCode).toBe(404); // Rohan is not the nominee
    const r = await t.call('dev', 'POST', '/nominee-claims', { ownerPhone: '98200 00002', reason: 'Meera has passed away' });
    expect(r.statusCode).toBe(202);
    expect((await t.pg.query(`SELECT kind, status FROM rights_requests WHERE kind = 'NOMINEE_CLAIM'`)).rows).toEqual([{ kind: 'NOMINEE_CLAIM', status: 'PENDING' }]);
    expect((await t.call('meera', 'GET', '/me/privacy')).json().requests[0]).toMatchObject({ kind: 'NOMINEE_CLAIM', status: 'PENDING' });
  });
});

describe('erasure with 48 hours notice', () => {
  it('schedules deletion 48 hours ahead, tells the person on every channel, and can be cancelled', async () => {
    const t = await setup();
    const r = await t.call('meera', 'POST', '/me/erasure');
    expect(r.statusCode).toBe(202);
    expect(r.json().dueAt).toBe(new Date(NOW + 48 * H).toISOString());
    expect(r.json().kept.map((k: any) => k.category).join()).toMatch(/Tax invoices/);
    expect(t.wa.sent[0]).toMatchObject({ to: '+919820000002', template: 'privacy_notice_v1' });
    expect(t.mail.sent[0]).toMatchObject({ to: 'meera@example.com' });
    expect(t.mail.sent[0]!.body).toContain('cancel');
    expect((await t.call('meera', 'POST', '/me/erasure')).statusCode).toBe(409);
    expect((await t.call('meera', 'DELETE', '/me/erasure')).statusCode).toBe(204);
    expect((await t.call('meera', 'DELETE', '/me/erasure')).statusCode).toBe(404);
    t.clock.t += 49 * H;
    expect((await t.call(null, 'POST', '/ops/erasures/run', undefined, ops)).json()).toEqual({ erased: 0, auditPurged: 0 });
    expect((await t.pg.query(`SELECT deleted_at FROM users WHERE user_id = '${U.meera}'`)).rows[0]).toEqual({ deleted_at: null });
  });
  it('does nothing before the notice period ends, then erases personal data and keeps what the law requires', async () => {
    const t = await setup();
    await t.pg.query(`INSERT INTO blackouts (user_id, starts_at, ends_at) VALUES ('${U.meera}', now(), now() + interval '1 day')`);
    await t.call('meera', 'PUT', '/me/nominee', { name: 'Dev', phone: '+919820000004', relationship: 'Friend' });
    await t.call('meera', 'POST', '/me/erasure');
    t.clock.t += 47 * H;
    expect((await t.call(null, 'POST', '/ops/erasures/run', undefined, ops)).json().erased).toBe(0);
    t.clock.t += 2 * H;
    expect((await t.call(null, 'POST', '/ops/erasures/run', undefined, ops)).json()).toEqual({ erased: 1, auditPurged: 0 });
    const u = (await t.pg.query<{ phone_e164: string; email: string | null; stage_name: string; legal_name: string | null }>(`SELECT phone_e164, email, stage_name, legal_name FROM users WHERE user_id = '${U.meera}'`)).rows[0]!;
    expect(u).toMatchObject({ email: null, stage_name: 'Deleted user', legal_name: null });
    expect(u.phone_e164).not.toBe('+919820000002');
    for (const tbl of ['gear_items', 'push_tokens', 'blackouts', 'nominees']) expect((await t.pg.query(`SELECT 1 FROM ${tbl} WHERE user_id = '${U.meera}'`)).rows).toHaveLength(0);
    expect((await t.pg.query(`SELECT 1 FROM workspace_members WHERE user_id = '${U.meera}' AND workspace_id = '${WB}'`)).rows).toHaveLength(0);
    expect((await t.pg.query(`SELECT 1 FROM dpdp_consent_logs WHERE user_id = '${U.meera}'`)).rows.length).toBeGreaterThan(0); // proof of consent is kept
    const a = (await t.pg.query<{ user_ref: string; deleted: any; kept: any[] }>(`SELECT user_ref, deleted, kept FROM deletion_audit`)).rows;
    expect(a).toHaveLength(1);
    expect(a[0]!.user_ref).toMatch(/^[0-9a-f]{64}$/);
    expect(a[0]!.user_ref).not.toContain(U.meera);
    expect(a[0]!.deleted).toMatchObject({ gear: 1, blackouts: 1, nominee: 1 });
    expect(a[0]!.kept.length).toBeGreaterThan(2);
    expect((await t.pg.query(`SELECT status FROM rights_requests WHERE kind = 'ERASURE'`)).rows).toEqual([{ status: 'DONE' }]);
  });
  it('keeps the deletion audit for a year and then purges it', async () => {
    const t = await setup();
    await t.call('meera', 'POST', '/me/erasure');
    t.clock.t += 49 * H;
    await t.privacy.runDueErasures();
    t.clock.t += 360 * 86_400_000;
    expect((await t.call(null, 'POST', '/ops/erasures/run', undefined, ops)).json().auditPurged).toBe(0);
    t.clock.t += 10 * 86_400_000;
    expect((await t.call(null, 'POST', '/ops/erasures/run', undefined, ops)).json().auditPurged).toBe(1);
  });
  it('refuses while the person is the only admin of a band that others belong to', async () => {
    const t = await setup();
    await t.pg.query(`UPDATE workspace_members SET role = 'ROLE_CREW' WHERE workspace_id = '${WB}' AND user_id = '${U.rohan}'`);
    const r = await t.call('meera', 'POST', '/me/erasure');
    expect(r.statusCode).toBe(409);
    expect(r.json().message).toMatch(/only admin of The Kaveri Collective/);
    expect((await t.pg.query(`SELECT 1 FROM rights_requests WHERE kind = 'ERASURE'`)).rows).toHaveLength(0);
  });
});

describe('breach response', () => {
  it('lists affected users by data category, sets a 72-hour deadline and notifies them on every channel', async () => {
    const t = await setup();
    const d = await t.call(null, 'POST', '/ops/breaches', { description: 'A report export was readable by the wrong people for an hour.', categories: ['CLIENT_CONTACTS'], detectedAt: '2026-12-01T05:00:00.000Z' }, ops);
    expect(d.statusCode).toBe(201);
    expect(d.json().reportDueAt).toBe('2026-12-04T05:00:00.000Z');
    expect(d.json().affected).toBe(2); // Meera and Rohan belong to the workspace that holds client contacts
    const n = await t.call(null, 'POST', `/ops/breaches/${d.json().id}/notify-users`, undefined, ops);
    expect(n.json()).toEqual({ notified: 2 });
    expect(t.wa.sent.map((s) => s.to).sort()).toEqual(['+919820000002', '+919820000003']);
    expect(t.mail.sent).toHaveLength(1); // only Meera has an email
    expect(t.mail.sent[0]!.body).toContain('client contacts');
    expect((await t.call('rohan', 'GET', '/me/privacy')).json().requests[0]).toMatchObject({ kind: 'BREACH_NOTICE' });
    expect((await t.call(null, 'POST', `/ops/breaches/${d.json().id}/notify-users`, undefined, ops)).statusCode).toBe(409);
    expect((await t.call(null, 'POST', `/ops/breaches/${d.json().id}/board-reported`, undefined, ops)).statusCode).toBe(204);
    expect((await t.pg.query(`SELECT board_reported_at IS NOT NULL AS b, users_notified FROM breach_incidents`)).rows).toEqual([{ b: true, users_notified: 2 }]);
  });
  it('records the tabletop drill and when the next one is due', async () => {
    const t = await setup();
    const r = await t.call(null, 'POST', '/ops/breach-drills', { summary: 'Walked through a lost-laptop scenario; notice sent in 3 hours.', heldOn: '2026-11-15' }, ops);
    expect(r.json()).toEqual({ nextDueOn: '2027-05-15' });
  });
  it('is only for operators', async () => {
    const t = await setup();
    expect((await t.call('meera', 'POST', '/ops/breaches', { description: 'x', categories: ['IDENTITY'] })).statusCode).toBe(401);
    expect((await t.call(null, 'POST', '/ops/breaches', { description: 'x', categories: ['IDENTITY'] }, { 'x-ops-token': 'wrong-token-value' })).statusCode).toBe(401);
    expect((await t.call(null, 'POST', '/ops/breaches', { description: 'x', categories: ['NOPE'] }, ops)).statusCode).toBe(400);
  });
});

describe('third parties', () => {
  it('takes a removal request from a non-user and, once checked, blanks their contact details', async () => {
    const t = await setup();
    const r = await t.call(null, 'POST', '/public/privacy/removal-requests', { phone: '098200 01234', email: 'accounts@percept.example', note: 'Please remove me' });
    expect(r.statusCode).toBe(202);
    expect((await t.pg.query(`SELECT phone FROM clients_promoters`)).rows).toEqual([{ phone: '+919820001234' }]); // nothing changes until it is checked
    const a = await t.call(null, 'POST', `/ops/removal-requests/${r.json().requestId}/apply`, undefined, ops);
    expect(a.json()).toEqual({ recordsChanged: 2 });
    expect((await t.pg.query(`SELECT phone, email FROM clients_promoters`)).rows).toEqual([{ phone: null, email: null }]);
    expect((await t.call(null, 'POST', `/ops/removal-requests/${r.json().requestId}/apply`, undefined, ops)).statusCode).toBe(409);
    expect((await t.call(null, 'POST', '/public/privacy/removal-requests', {})).statusCode).toBe(400);
  });
});
