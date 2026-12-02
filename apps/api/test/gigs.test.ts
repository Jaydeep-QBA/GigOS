import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const U = { arjun: '00000000-0000-4000-8000-0000000000a1', meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3' };
const W = { solo: '00000000-0000-4000-8000-0000000000b1', band: '00000000-0000-4000-8000-0000000000b2', other: '00000000-0000-4000-8000-0000000000b3' };
const NOW = Date.parse('2026-12-01T05:00:00Z');

let pg: PGlite;
let app: FastifyInstance;
let tok: Record<keyof typeof U, string>;

const call = (as: keyof typeof U | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object, headers: as ? { authorization: `Bearer ${tok[as]}` } : {} });

beforeAll(async () => {
  pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES
      ('${U.arjun}', '+919820000001', 'Arjun', '1990-01-01'), ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'),
      ('00000000-0000-4000-8000-0000000000a9', '+919820000009', 'Outsider', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES
      ('${W.solo}', 'SOLO', 'Arjun personal', '${U.arjun}'), ('${W.band}', 'BAND', 'The Kaveri Collective', '${U.meera}'),
      ('${W.other}', 'SOLO', 'Outsider', '00000000-0000-4000-8000-0000000000a9');
    UPDATE workspaces SET plan = 'SOLO_PRO'; -- these tests add more gigs a month than the Free plan allows
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      ('${W.solo}', '${U.arjun}', 'ROLE_SOLO'), ('${W.band}', '${U.meera}', 'ROLE_ADMIN'), ('${W.band}', '${U.arjun}', 'ROLE_CREW'), ('${W.band}', '${U.rohan}', 'ROLE_CREW'),
      ('${W.other}', '00000000-0000-4000-8000-0000000000a9', 'ROLE_SOLO');
  `);
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  tok = {} as typeof tok;
  for (const [k, id] of Object.entries(U)) tok[k as keyof typeof U] = (await tokens.issue(id, NOW)).accessToken;
  app = buildServer({
    store: new MemoryEvidenceStore(),
    repo: new MemoryEvidenceRepo(),
    whatsapp: { appSecret: 's', verifyToken: 'v' },
    resolveWorkspace: async () => null,
    enqueue: async () => {},
    gigs: { gigs: new GigRepo(adaptPglite(pg)), daySheets: new DaySheetRepo(adaptPglite(pg)), tokens, now: () => NOW },
  });
}, 60_000);

const base = { workspaceId: W.solo, category: 'FESTIVAL' };

describe('access', () => {
  it('requires sign-in', async () => {
    expect((await call(null, 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).statusCode).toBe(401);
    expect((await call(null, 'POST', '/gigs', { ...base, title: 'x', eventDate: '2026-12-05' })).statusCode).toBe(401);
  });
  it('lists my workspaces with my role in each', async () => {
    const r = (await call('arjun', 'GET', '/me/workspaces')).json();
    expect(r.workspaces.map((w: { name: string; role: string }) => [w.name, w.role]).sort()).toEqual([['Arjun personal', 'ROLE_SOLO'], ['The Kaveri Collective', 'ROLE_CREW']]);
  });
  it('rejects bad input', async () => {
    expect((await call('arjun', 'POST', '/gigs', { ...base, title: '', eventDate: '2026-12-05' })).statusCode).toBe(400);
    expect((await call('arjun', 'POST', '/gigs', { ...base, title: 'x', eventDate: '05/12/2026' })).statusCode).toBe(400);
    expect((await call('arjun', 'GET', '/gigs?from=bad&to=2026-12-31')).statusCode).toBe(400);
  });
});

describe('creating gigs (US-03.02)', () => {
  it('creates an inquiry in my own workspace and shows it with the fee', async () => {
    const r = await call('arjun', 'POST', '/gigs', { ...base, title: 'College fest', eventDate: '2026-12-05', cityIata: 'pnq', stateCode: '27', grossFeePaise: 5_000_000, dealStructure: 'LANDED' });
    expect(r.statusCode).toBe(201);
    expect(r.json().gig).toMatchObject({ title: 'College fest', status: 'INQUIRY', cityIata: 'PNQ', grossFeePaise: 5_000_000, dealStructure: 'LANDED', workspaceType: 'SOLO' });
    const list = (await call('arjun', 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs;
    expect(list.some((g: { title: string }) => g.title === 'College fest')).toBe(true);
  });
  it("cannot create a gig in someone else's workspace, or in a band where I am only crew", async () => {
    expect((await call('arjun', 'POST', '/gigs', { workspaceId: W.other, title: 'x', eventDate: '2026-12-06' })).statusCode).toBe(403);
    expect((await call('arjun', 'POST', '/gigs', { workspaceId: W.band, title: 'x', eventDate: '2026-12-06' })).statusCode).toBe(403);
  });
  it('writes an audit entry for every status', async () => {
    const n = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM gig_status_log WHERE to_status = 'INQUIRY'`);
    expect(n.rows[0]!.n).toBeGreaterThan(0);
  });
});

describe('holds (US-03.03, 03.04)', () => {
  let first: string;
  let second: string;
  it('a first hold defaults to a 48-hour expiry', async () => {
    const r = (await call('arjun', 'POST', '/gigs', { ...base, title: 'NH7 Afterparty', eventDate: '2026-12-12', cityIata: 'PNQ', status: 'FIRST_HOLD' })).json();
    first = r.gig.id;
    expect(r.gig.status).toBe('FIRST_HOLD');
    expect(r.gig.holdExpiresAt).toBe('2026-12-03T05:00:00.000Z');
  });
  it('a second hold on the same date sits behind the first, warns about the clash, and is allowed', async () => {
    const res = await call('arjun', 'POST', '/gigs', { ...base, title: 'Jaipur Gala', eventDate: '2026-12-12', cityIata: 'JAI', status: 'SECOND_HOLD' });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    second = r.gig.id;
    expect(r.gig.behindGigId).toBe(first);
    expect(r.warnings[0]).toMatchObject({ type: 'HARD_OVERLAP', blocking: false });
    const list = (await call('arjun', 'GET', '/gigs?from=2026-12-12&to=2026-12-12')).json().gigs;
    expect(list.find((g: { id: string }) => g.id === second).behindGigId).toBe(first);
  });
  it('drafts a "challenge 1st hold" message but only for a second hold', async () => {
    const d = (await call('arjun', 'GET', `/gigs/${second}/challenge-draft`)).json();
    expect(d.text).toContain('2026-12-12');
    expect(d.text).toContain('Jaipur Gala');
    expect(d.responseWindowHours).toBe(24);
    expect((await call('arjun', 'GET', `/gigs/${first}/challenge-draft`)).statusCode).toBe(400);
  });
  it('promotes the second hold to first once the first is released', async () => {
    await call('arjun', 'POST', `/gigs/${first}/status`, { to: 'CANCELLED' });
    const r = await call('arjun', 'POST', `/gigs/${second}/status`, { to: 'FIRST_HOLD' });
    expect(r.json().gig.status).toBe('FIRST_HOLD');
  });
  it('refuses transitions the state machine does not allow', async () => {
    const r = await call('arjun', 'POST', `/gigs/${first}/status`, { to: 'CONFIRMED' }); // cancelled gigs stay cancelled
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('INVALID_TRANSITION');
  });
});

describe('conflicts and transit (US-03.06, 03.07)', () => {
  const studio = { ...base, title: 'Yash Raj film score', eventDate: '2026-12-20', cityIata: 'BOM', status: 'CONFIRMED', loadInAt: '2026-12-20T11:00:00+05:30', setEndAt: '2026-12-20T17:00:00+05:30' };
  const club = { ...base, title: 'Koramangala Social', eventDate: '2026-12-20', cityIata: 'BLR', soundcheckAt: '2026-12-20T19:30:00+05:30', setStartAt: '2026-12-20T21:30:00+05:30', curfewAt: '2026-12-20T23:00:00+05:30' };
  let clubId: string;

  it('confirms the studio session', async () => {
    expect((await call('arjun', 'POST', '/gigs', studio)).statusCode).toBe(201);
  });
  it('blocks confirming a Bengaluru gig 2h30 after a Mumbai session (needs 4h30) and explains why', async () => {
    const created = (await call('arjun', 'POST', '/gigs', { ...club, status: 'INQUIRY' })).json();
    clubId = created.gig.id;
    const r = await call('arjun', 'POST', `/gigs/${clubId}/status`, { to: 'CONFIRMED' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('CONFLICT');
    expect(r.json().conflicts[0]).toMatchObject({ type: 'IMPOSSIBLE_TRANSIT', requiredMinutes: 270, gapMinutes: 150, shortfallMinutes: 120 });
    const still = (await call('arjun', 'GET', `/gigs/${clubId}`)).json().gig;
    expect(still.status).toBe('INQUIRY'); // nothing changed
  });
  it('lists the same clash on the calendar conflicts endpoint only once both are firm', async () => {
    const before = (await call('arjun', 'GET', '/gigs/conflicts?from=2026-12-20&to=2026-12-20')).json().conflicts;
    expect(before).toEqual([]); // an inquiry is not a commitment
  });
  it('allows confirming with an override reason, and records it in the audit log', async () => {
    const r = await call('arjun', 'POST', `/gigs/${clubId}/status`, { to: 'CONFIRMED', overrideReason: 'Sub guitarist covers the studio session' });
    expect(r.statusCode).toBe(200);
    expect(r.json().gig.status).toBe('CONFIRMED');
    const log = await pg.query<{ override_reason: string }>(`SELECT override_reason FROM gig_status_log WHERE gig_id = $1 AND to_status = 'CONFIRMED'`, [clubId]);
    expect(log.rows[0]!.override_reason).toBe('Sub guitarist covers the studio session');
    const after = (await call('arjun', 'GET', '/gigs/conflicts?from=2026-12-20&to=2026-12-20')).json().conflicts;
    expect(after).toHaveLength(1);
    expect(after[0].type).toBe('IMPOSSIBLE_TRANSIT');
  });
  it('a personal blackout blocks confirming a gig on that date (US-03.05)', async () => {
    const bo = await call('arjun', 'POST', '/blackouts', { startsAt: '2026-12-30T18:30:00Z', endsAt: '2026-12-31T18:29:00Z', reason: 'Family wedding' });
    expect(bo.statusCode).toBe(201);
    const g = (await call('arjun', 'POST', '/gigs', { ...base, title: 'NYE show', eventDate: '2026-12-31', cityIata: 'GOI', soundcheckAt: '2026-12-31T16:00:00+05:30', curfewAt: '2026-12-31T22:00:00+05:30' })).json().gig;
    const r = await call('arjun', 'POST', `/gigs/${g.id}/status`, { to: 'CONFIRMED' });
    expect(r.statusCode).toBe(409);
    expect(r.json().conflicts[0].type).toBe('HARD_OVERLAP');
    expect(r.json().conflicts[0].a.title === 'Unavailable' || r.json().conflicts[0].b.title === 'Unavailable').toBe(true); // reason stays private
    expect(JSON.stringify(r.json())).not.toContain('Family wedding');
  });
});

describe('crew see less and change nothing (US-00.05, 00.06)', () => {
  let bandGig: string;
  beforeAll(async () => {
    const r = await call('meera', 'POST', '/gigs', { workspaceId: W.band, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', cityIata: 'PNQ', status: 'CONFIRMED', grossFeePaise: 12_500_000, dealStructure: 'LANDED' });
    bandGig = r.json().gig.id;
    await call('meera', 'POST', '/gigs', { workspaceId: W.band, title: 'Goa Sunset Festival', eventDate: '2026-12-24', cityIata: 'GOI' });
    await pg.exec(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, payout_paise) VALUES ('${bandGig}', '${W.band}', '${U.rohan}', 'FOH', 1200000), ('${bandGig}', '${W.band}', '${U.arjun}', 'Lead Guitar', 2200000)`);
  });
  it('the admin sees both gigs and the fee', async () => {
    const g = (await call('meera', 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs;
    expect(g.map((x: { title: string }) => x.title).sort()).toEqual(['Goa Sunset Festival', 'Pune Arena Afterparty']);
    expect(g.find((x: { title: string }) => x.title === 'Pune Arena Afterparty').grossFeePaise).toBe(12_500_000);
  });
  it('crew see only the gig they are lined up for, with the fee masked', async () => {
    const g = (await call('rohan', 'GET', '/gigs?from=2026-12-01&to=2026-12-31')).json().gigs;
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ title: 'Pune Arena Afterparty', grossFeePaise: null, dealStructure: null });
    expect(JSON.stringify(g)).not.toContain('12500000');
  });
  it('a crew member cannot see a gig they are not on, or change anything', async () => {
    const goa = (await call('meera', 'GET', '/gigs?from=2026-12-24&to=2026-12-24')).json().gigs[0].id;
    expect((await call('rohan', 'GET', `/gigs/${goa}`)).statusCode).toBe(404);
    expect((await call('rohan', 'PATCH', `/gigs/${bandGig}`, { title: 'hijack' })).statusCode).toBe(403);
    expect((await call('rohan', 'POST', `/gigs/${bandGig}/status`, { to: 'CANCELLED' })).statusCode).toBe(403);
    expect((await call('rohan', 'GET', `/gigs/${bandGig}`)).json().gig.status).toBe('CONFIRMED');
  });
  it("a member's band gigs count against their own calendar, so the lineup clash is caught", async () => {
    const c = (await call('arjun', 'GET', '/gigs/conflicts?from=2026-12-14&to=2026-12-14')).json().conflicts;
    expect(c).toEqual([]); // no other gig that day
    expect((await call('arjun', 'GET', '/gigs?from=2026-12-14&to=2026-12-14')).json().gigs.map((g: { title: string }) => g.title)).toContain('Pune Arena Afterparty');
  });
  it("blackouts are private to their owner", async () => {
    expect((await call('rohan', 'GET', '/blackouts')).json().blackouts).toEqual([]);
    expect((await call('arjun', 'GET', '/blackouts')).json().blackouts).toHaveLength(1);
  });
});

describe('editing (US-04.05 groundwork)', () => {
  it('editing a critical time bumps day_sheet_version; renaming does not', async () => {
    const g = (await call('arjun', 'POST', '/gigs', { ...base, title: 'Edit me', eventDate: '2026-12-08', cityIata: 'BLR' })).json().gig;
    const v = async () => (await pg.query<{ v: number }>(`SELECT day_sheet_version AS v FROM gigs WHERE gig_id = $1`, [g.id])).rows[0]!.v;
    expect(await v()).toBe(1);
    await call('arjun', 'PATCH', `/gigs/${g.id}`, { title: 'Edited title' });
    expect(await v()).toBe(1);
    const r = await call('arjun', 'PATCH', `/gigs/${g.id}`, { soundcheckAt: '2026-12-08T16:15:00+05:30' });
    expect(r.json().gig.soundcheckAt).toBe('2026-12-08T10:45:00.000Z');
    expect(await v()).toBe(2);
  });
});
