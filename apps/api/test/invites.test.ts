import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryOtpStore, OtpService } from '../src/auth/otp.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { UserRepo } from '../src/auth/users.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { LineupRepo } from '../src/gigs/lineup.js';
import { GigRepo } from '../src/gigs/repo.js';
import { InviteWorker, INVITE_TEMPLATE } from '../src/notify/invites.js';
import { Msg91SmsSender, type SendResult, type SmsSender, type WhatsAppSender } from '../src/notify/senders.js';
import { buildServer } from '../src/server.js';
import { WorkspaceRepo } from '../src/workspaces/repo.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = {
  meera: '00000000-0000-4000-8000-0000000000a2', // band owner / admin
  rohan: '00000000-0000-4000-8000-0000000000a3', // crew
  arjun: '00000000-0000-4000-8000-0000000000a1', // second admin candidate
  outsider: '00000000-0000-4000-8000-0000000000a9',
};
const PHONES: Record<string, string> = { meera: '+919820000002', rohan: '+919820000003', arjun: '+919820000001', outsider: '+919820000009' };

class FakeWa implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  next: () => SendResult = () => ({ ok: true, id: 'wamid' });
  async sendTemplate(to: string, template: string, params: string[]) {
    this.sent.push({ to, template, params });
    return this.next();
  }
}
class FakeSms implements SmsSender {
  sent: { to: string; vars: string[] }[] = [];
  next: () => SendResult = () => ({ ok: true, id: 'sms' });
  async send(to: string, vars: string[]) {
    this.sent.push({ to, vars });
    return this.next();
  }
}

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES
      ('${U.meera}', '${PHONES.meera}', 'Meera', '1990-01-01'), ('${U.rohan}', '${PHONES.rohan}', 'Rohan', '1990-01-01'),
      ('${U.arjun}', '${PHONES.arjun}', 'Arjun', '1990-01-01'), ('${U.outsider}', '${PHONES.outsider}', 'Outsider', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('00000000-0000-4000-8000-0000000000b1', 'SOLO', 'Arjun personal', '${U.arjun}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('00000000-0000-4000-8000-0000000000b1', '${U.arjun}', 'ROLE_SOLO');
  `);
  const db = adaptPglite(pg);
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const tok: Record<string, string> = {};
  for (const [k, id] of Object.entries(U)) tok[k] = (await tokens.issue(id, NOW)).accessToken;
  const codes: string[] = [];
  const app: FastifyInstance = buildServer({
    store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    auth: { otp: new OtpService(new MemoryOtpStore(), { whatsapp: async (_p, c) => (codes.push(c), 'sent'), sms: async (_p, c) => (codes.push(c), 'sent') }, { secret: 'o' }), tokens, users: new UserRepo(db), ipSecret: 'i', now: () => NOW },
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    workspaces: { workspaces: new WorkspaceRepo(db), lineup: new LineupRepo(db), tokens, now: () => NOW },
  });
  const call = (as: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object, headers: as ? { authorization: `Bearer ${tok[as]}` } : {} });
  const wa = new FakeWa();
  const sms = new FakeSms();
  const worker = new InviteWorker(db, wa, sms);
  const band = (await call('meera', 'POST', '/workspaces', { name: 'The Kaveri Collective' })).json().id as string;
  // Rohan is already a crew member (added directly, as if he had accepted earlier)
  await pg.exec(`INSERT INTO workspace_members (workspace_id, user_id, role, default_instrument, default_fee_paise) VALUES ('${band}', '${U.rohan}', 'ROLE_CREW', 'FOH', 1200000)`);
  const inv = (as: string, body: object, ws = band) => call(as, 'POST', `/workspaces/${ws}/invites`, body);
  /** A brand-new person signs up with the given number through the real OTP flow. */
  const signUp = async (phone: string, name: string) => {
    await call(null, 'POST', '/auth/otp/request', { phone });
    const v = (await call(null, 'POST', '/auth/otp/verify', { phone, code: codes.at(-1) })).json();
    const r = (await call(null, 'POST', '/auth/signup', { signupToken: v.signupToken, dob: '1995-05-05', stageName: name, language: 'en', consents: { CORE_ACCOUNT: true } })).json();
    tok[name] = r.accessToken;
    return name;
  };
  return { pg, db, app, call, band, inv, wa, sms, worker, signUp, tok };
}

describe('creating a band', () => {
  it('the creator becomes its admin', async () => {
    const t = await setup();
    const m = (await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json();
    expect(m).toMatchObject({ role: 'ROLE_ADMIN', canManage: true });
    expect(m.members.find((x: { isMe: boolean }) => x.isMe)).toMatchObject({ name: 'Meera', role: 'ROLE_ADMIN' });
  });
  it('needs sign-in and a name; a personal workspace cannot be created this way', async () => {
    const t = await setup();
    expect((await t.call(null, 'POST', '/workspaces', { name: 'x' })).statusCode).toBe(401);
    expect((await t.call('meera', 'POST', '/workspaces', { name: '  ' })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', '/workspaces', { name: 'x', type: 'SOLO' })).statusCode).toBe(400);
  });
});

describe('inviting (US-00.04)', () => {
  it('an admin invites by phone number in any common format; the number is normalised', async () => {
    const t = await setup();
    const r = await t.inv('meera', { phone: '98200 77001', role: 'ROLE_CREW', instrument: 'Drums', defaultFeePaise: 1800000 });
    expect(r.statusCode).toBe(201);
    const list = (await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json().invites;
    expect(list).toEqual([expect.objectContaining({ phone: '+919820077001', role: 'ROLE_CREW', instrument: 'Drums', defaultFeePaise: 1800000, status: 'PENDING', delivery: { status: 'PENDING', channel: 'WHATSAPP', error: null } })]);
  });
  it('rejects bad numbers, crew inviters, strangers, and bandmates in a personal workspace', async () => {
    const t = await setup();
    expect((await t.inv('meera', { phone: '12345', role: 'ROLE_CREW' })).statusCode).toBe(400);
    expect((await t.inv('rohan', { phone: '9820077002', role: 'ROLE_CREW' })).statusCode).toBe(403);
    expect((await t.inv('outsider', { phone: '9820077002', role: 'ROLE_CREW' })).statusCode).toBe(404); // cannot even tell it exists
    const solo = '00000000-0000-4000-8000-0000000000b1';
    const r = await t.inv('arjun', { phone: '9820077003', role: 'ROLE_CREW' }, solo);
    expect(r.statusCode).toBe(400);
    expect((await t.inv('arjun', { phone: '9820077003', role: 'ROLE_CA_READONLY' }, solo)).statusCode).toBe(201); // but an accountant is fine
  });
  it('refuses duplicates, existing members, and a second accountant', async () => {
    const t = await setup();
    await t.inv('meera', { phone: '9820077004', role: 'ROLE_CREW' });
    expect((await t.inv('meera', { phone: '9820077004', role: 'ROLE_ADMIN' })).json().error).toBe('DUPLICATE_INVITE');
    expect((await t.inv('meera', { phone: PHONES.rohan, role: 'ROLE_CREW' })).json().error).toBe('ALREADY_MEMBER');
    expect((await t.inv('meera', { phone: '9820077005', role: 'ROLE_CA_READONLY' })).statusCode).toBe(201);
    expect((await t.inv('meera', { phone: '9820077006', role: 'ROLE_CA_READONLY' })).json().error).toBe('CA_SEAT_TAKEN');
  });
  it('an invitation can be withdrawn, after which the number can be invited again', async () => {
    const t = await setup();
    const id = (await t.inv('meera', { phone: '9820077007', role: 'ROLE_CREW' })).json().id;
    expect((await t.call('rohan', 'DELETE', `/workspaces/${t.band}/invites/${id}`)).statusCode).toBe(403);
    expect((await t.call('meera', 'DELETE', `/workspaces/${t.band}/invites/${id}`)).statusCode).toBe(204);
    expect((await t.call('meera', 'DELETE', `/workspaces/${t.band}/invites/${id}`)).statusCode).toBe(404);
    expect((await t.inv('meera', { phone: '9820077007', role: 'ROLE_CREW' })).statusCode).toBe(201);
  });
});

describe('delivering the invitation (WhatsApp first, SMS as a fallback)', () => {
  it('sends the Utility template with inviter, band and role', async () => {
    const t = await setup();
    await t.inv('meera', { phone: '9820077010', role: 'ROLE_CREW' });
    expect(await t.worker.runOnce(new Date())).toEqual({ sent: 1, fallbacks: 0, failed: 0, retrying: 0 });
    expect(t.wa.sent).toEqual([{ to: '+919820077010', template: INVITE_TEMPLATE, params: ['Meera', 'The Kaveri Collective', 'crew member'] }]);
    expect(t.sms.sent).toHaveLength(0);
    expect((await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json().invites[0].delivery.status).toBe('SENT');
    await t.worker.runOnce(new Date());
    expect(t.wa.sent).toHaveLength(1); // not sent twice
  });
  it('falls back to SMS at once when WhatsApp cannot reach the number', async () => {
    const t = await setup();
    t.wa.next = () => ({ ok: false, permanent: true, error: '131026: Message undeliverable' });
    await t.inv('meera', { phone: '9820077011', role: 'ROLE_ADMIN' });
    expect(await t.worker.runOnce(new Date())).toMatchObject({ fallbacks: 1 });
    expect(await t.worker.runOnce(new Date())).toMatchObject({ sent: 1 });
    expect(t.sms.sent).toEqual([{ to: '+919820077011', vars: ['Meera', 'The Kaveri Collective', 'band admin'] }]);
    const d = (await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json().invites[0].delivery;
    expect(d).toMatchObject({ status: 'SENT', channel: 'SMS' });
  });
  it('retries a temporary WhatsApp failure with back-off, and after five tries switches to SMS', async () => {
    const t = await setup();
    t.wa.next = () => ({ ok: false, permanent: false, error: 'HTTP 503' });
    await t.inv('meera', { phone: '9820077012', role: 'ROLE_CREW' });
    let now = Date.now();
    const first = await t.worker.runOnce(new Date(now));
    expect(first.retrying).toBe(1);
    expect((await t.worker.runOnce(new Date(now + 5_000))).retrying).toBe(0); // not due yet
    for (let i = 0; i < 8; i++) {
      now += 600_000;
      await t.worker.runOnce(new Date(now));
    }
    expect(t.wa.sent).toHaveLength(5); // five attempts, never more
    expect(t.sms.sent).toHaveLength(1);
  });
  it('marks the invitation FAILED when SMS also fails permanently, so the admin knows to tell them in person', async () => {
    const t = await setup();
    t.wa.next = () => ({ ok: false, permanent: true, error: 'no WhatsApp' });
    t.sms.next = () => ({ ok: false, permanent: true, error: 'invalid number' });
    await t.inv('meera', { phone: '9820077013', role: 'ROLE_CREW' });
    for (let i = 0; i < 3; i++) await t.worker.runOnce(new Date());
    expect((await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json().invites[0].delivery).toMatchObject({ status: 'FAILED', channel: 'SMS', error: 'invalid number' });
  });
  it('never messages someone whose invitation was withdrawn', async () => {
    const t = await setup();
    const id = (await t.inv('meera', { phone: '9820077014', role: 'ROLE_CREW' })).json().id;
    await t.call('meera', 'DELETE', `/workspaces/${t.band}/invites/${id}`);
    await t.worker.runOnce(new Date());
    expect(t.wa.sent).toHaveLength(0);
  });
});

describe('the MSG91 SMS sender', () => {
  const mk = (status: number, body: unknown) => {
    const calls: { url: string; init: { headers: Record<string, string>; body: string } }[] = [];
    const s = new Msg91SmsSender({ authKey: 'K', templateId: 'T1', fetchImpl: async (url, init) => (calls.push({ url, init }), { status, json: async () => body }) });
    return { s, calls };
  };
  it('sends the registered template with var1..var3 to the digits-only number', async () => {
    const { s, calls } = mk(200, { type: 'success', message: 'req-1' });
    expect(await s.send('+919820077010', ['Meera', 'The Kaveri Collective', 'crew member'])).toEqual({ ok: true, id: 'req-1' });
    expect(calls[0]!.init.headers.authkey).toBe('K');
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ template_id: 'T1', short_url: '0', recipients: [{ mobiles: '919820077010', var1: 'Meera', var2: 'The Kaveri Collective', var3: 'crew member' }] });
  });
  it('reports provider errors, throttling and network failures correctly', async () => {
    expect(await mk(200, { type: 'error', message: 'Template not found' }).s.send('+91', [])).toEqual({ ok: false, permanent: true, error: 'Template not found' });
    expect(await mk(503, {}).s.send('+91', [])).toMatchObject({ ok: false, permanent: false });
    const down = new Msg91SmsSender({ authKey: 'K', templateId: 'T', fetchImpl: async () => { throw new Error('timeout'); } });
    expect(await down.send('+91', [])).toMatchObject({ ok: false, permanent: false });
  });
});

describe('joining through an invitation — the whole journey', () => {
  it('a brand-new person is invited by number, signs up with it, accepts, and is a crew member', async () => {
    const t = await setup();
    await t.inv('meera', { phone: '9820066001', role: 'ROLE_CREW', instrument: 'Bass', defaultFeePaise: 2000000 });
    const kabir = await t.signUp('9820066001', 'Kabir'); // no account existed when invited
    const mine = (await t.call(kabir, 'GET', '/me/invitations')).json().invitations;
    expect(mine).toEqual([expect.objectContaining({ workspaceName: 'The Kaveri Collective', role: 'ROLE_CREW', roleLabel: 'crew member', instrument: 'Bass', inviter: 'Meera', workspaceType: 'BAND' })]);

    const joined = await t.call(kabir, 'POST', `/me/invitations/${mine[0].id}/accept`);
    expect(joined.json().workspaceId).toBe(t.band);
    expect((await t.call(kabir, 'GET', '/me/invitations')).json().invitations).toEqual([]);
    const ws = (await t.call(kabir, 'GET', '/me/workspaces')).json().workspaces.map((w: { name: string; role: string }) => [w.name, w.role]).sort();
    expect(ws).toEqual([['Kabir — personal', 'ROLE_SOLO'], ['The Kaveri Collective', 'ROLE_CREW']]); // personal workspace plus the band
    // the admin now sees him as a member, with the fee they offered, and no pending invite
    const m = (await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json();
    expect(m.members.find((x: { name: string }) => x.name === 'Kabir')).toMatchObject({ role: 'ROLE_CREW', instrument: 'Bass', defaultFeePaise: 2000000 });
    expect(m.invites).toEqual([]);
  });
  it('only the person at that number can accept; others get nothing', async () => {
    const t = await setup();
    await t.inv('meera', { phone: '9820066002', role: 'ROLE_CREW' });
    const kabir = await t.signUp('9820066002', 'Kabir2');
    const id = (await t.call(kabir, 'GET', '/me/invitations')).json().invitations[0].id;
    expect((await t.call('outsider', 'GET', '/me/invitations')).json().invitations).toEqual([]);
    expect((await t.call('outsider', 'POST', `/me/invitations/${id}/accept`)).json().error).toBe('INVITE_INVALID');
    expect((await t.call('outsider', 'POST', `/me/invitations/${id}/decline`)).statusCode).toBe(409);
    expect((await t.call(kabir, 'POST', `/me/invitations/${id}/accept`)).statusCode).toBe(200);
    expect((await t.call(kabir, 'POST', `/me/invitations/${id}/accept`)).json().error).toBe('INVITE_INVALID'); // not twice
  });
  it('declining leaves no trace in the band', async () => {
    const t = await setup();
    await t.inv('meera', { phone: '9820066003', role: 'ROLE_ADMIN' });
    const p = await t.signUp('9820066003', 'Pass');
    const id = (await t.call(p, 'GET', '/me/invitations')).json().invitations[0].id;
    expect((await t.call(p, 'POST', `/me/invitations/${id}/decline`)).statusCode).toBe(204);
    expect((await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json().members.map((x: { name: string }) => x.name)).not.toContain('Pass');
  });
  it('an invited accountant gets read-only access to the invoice register but never gigs', async () => {
    const t = await setup();
    await t.inv('meera', { phone: '9820066004', role: 'ROLE_CA_READONLY' });
    const ca = await t.signUp('9820066004', 'CA');
    const id = (await t.call(ca, 'GET', '/me/invitations')).json().invitations[0].id;
    await t.call(ca, 'POST', `/me/invitations/${id}/accept`);
    await t.call('meera', 'POST', '/gigs', { workspaceId: t.band, title: 'Secret gig', eventDate: '2026-12-20' });
    expect((await t.call(ca, 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs).toEqual([]);
    expect((await t.call(ca, 'POST', `/workspaces/${t.band}/invites`, { phone: '9820066005', role: 'ROLE_CREW' })).statusCode).toBe(403);
  });
});

describe('who can see what in the member list', () => {
  it('crew see names, roles and instruments — never fees or pending invitations', async () => {
    const t = await setup();
    await t.inv('meera', { phone: '9820066006', role: 'ROLE_CREW' });
    const m = (await t.call('rohan', 'GET', `/workspaces/${t.band}/members`)).json();
    expect(m).toMatchObject({ role: 'ROLE_CREW', canManage: false });
    expect(m.members.map((x: { name: string }) => x.name).sort()).toEqual(['Meera', 'Rohan']);
    expect(JSON.stringify(m)).not.toContain('defaultFeePaise');
    expect(m.invites).toBeUndefined();
    expect(JSON.stringify(m)).not.toContain('9820066006');
    expect((await t.call('outsider', 'GET', `/workspaces/${t.band}/members`)).statusCode).toBe(404);
  });
});

describe('managing members', () => {
  it('promotes crew to admin, edits instrument and fee, but not the owner or accountant roles', async () => {
    const t = await setup();
    expect((await t.call('meera', 'PATCH', `/workspaces/${t.band}/members/${U.rohan}`, { role: 'ROLE_ADMIN', instrument: 'FOH & lights', defaultFeePaise: 1500000 })).statusCode).toBe(204);
    const m = (await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json().members.find((x: { name: string }) => x.name === 'Rohan');
    expect(m).toMatchObject({ role: 'ROLE_ADMIN', instrument: 'FOH & lights', defaultFeePaise: 1500000 });
    expect((await t.call('rohan', 'PATCH', `/workspaces/${t.band}/members/${U.meera}`, { role: 'ROLE_CREW' })).statusCode).toBe(204); // now an admin himself
    // Rohan is now the only admin: he cannot demote himself, and Meera (now crew) can no longer manage anything.
    expect((await t.call('rohan', 'PATCH', `/workspaces/${t.band}/members/${U.rohan}`, { role: 'ROLE_CREW' })).json().error).toBe('LAST_ADMIN');
    expect((await t.call('meera', 'PATCH', `/workspaces/${t.band}/members/${U.rohan}`, { role: 'ROLE_CREW' })).statusCode).toBe(403);
  });
  it('crew cannot change or remove anyone', async () => {
    const t = await setup();
    expect((await t.call('rohan', 'PATCH', `/workspaces/${t.band}/members/${U.meera}`, { role: 'ROLE_CREW' })).statusCode).toBe(403);
    expect((await t.call('rohan', 'DELETE', `/workspaces/${t.band}/members/${U.meera}`)).statusCode).toBe(403);
  });
  it('the only admin cannot leave or be removed', async () => {
    const t = await setup();
    expect((await t.call('meera', 'DELETE', `/workspaces/${t.band}/members/${U.meera}`)).json().error).toBe('LAST_ADMIN');
  });
  it('removing a member, or leaving, takes them off future gigs and stops their alerts', async () => {
    const t = await setup();
    const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: t.band, title: 'Pune', eventDate: '2026-12-14', cityIata: 'PNQ', status: 'CONFIRMED', soundcheckAt: '2026-12-14T17:00:00+05:30' })).json().gig.id;
    await t.call('meera', 'POST', `/gigs/${gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH', payoutPaise: 1200000 });
    expect((await t.call('rohan', 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs).toHaveLength(1);

    expect((await t.call('meera', 'DELETE', `/workspaces/${t.band}/members/${U.rohan}`)).statusCode).toBe(204);
    expect((await t.call('rohan', 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs).toEqual([]);
    expect((await t.call('rohan', 'GET', `/workspaces/${t.band}/members`)).statusCode).toBe(404);
    expect((await t.pg.query('SELECT 1 FROM gig_lineup_splits')).rows).toHaveLength(0);
    await t.call('meera', 'PATCH', `/gigs/${gig}`, { soundcheckAt: '2026-12-14T16:15:00+05:30' });
    expect((await t.pg.query('SELECT 1 FROM notifications')).rows).toHaveLength(0);
  });
  it('a member can leave on their own', async () => {
    const t = await setup();
    expect((await t.call('rohan', 'DELETE', `/workspaces/${t.band}/members/${U.rohan}`)).statusCode).toBe(204);
    expect((await t.call('meera', 'GET', `/workspaces/${t.band}/members`)).json().members.map((x: { name: string }) => x.name)).toEqual(['Meera']);
  });
});

describe('putting people on a gig and answering the offer (US-03.12)', () => {
  async function withGig() {
    const t = await setup();
    const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: t.band, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', cityIata: 'PNQ', status: 'CONFIRMED', soundcheckAt: '2026-12-14T17:00:00+05:30', grossFeePaise: 12_500_000 })).json().gig.id as string;
    return { ...t, gig };
  }
  it('the admin builds the lineup with each person’s payout; nobody else can', async () => {
    const t = await withGig();
    // A crew member who is not on the gig cannot even see it (404); one who is on it can see it but not change the lineup (403).
    expect((await t.call('rohan', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH' })).statusCode).toBe(404);
    expect((await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH', payoutPaise: 1200000 })).statusCode).toBe(201);
    expect((await t.call('rohan', 'DELETE', `/gigs/${t.gig}/lineup/00000000-0000-4000-8000-000000000999`)).statusCode).toBe(403);
    expect((await t.call('rohan', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'Extra' })).statusCode).toBe(403);
    expect((await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH' })).json().error).toBe('DUPLICATE');
    expect((await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.outsider, roleLabel: 'Lead' })).json().error).toBe('INVALID'); // not a member
  });
  it('the accountant cannot be put on a gig', async () => {
    const t = await withGig();
    await t.inv('meera', { phone: '9820066010', role: 'ROLE_CA_READONLY' });
    const ca = await t.signUp('9820066010', 'CA3');
    const id = (await t.call(ca, 'GET', '/me/invitations')).json().invitations[0].id;
    await t.call(ca, 'POST', `/me/invitations/${id}/accept`);
    const caId = (await t.pg.query<{ user_id: string }>(`SELECT user_id FROM users WHERE stage_name = 'CA3'`)).rows[0]!.user_id;
    expect((await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: caId, roleLabel: 'Keys' })).json().error).toBe('INVALID');
  });
  it('crew see their own offer and payout — and no one else’s — on the calendar and in the lineup', async () => {
    const t = await withGig();
    await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH', payoutPaise: 1200000 });
    await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.meera, roleLabel: 'Vocals', payoutPaise: 3000000 });
    const g = (await t.call('rohan', 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs[0];
    expect(g).toMatchObject({ myOffer: 'PENDING', myPayoutPaise: 1200000, grossFeePaise: null });
    const l = (await t.call('rohan', 'GET', `/gigs/${t.gig}/lineup`)).json().lineup;
    expect(l.map((x: { name: string; payoutPaise: number }) => [x.name, x.payoutPaise])).toEqual([['Rohan', 1200000]]); // only his own row
    expect((await t.call('meera', 'GET', `/gigs/${t.gig}/lineup`)).json().lineup).toHaveLength(2);
  });
  it('accepting and declining update the bandleader’s view; a decline suggests blocking the date', async () => {
    const t = await withGig();
    await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH', payoutPaise: 1200000 });
    expect((await t.call('rohan', 'POST', `/gigs/${t.gig}/respond`, { answer: 'ACCEPTED' })).json()).toEqual({ status: 'ACCEPTED', suggestBlackout: false });
    expect((await t.call('meera', 'GET', `/gigs/${t.gig}/lineup`)).json().lineup[0].offerStatus).toBe('ACCEPTED');
    expect((await t.call('rohan', 'POST', `/gigs/${t.gig}/respond`, { answer: 'DECLINED' })).json()).toEqual({ status: 'DECLINED', suggestBlackout: true });
    expect((await t.call('meera', 'GET', `/gigs/${t.gig}/lineup`)).json().lineup[0].offerStatus).toBe('DECLINED');
    expect((await t.call('rohan', 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs[0].myOffer).toBe('DECLINED');
  });
  it('someone not on the gig cannot respond to it; crew cannot touch money while answering', async () => {
    const t = await withGig();
    expect((await t.call('rohan', 'POST', `/gigs/${t.gig}/respond`, { answer: 'ACCEPTED' })).statusCode).toBe(404);
    await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH', payoutPaise: 1200000 });
    await t.call('rohan', 'POST', `/gigs/${t.gig}/respond`, { answer: 'ACCEPTED' });
    expect((await t.pg.query<{ p: string }>(`SELECT payout_paise::text AS p FROM gig_lineup_splits`)).rows[0]!.p).toBe('1200000');
  });
  it('a declined person stops receiving change alerts; the others still do', async () => {
    const t = await withGig();
    await t.pg.exec(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${t.band}', '${U.arjun}', 'ROLE_CREW')`);
    await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.rohan, roleLabel: 'FOH', payoutPaise: 1 });
    await t.call('meera', 'POST', `/gigs/${t.gig}/lineup`, { memberId: U.arjun, roleLabel: 'Guitar', payoutPaise: 1 });
    await t.call('rohan', 'POST', `/gigs/${t.gig}/respond`, { answer: 'DECLINED' });
    await t.call('meera', 'PATCH', `/gigs/${t.gig}`, { soundcheckAt: '2026-12-14T16:15:00+05:30' });
    const who = (await t.pg.query<{ u: string }>(`SELECT DISTINCT right(user_id::text, 2) AS u FROM notifications`)).rows.map((r) => r.u);
    expect(who).toEqual(['a1']);
  });
});
