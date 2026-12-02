import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { renderDaySheetPdf } from '../src/gigs/daysheet-pdf.js';
import { buildServer } from '../src/server.js';

const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', arjun: '00000000-0000-4000-8000-0000000000a1', dev: '00000000-0000-4000-8000-0000000000a4' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const NOW = Date.parse('2026-12-01T05:00:00Z');

let pg: PGlite;
let app: FastifyInstance;
let tok: Record<keyof typeof U, string>;
let pune: string;
let goa: string;

const call = (as: keyof typeof U | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object, headers: as ? { authorization: `Bearer ${tok[as]}` } : {} });
const sheet = async (as: keyof typeof U, id = pune) => (await call(as, 'GET', `/gigs/${id}/daysheet`)).json();

beforeAll(async () => {
  pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES
      ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'),
      ('${U.arjun}', '+919820000001', 'Arjun', '1990-01-01'), ('${U.dev}', '+919820000004', 'Dev', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.arjun}', 'ROLE_CREW'), ('${WB}', '${U.dev}', 'ROLE_CREW');
  `);
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  tok = {} as typeof tok;
  for (const [k, id] of Object.entries(U)) tok[k as keyof typeof U] = (await tokens.issue(id, NOW)).accessToken;
  const db = adaptPglite(pg);
  app = buildServer({
    store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
  });

  pune = (await call('meera', 'POST', '/gigs', {
    workspaceId: WB, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', cityIata: 'PNQ', status: 'CONFIRMED', venueName: 'Mahalaxmi Lawns, Kharadi', grossFeePaise: 12_500_000,
    loadInAt: '2026-12-14T15:30:00+05:30', soundcheckAt: '2026-12-14T17:00:00+05:30', setStartAt: '2026-12-14T20:30:00+05:30', setEndAt: '2026-12-14T21:45:00+05:30', curfewAt: '2026-12-14T22:00:00+05:30',
  })).json().gig.id;
  goa = (await call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Goa Sunset Festival', eventDate: '2026-12-24', cityIata: 'GOI' })).json().gig.id;
  await pg.exec(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, payout_paise) VALUES
    ('${pune}', '${WB}', '${U.rohan}', 'FOH', 1200000), ('${pune}', '${WB}', '${U.arjun}', 'Lead Guitar', 2200000)`);
}, 60_000);

describe('the Day Sheet (US-04.01, 04.04)', () => {
  it('requires sign-in', async () => expect((await call(null, 'GET', `/gigs/${pune}/daysheet`)).statusCode).toBe(401));

  it('builds the timeline and curfew meter from the real gig', async () => {
    const s = await sheet('meera');
    expect(s.timeline.map((e: { label: string }) => e.label)).toEqual(['Load-in', 'Soundcheck', 'Set start', 'Set end', 'Hard curfew']);
    expect(s.timeline.at(-1)).toMatchObject({ kind: 'CURFEW', at: '2026-12-14T16:30:00.000Z' });
    expect(s.curfew).toMatchObject({ setWindowMinutes: 90, overruns: false, wrapUpCueAt: '2026-12-14T16:00:00.000Z' });
    expect(s.version).toBe(1);
    expect(s.pending).toEqual([]);
    expect(s.canManage).toBe(true);
  });

  it('crew see the same sheet without the fee and without the crew-acknowledgement list', async () => {
    const s = await sheet('rohan');
    expect(s.gig.grossFeePaise).toBeNull();
    expect(s.crew).toBeUndefined();
    expect(s.canManage).toBe(false);
    expect(s.timeline).toHaveLength(5);
  });

  it('a crew member cannot open a Day Sheet for a gig they are not on', async () => {
    expect((await call('dev', 'GET', `/gigs/${pune}/daysheet`)).statusCode).toBe(404);
    expect((await call('rohan', 'GET', `/gigs/${goa}/daysheet`)).statusCode).toBe(404);
  });
});

describe('the Day Sheet PDF (US-04.03)', () => {
  it('is one small file for managers and for crew', async () => {
    for (const as of ['meera', 'rohan'] as const) {
      const r = await call(as, 'GET', `/gigs/${pune}/daysheet.pdf`);
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect(r.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
      expect(r.rawPayload.length).toBeLessThan(2 * 1024 * 1024);
    }
  });
  it('never puts the gross fee in a crew export', async () => {
    const crew = await sheet('rohan');
    const at = new Date(NOW);
    const plain = await renderDaySheetPdf(crew, at);
    const withFee = await renderDaySheetPdf({ ...crew, gig: { ...crew.gig, grossFeePaise: 12_500_000 } }, at);
    expect(Buffer.from(withFee).equals(Buffer.from(plain))).toBe(true);
    const mgr = await sheet('meera');
    const manager = await renderDaySheetPdf(mgr, at);
    expect(Buffer.from(manager).equals(Buffer.from(plain))).toBe(false);
  });
  it('needs sign-in and a gig you can see', async () => {
    expect((await call(null, 'GET', `/gigs/${pune}/daysheet.pdf`)).statusCode).toBe(401);
    expect((await call('dev', 'GET', `/gigs/${pune}/daysheet.pdf`)).statusCode).toBe(404);
  });
});

describe('travel on the Day Sheet (US-05.03)', () => {
  it('shows each person only their own legs', async () => {
    const add = (traveler: keyof typeof U, body: object) => call('meera', 'POST', `/gigs/${pune}/travel`, { travelerUserId: U[traveler], ...body });
    expect((await add('rohan', { mode: 'FLIGHT', carrierCode: '6E', flightNumber: '6142', originIata: 'BLR', destIata: 'PNQ', pnr: 'K8M4QP', depAt: '2026-12-14T10:15:00+05:30', arrAt: '2026-12-14T11:45:00+05:30' })).statusCode).toBe(201);
    expect((await add('arjun', { mode: 'FLIGHT', carrierCode: 'AI', flightNumber: '804', originIata: 'BOM', destIata: 'PNQ', pnr: 'ZZZ999', depAt: '2026-12-14T08:00:00+05:30' })).statusCode).toBe(201);

    const rohan = await sheet('rohan');
    expect(rohan.timeline[0]).toMatchObject({ label: '6E-6142 BLR → PNQ', detail: 'PNR K8M4QP', kind: 'TRAVEL' });
    expect(JSON.stringify(rohan)).not.toContain('ZZZ999'); // Arjun's PNR
    expect((await sheet('arjun')).timeline[0].detail).toBe('PNR ZZZ999');
    expect(JSON.stringify(await sheet('meera'))).not.toContain('K8M4QP'); // the admin's own sheet shows the admin's legs
  });
  it('crew can add their own travel, but not for someone else or for a gig they are not on; bad input is rejected', async () => {
    expect((await call('rohan', 'POST', `/gigs/${pune}/travel`, { mode: 'CAB', depAt: '2026-12-14T12:00:00+05:30' })).statusCode).toBe(201); // own leg
    expect((await call('rohan', 'POST', `/gigs/${pune}/travel`, { mode: 'CAB', travelerUserId: U.arjun })).statusCode).toBe(403);
    expect((await call('dev', 'POST', `/gigs/${pune}/travel`, { mode: 'CAB' })).statusCode).toBe(404);
    expect((await call('meera', 'POST', `/gigs/${pune}/travel`, { mode: 'BOAT' })).statusCode).toBe(400);
  });
  it('a person can remove their own leg, not someone else’s', async () => {
    const mine = (await sheet('rohan')).travel.find((l: { mode: string }) => l.mode === 'CAB').id;
    const theirs = (await sheet('arjun')).travel[0].id;
    expect((await call('rohan', 'DELETE' as never, `/gigs/${pune}/travel/${theirs}`)).statusCode).toBe(404);
    expect((await call('rohan', 'DELETE' as never, `/gigs/${pune}/travel/${mine}`)).statusCode).toBe(204);
  });
});

describe('changes as before → after diffs (US-04.05)', () => {
  it('a soundcheck change is recorded, bumps the version, and shows as pending for crew', async () => {
    const r = await call('meera', 'PATCH', `/gigs/${pune}`, { soundcheckAt: '2026-12-14T16:15:00+05:30' });
    expect(r.statusCode).toBe(200);
    const s = await sheet('rohan');
    expect(s.version).toBe(2);
    expect(s.changes).toEqual([expect.objectContaining({ version: 2, field: 'SOUNDCHECK', label: 'Soundcheck', oldValue: '2026-12-14T11:30:00.000Z', newValue: '2026-12-14T10:45:00.000Z' })]);
    expect(s.pending).toEqual([{ field: 'SOUNDCHECK', label: 'Soundcheck', was: '2026-12-14T11:30:00.000Z', now: '2026-12-14T10:45:00.000Z' }]);
    expect(s.ack.needsAck).toBe(true);
    expect(s.timeline.find((e: { label: string }) => e.label === 'Soundcheck').at).toBe('2026-12-14T10:45:00.000Z');
  });
  it('the bandleader sees who has and has not acknowledged', async () => {
    const crew = (await sheet('meera')).crew;
    expect(crew.map((c: { name: string; acknowledged: boolean }) => [c.name, c.acknowledged])).toEqual([['Arjun', false], ['Rohan', false]]);
  });
  it('acknowledging clears it for that person only, and is safe to repeat', async () => {
    expect((await call('rohan', 'POST', `/gigs/${pune}/ack`)).json()).toEqual({ version: 2 });
    expect((await call('rohan', 'POST', `/gigs/${pune}/ack`)).statusCode).toBe(200);
    expect((await sheet('rohan')).ack).toEqual({ lastAckedVersion: 2, needsAck: false });
    expect((await sheet('arjun')).ack.needsAck).toBe(true);
    expect((await sheet('meera')).crew.map((c: { name: string; acknowledged: boolean }) => [c.name, c.acknowledged])).toEqual([['Arjun', false], ['Rohan', true]]);
    const rows = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM gig_acks WHERE user_id = '${U.rohan}'`);
    expect(rows.rows[0]!.n).toBe(1);
  });
  it('after acknowledging, only newer changes are pending — one entry per field, showing what they last knew', async () => {
    await call('meera', 'PATCH', `/gigs/${pune}`, { curfewAt: '2026-12-14T22:30:00+05:30' });
    await call('meera', 'PATCH', `/gigs/${pune}`, { curfewAt: '2026-12-14T22:15:00+05:30', venueName: 'Mahalaxmi Lawns, Stage 2' });
    const s = await sheet('rohan');
    expect(s.version).toBe(4);
    expect(s.pending.map((p: { field: string }) => p.field).sort()).toEqual(['CURFEW', 'VENUE']);
    expect(s.pending.find((p: { field: string }) => p.field === 'CURFEW')).toMatchObject({ was: '2026-12-14T16:30:00.000Z', now: '2026-12-14T16:45:00.000Z' });
    // Arjun never acknowledged anything, so he still owes the soundcheck change as well
    expect((await sheet('arjun')).pending.map((p: { field: string }) => p.field).sort()).toEqual(['CURFEW', 'SOUNDCHECK', 'VENUE']);
  });
  it('edits that change nothing for the crew do not create a diff or bump the version', async () => {
    const before = (await sheet('meera')).version;
    await call('meera', 'PATCH', `/gigs/${pune}`, { title: 'Pune Arena Afterparty (HQ)', dressCode: 'All black', pocName: 'Vikram Sethi', pocPhone: '+919820144910', hospitalityNotes: 'Green room 2' });
    const s = await sheet('meera');
    expect(s.version).toBe(before);
    expect(s.gig).toMatchObject({ title: 'Pune Arena Afterparty (HQ)', dressCode: 'All black', pocName: 'Vikram Sethi', pocPhone: '+919820144910' });
  });
  it('saving the same value again — even written in another time zone — is not a change', async () => {
    const before = (await sheet('meera')).version;
    await call('meera', 'PATCH', `/gigs/${pune}`, { soundcheckAt: '2026-12-14T10:45:00Z', venueName: 'Mahalaxmi Lawns, Stage 2' });
    expect((await sheet('meera')).version).toBe(before);
  });
  it('crew cannot edit, and cannot acknowledge a gig they are not on', async () => {
    expect((await call('rohan', 'PATCH', `/gigs/${pune}`, { curfewAt: '2026-12-14T23:59:00+05:30' })).statusCode).toBe(403);
    expect((await call('dev', 'POST', `/gigs/${pune}/ack`)).statusCode).toBe(404);
  });
  it('the change history can never be rewritten', async () => {
    await expect(pg.exec(`SET ROLE app_user; SELECT set_config('app.user_id', '${U.meera}', false); UPDATE gig_changes SET new_value = 'x'`)).rejects.toThrow(/permission denied/i);
    await pg.exec('RESET ROLE');
    await expect(pg.exec(`DELETE FROM gig_changes`)).rejects.toThrow(/APPEND_ONLY/);
  });
  it('cancelling a confirmed gig is announced as a critical change', async () => {
    await call('meera', 'POST', `/gigs/${pune}/status`, { to: 'CANCELLED' });
    const s = await sheet('rohan');
    const status = s.pending.find((p: { field: string }) => p.field === 'STATUS');
    expect(status).toMatchObject({ was: 'CONFIRMED', now: 'CANCELLED', label: 'Status' });
  });
});
