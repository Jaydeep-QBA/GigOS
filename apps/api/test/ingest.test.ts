import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { IngestService } from '../src/ingest/service.js';
import { buildServer } from '../src/server.js';

// Sent "today" (IST) = 2027-01-10 12:00
const SENT = String(Date.parse('2027-01-10T06:30:00Z') / 1000);
const NOW = Date.parse('2027-01-10T07:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const GIG = '00000000-0000-4000-8000-0000000000c1';

function wa(id: string, body: Record<string, unknown>) {
  return { object: 'whatsapp_business_account', entry: [{ id: 'e', changes: [{ value: { metadata: { phone_number_id: 'p' }, contacts: [{ wa_id: '919820000002', profile: { name: 'Meera' } }], messages: [{ id, from: '919820000002', timestamp: SENT, ...body }] } }] }] };
}

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    UPDATE workspaces SET plan = 'SOLO_PRO';
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW');
    INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, venue_name, created_by) VALUES ('${GIG}', '${WB}', 'Pune Arena', 'CORPORATE', '2027-02-20', 'CONFIRMED', 'Arena', '${U.meera}');
  `);
  const db = adaptPglite(pg);
  const gigs = new GigRepo(db);
  const ingest = new IngestService(db, gigs, new DaySheetRepo(db));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const app = buildServer({
    store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => WB,
    enqueue: async (job) => { if (job.message) await ingest.handle(job.workspaceId, job.message); },
    gigs: { gigs, daySheets: new DaySheetRepo(db), tokens, now: () => NOW }, ingest: { ingest, tokens, now: () => NOW },
  });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], NOW)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const send = async (id: string, body: Record<string, unknown>) => {
    const raw = JSON.stringify(wa(id, body));
    return app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', 's').update(raw).digest('hex')}` } });
  };
  const list = async () => (await call('meera', 'GET', `/workspaces/${WB}/ingest`)).json().proposals as { id: string; kind: string; enquiry: Record<string, unknown> | null; legs: unknown[]; body: string | null }[];
  return { pg, call, send, list };
}

describe('WhatsApp enquiries (EP-02)', () => {
  it('turns a typed enquiry into a draft to approve, and writes no gig until then', async () => {
    const t = await setup();
    expect((await t.send('wamid.1', { type: 'text', text: { body: 'Wedding sangeet in Jaipur on 14 Feb, 45 mins set, budget 1.5 lakh' } })).statusCode).toBe(200);
    const [p] = await t.list();
    expect(p).toMatchObject({ kind: 'GIG_ENQUIRY', enquiry: { category: 'WEDDING', eventDate: '2027-02-14', cityIata: 'JAI', grossFeePaise: 15_000_000 } });
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM gigs`)).rows).toEqual([{ n: 1 }]);

    const ok = await t.call('meera', 'POST', `/workspaces/${WB}/ingest/${p!.id}/approve-enquiry`, { title: 'Sharma sangeet' });
    expect(ok.statusCode).toBe(201);
    const g = await t.pg.query<{ title: string; status: string; event_date: string; city: string }>(`SELECT title, status, to_char(event_date,'YYYY-MM-DD') AS event_date, venue_city_iata AS city FROM gigs WHERE gig_id = '${ok.json().gigId}'`);
    expect(g.rows[0]).toMatchObject({ title: 'Sharma sangeet', status: 'INQUIRY', event_date: '2027-02-14', city: 'JAI' });
    expect(await t.list()).toEqual([]);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/ingest/${p!.id}/approve-enquiry`, {})).statusCode).toBe(404); // already dealt with
  });

  it('is idempotent when Meta delivers the same message twice', async () => {
    const t = await setup();
    const body = { type: 'text', text: { body: 'Corporate event in Pune on 3 Mar, fee Rs 80k' } };
    await t.send('wamid.2', body);
    await t.send('wamid.2', body);
    expect(await t.list()).toHaveLength(1);
  });

  it('proposes travel legs from a forwarded ticket and adds them to a chosen gig on approval', async () => {
    const t = await setup();
    await t.send('wamid.3', { type: 'text', text: { body: 'PNR: QX7K2M\n20 Feb 2027\n6E 2145 DEL → PNQ 14:35 16:50' } });
    const [p] = await t.list();
    expect(p).toMatchObject({ kind: 'TRAVEL' });
    const r = await t.call('meera', 'POST', `/workspaces/${WB}/ingest/${p!.id}/approve-travel`, { gigId: GIG });
    expect(r.json()).toEqual({ added: 1, skipped: 0 });
    expect((await t.pg.query(`SELECT flight_number, origin_iata, dest_iata FROM travel_legs WHERE gig_id = '${GIG}'`)).rows).toEqual([{ flight_number: '2145', origin_iata: 'DEL', dest_iata: 'PNQ' }]);
  });

  it('lists voice notes, photos and chat so nothing is lost, and lets the manager clear them', async () => {
    const t = await setup();
    await t.send('wamid.4', { type: 'audio', audio: { id: 'media-1', mime_type: 'audio/ogg' } });
    await t.send('wamid.5', { type: 'text', text: { body: 'good morning!' } });
    await t.send('wamid.6', { type: 'sticker', sticker: { id: 's' } });
    const ps = await t.list();
    expect(ps.map((p) => p.kind).sort()).toEqual(['MEDIA', 'NOTE']); // the sticker has nothing to approve
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/ingest/${ps[0]!.id}/approve-enquiry`, {})).statusCode).toBe(400); // wrong kind
    for (const p of ps) expect((await t.call('meera', 'POST', `/workspaces/${WB}/ingest/${p.id}/dismiss`)).statusCode).toBe(200);
    expect(await t.list()).toEqual([]);
  });

  it('shows crew nothing, and refuses an enquiry with no date', async () => {
    const t = await setup();
    await t.send('wamid.7', { type: 'text', text: { body: 'Corporate gig at Hotel Taj budget 1 lakh, date to be confirmed' } });
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/ingest`)).statusCode).toBe(403);
    expect(await t.list()).toHaveLength(1); // read as a note: no date, so not an enquiry
    expect((await t.list())[0]!.kind).toBe('NOTE');
  });
});
