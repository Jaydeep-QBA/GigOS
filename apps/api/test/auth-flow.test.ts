import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { addDays, todayIST } from '@stageledger/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { buildServer } from '../src/server.js';
import { MemoryOtpStore, OtpService } from '../src/auth/otp.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { UserRepo } from '../src/auth/users.js';
import { adaptPglite } from '../src/dev-db.js';

const adapt = adaptPglite;

const PHONE = '9820001234';
const E164 = '+919820001234';

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  const codes: string[] = [];
  const channels: string[] = [];
  const clock = { t: Date.parse('2026-12-01T10:00:00Z') };
  const app: FastifyInstance = buildServer({
    store: new MemoryEvidenceStore(),
    repo: new MemoryEvidenceRepo(),
    whatsapp: { appSecret: 's', verifyToken: 'v' },
    resolveWorkspace: async () => null,
    enqueue: async () => {},
    auth: {
      otp: new OtpService(
        new MemoryOtpStore(),
        {
          whatsapp: async (_p, c) => (codes.push(c), channels.push('WA'), 'sent'),
          sms: async (_p, c) => (codes.push(c), channels.push('SMS'), 'sent'),
        },
        { secret: 'otp-secret' },
      ),
      tokens: new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' }),
      users: new UserRepo(adapt(pg)),
      ipSecret: 'ip-secret',
      now: () => clock.t,
    },
  });
  const post = (url: string, body: unknown, token?: string) =>
    app.inject({ method: 'POST', url, payload: body as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const verified = async (phone = PHONE) => {
    await post('/auth/otp/request', { phone });
    return post('/auth/otp/verify', { phone, code: codes.at(-1) });
  };
  return { pg, app, post, codes, channels, verified, clock };
}

const allGranted = { CORE_ACCOUNT: true, INGESTION_AI: true, VOICE_TRANSCRIPTION: true, GOOGLE_CALENDAR: true, CLIENT_PAYMENT_REMINDERS: true, PRODUCT_ANALYTICS: true };

describe('consent notice (US-01.01)', () => {
  it('serves every purpose in English and Hindi, none pre-ticked, only core required', async () => {
    const { app } = await setup();
    for (const lang of ['en', 'hi']) {
      const body = (await app.inject({ method: 'GET', url: `/consent-notice?lang=${lang}` })).json();
      expect(body.language).toBe(lang);
      expect(body.purposes).toHaveLength(6);
      expect(body.purposes.every((p: { preTicked: boolean }) => p.preTicked === false)).toBe(true);
      expect(body.purposes.filter((p: { required: boolean }) => p.required).map((p: { code: string }) => p.code)).toEqual(['CORE_ACCOUNT']);
    }
    const hi = (await app.inject({ method: 'GET', url: '/consent-notice?lang=hi' })).json();
    expect(hi.purposes[0].title).toMatch(/[ऀ-ॿ]/); // Devanagari
  });
});

describe('sign-in and sign-up (US-00.01, 00.02, 01.01, 01.02)', () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    t = await setup();
  });

  it('rejects a malformed number before sending anything', async () => {
    const r = await t.post('/auth/otp/request', { phone: '12345' });
    expect(r.statusCode).toBe(400);
    expect(t.codes).toHaveLength(0);
  });

  it('a new user: OTP → NEEDS_SIGNUP → signup creates user, Personal workspace and consent rows, and signs in', async () => {
    const v = await t.verified();
    expect(v.json().status).toBe('NEEDS_SIGNUP');
    expect(t.channels).toEqual(['WA']);

    const res = await t.post('/auth/signup', {
      signupToken: v.json().signupToken,
      dob: '1995-04-12',
      stageName: 'Arjun M',
      language: 'hi',
      consents: { ...allGranted, PRODUCT_ANALYTICS: false },
    });
    expect(res.statusCode).toBe(201);
    const { accessToken } = res.json();

    const user = (await t.pg.query<{ user_id: string }>(`SELECT user_id FROM users WHERE phone_e164 = $1`, [E164])).rows[0]!;
    const ws = await t.pg.query(`SELECT w.type, m.role FROM workspaces w JOIN workspace_members m USING (workspace_id) WHERE m.user_id = $1`, [user.user_id]);
    expect(ws.rows).toEqual([{ type: 'SOLO', role: 'ROLE_SOLO' }]);

    const log = await t.pg.query<{ purpose_code: string; action: string; notice_language: string; notice_version: string; ip_hash: string | null }>(
      `SELECT purpose_code, action, notice_language, notice_version, ip_hash FROM dpdp_consent_logs WHERE user_id = $1 ORDER BY seq`, [user.user_id]);
    expect(log.rows).toHaveLength(6);
    expect(log.rows.find((r) => r.purpose_code === 'PRODUCT_ANALYTICS')!.action).toBe('WITHDRAWN');
    expect(log.rows.filter((r) => r.action === 'GRANTED')).toHaveLength(5);
    expect(new Set(log.rows.map((r) => r.notice_language))).toEqual(new Set(['hi']));
    expect(log.rows[0]!.ip_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(log.rows)).not.toContain('127.0.0.1'); // raw IP never stored

    const me = await t.app.inject({ method: 'GET', url: '/me/consents', headers: { authorization: `Bearer ${accessToken}` } });
    expect(me.json().purposes.INGESTION_AI.granted).toBe(true);
    expect(me.json().purposes.PRODUCT_ANALYTICS.granted).toBe(false);
  });

  it('an existing user signs straight in', async () => {
    const first = await t.verified();
    await t.post('/auth/signup', { signupToken: first.json().signupToken, dob: '1990-01-01', language: 'en', consents: allGranted });
    const again = await t.verified();
    expect(again.json().status).toBe('SIGNED_IN');
    expect(again.json().accessToken).toBeTruthy();
  });

  it('blocks under-18 sign-up and stores nothing about them — not even the phone number', async () => {
    const v = await t.verified();
    const res = await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: '2008-12-02', language: 'en', consents: allGranted });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('AGE_GATE');
    for (const table of ['users', 'workspaces', 'workspace_members', 'dpdp_consent_logs']) {
      expect((await t.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n).toBe(0);
    }
  });

  it('allows someone who turns 18 today, and refuses someone who turns 18 tomorrow', async () => {
    t.clock.t = Date.now(); // the database trigger also checks age against the real clock
    const today = todayIST(new Date(t.clock.t));
    const [y, m, d] = today.split('-').map(Number) as [number, number, number];
    const bornOn = (offsetDays: number) => addDays(`${y - 18}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, offsetDays);
    const v = await t.verified();
    const tomorrow = await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: bornOn(1), language: 'en', consents: allGranted });
    expect(tomorrow.statusCode).toBe(403);
    const res = await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: bornOn(0), language: 'en', consents: allGranted });
    expect(res.statusCode).toBe(201);
  });

  it('the database trigger is a backstop that returns 403, not 500, if the app clock is wrong', async () => {
    // Independent of today's date: the app's clock is set decades ahead, so the app believes this person is an adult,
    // while the database's own (real) clock knows the birth date is in the future / under 18.
    t.clock.t = Date.parse('2060-06-01T00:00:00Z');
    const v = await t.verified();
    const res = await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: '2040-01-01', language: 'en', consents: allGranted });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('AGE_GATE');
    expect((await t.pg.query<{ n: number }>('SELECT count(*)::int AS n FROM users')).rows[0]!.n).toBe(0);
  });

  it('refuses sign-up without core consent and creates nothing', async () => {
    const v = await t.verified();
    const res = await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: '1990-01-01', language: 'en', consents: { ...allGranted, CORE_ACCOUNT: false } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('CORE_CONSENT_REQUIRED');
    expect((await t.pg.query<{ n: number }>('SELECT count(*)::int AS n FROM users')).rows[0]!.n).toBe(0);
  });

  it('treats unmentioned purposes as declined, never as granted', async () => {
    const v = await t.verified();
    await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: '1990-01-01', language: 'en', consents: { CORE_ACCOUNT: true } });
    const rows = await t.pg.query<{ action: string }>(`SELECT action FROM dpdp_consent_logs WHERE purpose_code <> 'CORE_ACCOUNT'`);
    expect(rows.rows).toHaveLength(5);
    expect(rows.rows.every((r) => r.action === 'WITHDRAWN')).toBe(true);
  });

  it('the signup token cannot be used as an access token, and sign-up cannot be done without OTP proof', async () => {
    const v = await t.verified();
    const asAccess = await t.app.inject({ method: 'GET', url: '/me/consents', headers: { authorization: `Bearer ${v.json().signupToken}` } });
    expect(asAccess.statusCode).toBe(401);
    expect((await t.post('/auth/signup', { signupToken: 'forged', dob: '1990-01-01', language: 'en', consents: allGranted })).statusCode).toBe(401);
  });

  it('a signup token expires after 10 minutes', async () => {
    const v = await t.verified();
    t.clock.t += 11 * 60_000;
    expect((await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: '1990-01-01', language: 'en', consents: allGranted })).statusCode).toBe(401);
  });

  it('cannot register the same number twice', async () => {
    const a = await t.verified();
    await t.post('/auth/signup', { signupToken: a.json().signupToken, dob: '1990-01-01', language: 'en', consents: allGranted });
    // replay the (still valid) signup token
    const replay = await t.post('/auth/signup', { signupToken: a.json().signupToken, dob: '1990-01-01', language: 'en', consents: allGranted });
    expect(replay.statusCode).toBe(409);
  });

  it('wrong OTP code is rejected with 401 and locks after repeated attempts', async () => {
    await t.post('/auth/otp/request', { phone: PHONE });
    for (let i = 0; i < 4; i++) expect((await t.post('/auth/otp/verify', { phone: PHONE, code: '000000' })).statusCode).toBe(401);
    const locked = await t.post('/auth/otp/verify', { phone: PHONE, code: '000000' });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toBe('LOCKED');
  });

  it('refresh rotates tokens and detects replay', async () => {
    const v = await t.verified();
    const su = await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: '1990-01-01', language: 'en', consents: allGranted });
    const r1 = su.json().refreshToken;
    const rotated = await t.post('/auth/refresh', { refreshToken: r1 });
    expect(rotated.statusCode).toBe(200);
    const replay = await t.post('/auth/refresh', { refreshToken: r1 });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error).toBe('REFRESH_REUSED');
    expect((await t.post('/auth/refresh', { refreshToken: rotated.json().refreshToken })).statusCode).toBe(401); // family revoked
  });
});

describe('consent centre (US-01.03)', () => {
  it('withdraws and re-grants a purpose, appending to the log; core cannot be withdrawn', async () => {
    const t = await setup();
    const v = await t.verified();
    const su = await t.post('/auth/signup', { signupToken: v.json().signupToken, dob: '1990-01-01', language: 'en', consents: allGranted });
    const at = su.json().accessToken;

    const off = await t.app.inject({ method: 'PUT', url: '/me/consents/INGESTION_AI', payload: { granted: false }, headers: { authorization: `Bearer ${at}` } });
    expect(off.json().purposes.INGESTION_AI.granted).toBe(false);
    const on = await t.app.inject({ method: 'PUT', url: '/me/consents/INGESTION_AI', payload: { granted: true }, headers: { authorization: `Bearer ${at}` } });
    expect(on.json().purposes.INGESTION_AI.granted).toBe(true);
    const n = await t.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM dpdp_consent_logs WHERE purpose_code = 'INGESTION_AI'`);
    expect(n.rows[0]!.n).toBe(3); // grant, withdraw, grant — history is never overwritten

    const core = await t.app.inject({ method: 'PUT', url: '/me/consents/CORE_ACCOUNT', payload: { granted: false }, headers: { authorization: `Bearer ${at}` } });
    expect(core.statusCode).toBe(409);
    expect(core.json().error).toBe('USE_ERASURE');

    expect((await t.app.inject({ method: 'PUT', url: '/me/consents/NOT_A_PURPOSE', payload: { granted: true }, headers: { authorization: `Bearer ${at}` } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'GET', url: '/me/consents' })).statusCode).toBe(401);
  });
});
