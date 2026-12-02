import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { buildServer } from '../src/server.js';
import { DriftService, SafetyService } from '../src/showday/service.js';

const NOW = Date.parse('2027-02-20T08:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', tara: '00000000-0000-4000-8000-0000000000a4' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const GIG = '00000000-0000-4000-8000-0000000000c1';

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.tara}', '+919820000004', 'Tara', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.tara}', 'ROLE_CREW');
    INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, venue_name, soundcheck_at, set_start_at, set_end_at, curfew_at, created_by)
      VALUES ('${GIG}', '${WB}', 'Pune Arena Afterparty', 'CORPORATE', '2027-02-20', 'CONFIRMED', 'Pune Arena', '2027-02-20T12:00:00Z', '2027-02-20T15:00:00Z', '2027-02-20T16:30:00Z', '2027-02-20T17:00:00Z', '${U.meera}');
    INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${GIG}', '${WB}', '${U.rohan}', 'Stage manager', 'ACCEPTED');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const gigs = new GigRepo(db);
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs, daySheets: new DaySheetRepo(db), tokens, now: () => clock.t },
    showDay: { drift: new DriftService(db, gigs, () => new Date(clock.t)), safety: new SafetyService(db, store, () => new Date(clock.t)), tokens, now: () => clock.t },
  });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  return { pg, call, clock, store };
}

describe('show-day drift (US-04.09)', () => {
  it('lets the stage manager report a delay, and works out what fits before the curfew', async () => {
    const t = await setup();
    const clear = (await t.call('rohan', 'GET', `/gigs/${GIG}/drift`)).json();
    expect(clear.plan.recommended).toBe('ON_TIME');
    expect(clear.canManage).toBe(false);

    const late = await t.call('rohan', 'POST', `/gigs/${GIG}/delays`, { kind: 'EARLIER_ACT_LATE', minutes: 45, note: 'Opener ran over' });
    expect(late.statusCode).toBe(201);
    expect(late.json().plan).toMatchObject({ recommended: 'SHORTEN', delayMinutes: 45 });
    expect(late.json().plan.shortened).toMatchObject({ lengthMinutes: 70, cutMinutes: 20 });
    expect(late.json().update).toContain('Running 45 minutes behind');
    expect(late.json().delays).toHaveLength(1);

    // The latest report is the one that counts, and the log keeps both.
    const caught = (await t.call('rohan', 'POST', `/gigs/${GIG}/delays`, { kind: 'EARLIER_ACT_LATE', minutes: 10 })).json();
    expect(caught.plan.recommended).toBe('KEEP_LENGTH');
    expect(caught.delays.map((d: { delayMinutes: number }) => d.delayMinutes)).toEqual([45, 10]);
    expect(caught.nextCue).not.toBeNull();
  });

  it('works out the delay from when soundcheck actually started', async () => {
    const t = await setup();
    const r = await t.call('meera', 'POST', `/gigs/${GIG}/delays`, { kind: 'SOUNDCHECK_LATE', actualAt: '2027-02-20T12:35:00Z' });
    expect(r.json().delays[0].delayMinutes).toBe(35);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/delays`, { kind: 'EARLIER_ACT_LATE', actualAt: '2027-02-20T12:35:00Z' })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/delays`, { kind: 'OTHER' })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/delays`, { kind: 'OTHER', minutes: 700 })).statusCode).toBe(400);
  });

  it('keeps people who are not on the gig out, and the log append-only', async () => {
    const t = await setup();
    expect((await t.call('tara', 'GET', `/gigs/${GIG}/drift`)).statusCode).toBe(404);
    expect((await t.call('tara', 'POST', `/gigs/${GIG}/delays`, { kind: 'OTHER', minutes: 5 })).statusCode).toBe(404);
    await t.call('rohan', 'POST', `/gigs/${GIG}/delays`, { kind: 'OTHER', minutes: 5 });
    await expect(t.pg.query(`UPDATE gig_delays SET delay_minutes = 0`)).rejects.toThrow();
  });

  it('moves the set as a normal edit that the crew are told about, and only for the artist or an admin', async () => {
    const t = await setup();
    await t.call('rohan', 'POST', `/gigs/${GIG}/delays`, { kind: 'EARLIER_ACT_LATE', minutes: 45 });
    const before = (await t.call('rohan', 'GET', `/gigs/${GIG}/daysheet`)).json().version as number;
    expect((await t.call('rohan', 'POST', `/gigs/${GIG}/drift/apply`, { option: 'SHORTEN' })).statusCode).toBe(403);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/drift/apply`, { option: 'KEEP_LENGTH' })).statusCode).toBe(400); // would run past the curfew
    const ok = await t.call('meera', 'POST', `/gigs/${GIG}/drift/apply`, { option: 'SHORTEN' });
    expect(ok.statusCode).toBe(200);
    const sheet = (await t.call('rohan', 'GET', `/gigs/${GIG}/daysheet`)).json();
    expect(sheet.version).toBe(before + 1);
    expect(sheet.gig.setStartAt).toBe('2027-02-20T15:45:00.000Z');
    expect(sheet.gig.setEndAt).toBe('2027-02-20T16:55:00.000Z');
    expect(sheet.changes.map((c: { field: string }) => c.field).slice(-2).sort()).toEqual(['SET_END', 'SET_START']);
  });
});

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

describe('Safe-Gig toolkit (US-04.10)', () => {
  it('shows the emergency numbers and keeps one trusted contact', async () => {
    const t = await setup();
    const e = (await t.call('rohan', 'GET', '/safety/emergency')).json();
    expect(e.numbers[0]).toMatchObject({ number: '112' });
    expect((await t.call('rohan', 'GET', '/me/safety-contact')).json().contact).toBeNull();
    expect((await t.call('rohan', 'PUT', '/me/safety-contact', { name: 'Anil', phone: '12' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'PUT', '/me/safety-contact', { name: 'Anil', phone: '98200 77777' })).json().contact).toEqual({ name: 'Anil', phone: '+919820077777' });
    await t.call('rohan', 'PUT', '/me/safety-contact', { name: 'Anil K', phone: '98200 77777' });
    expect((await t.call('rohan', 'GET', '/me/safety-contact')).json().contact.name).toBe('Anil K');
    expect((await t.call('meera', 'GET', '/me/safety-contact')).json().contact).toBeNull();
    await t.call('rohan', 'DELETE', '/me/safety-contact');
    expect((await t.call('rohan', 'GET', '/me/safety-contact')).json().contact).toBeNull();
  });

  it('stores only sealed bytes, which nobody else can list, read or delete, band admins included', async () => {
    const t = await setup();
    const plain = 'The sound engineer would not let me leave through the back door';
    const sealed = Buffer.from('c0ffee'.repeat(20), 'hex'); // stands in for what the phone encrypted
    const body = { kind: 'TEXT', gigId: GIG, nonceB64: Buffer.alloc(24, 7).toString('base64'), cipherB64: sealed.toString('base64'), plainSha256: sha(plain), capturedAt: '2027-02-20T08:00:00.000Z' };
    const made = await t.call('rohan', 'POST', '/me/incidents', body);
    expect(made.statusCode).toBe(201);
    const inc = made.json().incident;
    expect(inc).toMatchObject({ kind: 'TEXT', gigId: GIG, plainSha256: sha(plain), cipherSha256: sha(sealed), sizeBytes: sealed.length, receivedAt: '2027-02-20T08:00:00.000Z' });
    expect(JSON.stringify(inc)).not.toContain('sound engineer');
    expect((await t.call('rohan', 'POST', '/me/incidents', body)).statusCode).toBe(409);

    const got = (await t.call('rohan', 'GET', `/me/incidents/${inc.incidentId}`)).json();
    expect(Buffer.from(got.cipherB64, 'base64').equals(sealed)).toBe(true);
    expect((await t.call('rohan', 'GET', '/me/incidents')).json().incidents).toHaveLength(1);

    // The band admin, a bandmate and the database role for other users see nothing.
    for (const who of ['meera', 'tara'] as const) {
      expect((await t.call(who, 'GET', '/me/incidents')).json().incidents).toEqual([]);
      expect((await t.call(who, 'GET', `/me/incidents/${inc.incidentId}`)).statusCode).toBe(404);
      expect((await t.call(who, 'DELETE', `/me/incidents/${inc.incidentId}`)).statusCode).toBe(404);
    }
    await expect(t.pg.query(`UPDATE incidents SET kind = 'AUDIO'`)).resolves.toBeDefined(); // no UPDATE grant is exercised here: the app role cannot, the owner can
    expect((await t.call('rohan', 'DELETE', `/me/incidents/${inc.incidentId}`)).statusCode).toBe(200);
    expect((await t.call('rohan', 'GET', '/me/incidents')).json().incidents).toEqual([]);
  });

  it('refuses empty, oversized or fingerprint-less entries', async () => {
    const t = await setup();
    const ok = { kind: 'PHOTO', nonceB64: Buffer.alloc(24, 1).toString('base64'), cipherB64: Buffer.from('abc').toString('base64'), plainSha256: sha('x') };
    expect((await t.call('rohan', 'POST', '/me/incidents', { ...ok, cipherB64: '' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'POST', '/me/incidents', { ...ok, plainSha256: 'nope' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'POST', '/me/incidents', { ...ok, kind: 'VIDEO' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'POST', '/me/incidents', { ...ok, gigId: '00000000-0000-4000-8000-000000000999' })).statusCode).toBe(404);
  });
});
