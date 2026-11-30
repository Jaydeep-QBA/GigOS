import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { NotificationWorker, WHATSAPP_TEMPLATE } from '../src/notify/worker.js';
import type { PushMessage, PushResult, PushSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { buildServer } from '../src/server.js';

const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', arjun: '00000000-0000-4000-8000-0000000000a1' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const NOW = Date.parse('2026-12-01T05:00:00Z');

class FakePush implements PushSender {
  sent: PushMessage[] = [];
  next: (m: PushMessage) => PushResult = () => ({ ok: true, id: 'tk' });
  async send(ms: PushMessage[]) {
    this.sent.push(...ms);
    return ms.map((m) => this.next(m));
  }
}
class FakeWa implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  next: () => SendResult = () => ({ ok: true, id: 'wamid.1' });
  async sendTemplate(to: string, template: string, params: string[]) {
    this.sent.push({ to, template, params });
    return this.next();
  }
}

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES
      ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.arjun}', '+919820000001', 'Arjun', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.arjun}', 'ROLE_CREW');
  `);
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const tok: Record<string, string> = {};
  for (const [k, id] of Object.entries(U)) tok[k] = (await tokens.issue(id, NOW)).accessToken;
  const db = adaptPglite(pg);
  const app: FastifyInstance = buildServer({
    store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    devices: { db, tokens, now: () => NOW },
  });
  const call = (as: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object, headers: as ? { authorization: `Bearer ${tok[as]}` } : {} });
  const gig = (await call('meera', 'POST', '/gigs', {
    workspaceId: WB, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', cityIata: 'PNQ', status: 'CONFIRMED',
    soundcheckAt: '2026-12-14T17:00:00+05:30', setStartAt: '2026-12-14T20:30:00+05:30', setEndAt: '2026-12-14T21:45:00+05:30', curfewAt: '2026-12-14T22:00:00+05:30',
  })).json().gig.id as string;
  await pg.exec(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label) VALUES ('${gig}', '${WB}', '${U.rohan}', 'FOH'), ('${gig}', '${WB}', '${U.arjun}', 'Lead Guitar')`);
  const push = new FakePush();
  const wa = new FakeWa();
  const worker = new NotificationWorker(db, push, wa);
  const rows = async () => (await pg.query<{ u: string; channel: string; status: string; why: string | null; attempts: number; v: number }>(
    `SELECT right(user_id::text, 2) AS u, channel, status, COALESCE(skip_reason, last_error) AS why, attempts, version AS v FROM notifications ORDER BY version, u, channel`)).rows;
  const edit = (patch: object) => call('meera', 'PATCH', `/gigs/${gig}`, patch);
  return { pg, db, app, call, gig, push, wa, worker, rows, edit };
}

describe('device registration', () => {
  it('registers, validates and removes a push token', async () => {
    const t = await setup();
    expect((await t.call(null, 'POST', '/me/devices', { token: 'ExponentPushToken[abc]', platform: 'android' })).statusCode).toBe(401);
    expect((await t.call('rohan', 'POST', '/me/devices', { token: 'not-a-token', platform: 'android' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'POST', '/me/devices', { token: 'ExponentPushToken[abc]', platform: 'windows' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'POST', '/me/devices', { token: 'ExponentPushToken[abc]', platform: 'android' })).statusCode).toBe(204);
    expect((await t.call('rohan', 'POST', '/me/devices', { token: 'ExponentPushToken[abc]', platform: 'android' })).statusCode).toBe(204); // idempotent
    expect((await t.pg.query('SELECT 1 FROM push_tokens')).rows).toHaveLength(1);
    expect((await t.call('rohan', 'DELETE', `/me/devices/${encodeURIComponent('ExponentPushToken[abc]')}`)).statusCode).toBe(204);
    expect((await t.pg.query('SELECT 1 FROM push_tokens')).rows).toHaveLength(0);
  });
  it("one person cannot remove another person's device", async () => {
    const t = await setup();
    await t.call('rohan', 'POST', '/me/devices', { token: 'ExponentPushToken[r]', platform: 'ios' });
    await t.call('arjun', 'DELETE', `/me/devices/${encodeURIComponent('ExponentPushToken[r]')}`);
    expect((await t.pg.query('SELECT 1 FROM push_tokens')).rows).toHaveLength(1);
  });
});

describe('crew alerts end to end (US-04.06, FR-03.2)', () => {
  it('an edit alerts each crew member by push and WhatsApp with the before → after wording', async () => {
    const t = await setup();
    await t.call('rohan', 'POST', '/me/devices', { token: 'ExponentPushToken[rohan]', platform: 'android' });
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });

    expect(await t.rows()).toHaveLength(4); // 2 crew x 2 channels, queued by the database with the change
    expect(t.push.sent).toHaveLength(0); // nothing is sent until the worker runs
    expect(await t.worker.runOnce(new Date())).toEqual({ sent: 3, skipped: 1, failed: 0, retrying: 0 });

    expect(t.push.sent).toEqual([{ to: 'ExponentPushToken[rohan]', title: 'Day Sheet changed — Pune Arena Afterparty', body: '14 Dec 2026: Soundcheck 17:00 → 16:15. Open StageLedger to acknowledge.', data: { type: 'GIG_CHANGE', gigId: t.gig } }]);
    expect(t.wa.sent.map((s) => s.to).sort()).toEqual(['+919820000001', '+919820000003']);
    expect(t.wa.sent[0]).toMatchObject({ template: WHATSAPP_TEMPLATE, params: ['Pune Arena Afterparty', '14 Dec 2026', 'Soundcheck 17:00 → 16:15'] });
    expect((await t.rows()).filter((r) => r.channel === 'PUSH').map((r) => [r.u, r.status, r.why])).toEqual([['a1', 'SKIPPED', 'NO_DEVICE'], ['a3', 'SENT', null]]);
  });

  it('is idempotent: running the worker again, or twice at once, sends nothing more', async () => {
    const t = await setup();
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    const [a, b] = await Promise.all([t.worker.runOnce(new Date()), t.worker.runOnce(new Date())]);
    expect(a.sent + b.sent).toBe(2); // two WhatsApp messages, once each
    await t.worker.runOnce(new Date());
    expect(t.wa.sent).toHaveLength(2);
  });

  it('does not alert the person who read it first; a later alert carries every change they missed', async () => {
    const t = await setup();
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    await t.edit({ curfewAt: '2026-12-14T22:30:00+05:30' }); // second edit before the worker ever ran
    await t.call('rohan', 'POST', `/gigs/${t.gig}/ack`); // Rohan opens the app and reads both
    await t.worker.runOnce(new Date());
    const r = await t.rows();
    expect(r.filter((x) => x.u === 'a3').every((x) => x.status === 'SKIPPED' && x.why === 'ALREADY_ACKED')).toBe(true);
    expect(r.filter((x) => x.u === 'a1' && x.v === 2).every((x) => x.why === 'SUPERSEDED')).toBe(true);
    expect(t.wa.sent).toHaveLength(1); // only Arjun, once
    expect(t.wa.sent[0]!.params[2]).toBe('Soundcheck 17:00 → 16:15; Curfew 22:00 → 22:30');
  });

  it('announces a cancellation', async () => {
    const t = await setup();
    await t.call('meera', 'POST', `/gigs/${t.gig}/status`, { to: 'CANCELLED' });
    await t.worker.runOnce(new Date());
    expect(t.wa.sent[0]!.params[2]).toBe('Status Confirmed → Cancelled');
  });

  it('retries a temporary failure with growing delays, then succeeds', async () => {
    const t = await setup();
    let calls = 0;
    t.wa.next = () => (++calls === 1 ? { ok: false, permanent: false, error: 'HTTP 503' } : { ok: true, id: 'wamid.ok' });
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    const t0 = new Date();
    await t.worker.runOnce(t0);
    const waiting = (await t.rows()).filter((r) => r.channel === 'WHATSAPP' && r.status === 'PENDING');
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting[0]!.attempts).toBe(1);
    expect(await t.worker.runOnce(new Date(t0.getTime() + 10_000))).toMatchObject({ sent: 0 }); // not due yet (30 s back-off)
    await t.worker.runOnce(new Date(t0.getTime() + 31_000));
    expect((await t.rows()).filter((r) => r.channel === 'WHATSAPP').every((r) => r.status === 'SENT')).toBe(true);
  });

  it('gives up after five temporary failures and records why', async () => {
    const t = await setup();
    t.wa.next = () => ({ ok: false, permanent: false, error: 'HTTP 503' });
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    let now = Date.now();
    for (let i = 0; i < 6; i++) {
      await t.worker.runOnce(new Date(now));
      now += 600_000;
    }
    const wa = (await t.rows()).filter((r) => r.channel === 'WHATSAPP');
    expect(wa.every((r) => r.status === 'FAILED' && r.why === 'HTTP 503' && r.attempts === 5)).toBe(true);
    expect(t.wa.sent).toHaveLength(10); // 5 attempts x 2 people, never more
  });

  it('a permanent failure (bad number) fails at once without retrying', async () => {
    const t = await setup();
    t.wa.next = () => ({ ok: false, permanent: true, error: '131026: Message undeliverable' });
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    expect(await t.worker.runOnce(new Date())).toMatchObject({ failed: 2 });
    await t.worker.runOnce(new Date(Date.now() + 3_600_000));
    expect(t.wa.sent).toHaveLength(2);
  });

  it('switches off a device the push service reports as gone', async () => {
    const t = await setup();
    await t.call('rohan', 'POST', '/me/devices', { token: 'ExponentPushToken[dead]', platform: 'android' });
    t.push.next = () => ({ ok: false, permanent: true, error: 'DeviceNotRegistered', deviceGone: true });
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    await t.worker.runOnce(new Date());
    expect((await t.pg.query<{ disabled_at: string | null }>(`SELECT disabled_at FROM push_tokens`)).rows[0]!.disabled_at).not.toBeNull();
    expect((await t.rows()).find((r) => r.u === 'a3' && r.channel === 'PUSH')).toMatchObject({ status: 'SKIPPED', why: 'NO_DEVICE' });
    // the next change no longer tries the dead token
    t.push.sent.length = 0;
    await t.edit({ curfewAt: '2026-12-14T22:30:00+05:30' });
    await t.worker.runOnce(new Date());
    expect(t.push.sent).toHaveLength(0);
  });

  it('the bandleader sees how each alert was delivered, and who needs a phone call', async () => {
    const t = await setup();
    await t.call('rohan', 'POST', '/me/devices', { token: 'ExponentPushToken[rohan]', platform: 'android' });
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    await t.worker.runOnce(new Date());
    await t.call('rohan', 'POST', `/gigs/${t.gig}/ack`);
    const changedAt = Date.parse((await t.pg.query<{ at: string }>(`SELECT to_char(max(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at FROM gig_changes`)).rows[0]!.at);
    expect(Number.isNaN(changedAt)).toBe(false);
    const ds = new DaySheetRepo(t.db);

    const soon = await ds.daySheet(U.meera, t.gig, new Date(changedAt + 5 * 60_000));
    const arjun = soon.crew!.find((c) => c.name === 'Arjun')!;
    const rohan = soon.crew!.find((c) => c.name === 'Rohan')!;
    expect(arjun.alerts).toEqual({ PUSH: { status: 'SKIPPED', reason: 'NO_DEVICE' }, WHATSAPP: { status: 'SENT', reason: null } });
    expect(rohan).toMatchObject({ acknowledged: true, needsCall: false, alerts: { PUSH: { status: 'SENT' }, WHATSAPP: { status: 'SENT' } } });
    expect(arjun.needsCall).toBe(false); // only 5 minutes

    const later = await ds.daySheet(U.meera, t.gig, new Date(changedAt + 31 * 60_000));
    expect(later.crew!.find((c) => c.name === 'Arjun')!.needsCall).toBe(true); // hasn't acknowledged after 30 minutes
    expect(later.crew!.find((c) => c.name === 'Rohan')!.needsCall).toBe(false);
  });

  it('crew never see delivery details of other people', async () => {
    const t = await setup();
    await t.edit({ soundcheckAt: '2026-12-14T16:15:00+05:30' });
    expect((await t.call('rohan', 'GET', `/gigs/${t.gig}/daysheet`)).json().crew).toBeUndefined();
  });
});
