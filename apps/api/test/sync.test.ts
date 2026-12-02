import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { buildServer } from '../src/server.js';
import { SyncService } from '../src/sync/service.js';

const NOW = Date.parse('2027-02-10T08:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', manager: '00000000-0000-4000-8000-0000000000a5' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const GIG = '00000000-0000-4000-8000-0000000000c1';
const INV = '00000000-0000-4000-8000-0000000000e1';
const CLIENT = '00000000-0000-4000-8000-0000000000f1';
const T = (h: number, m = 0) => `2027-02-20T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.manager}', '+919820000005', 'Manager', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    UPDATE workspaces SET plan = 'SOLO_PRO';
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.manager}', 'ROLE_ADMIN');
    INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, venue_name, soundcheck_at, set_start_at, set_end_at, curfew_at, hospitality_notes, created_by)
      VALUES ('${GIG}', '${WB}', 'Pune Arena Afterparty', 'CORPORATE', '2027-02-20', 'CONFIRMED', 'Pune Arena', '${T(12)}', '${T(15)}', '${T(16, 30)}', '${T(17)}', 'Veg meals', '${U.meera}');
    INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${GIG}', '${WB}', '${U.rohan}', 'Stage manager', 'ACCEPTED');
    INSERT INTO clients_promoters (client_id, workspace_id, entity_name) VALUES ('${CLIENT}', '${WB}', 'Arena Events');
    INSERT INTO invoices (invoice_id, workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type, document_title, sac_code, pos_state_code, taxable_paise, gross_total_paise, net_receivable_paise, due_date, status)
      VALUES ('${INV}', '${WB}', '${CLIENT}', '2026-27', 'SL/0001', '2027-02-01', 'FULL', 'INVOICE', '999631', 'MH', 100000, 100000, 100000, '2027-03-01', 'ISSUED');
  `);
  const db = adaptPglite(pg);
  const clock = { t: NOW };
  const gigs = new GigRepo(db);
  const daySheets = new DaySheetRepo(db);
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const app = buildServer({ store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs, daySheets, tokens, now: () => clock.t }, sync: { sync: new SyncService(db, gigs, daySheets), tokens, now: () => clock.t } });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const sync = async (as: keyof typeof U, ...ops: unknown[]) => { const r = await call(as, 'POST', '/sync/writes', { ops }); if (r.statusCode !== 200) throw new Error(r.body); return r.json().results as Record<string, unknown>[]; };
  const gig = async () => (await call('meera', 'GET', `/gigs/${GIG}`)).json().gig as Record<string, unknown>;
  return { pg, call, sync, gig };
}

describe('offline write queue (US-00.07)', () => {
  it('applies a queued edit once, however many times the phone sends it', async () => {
    const t = await setup();
    const opId = randomUUID();
    const op = { kind: 'GIG_EDIT', opId, gigId: GIG, baseVersion: 1, patch: { loadInAt: T(10) } };
    const [a] = await t.sync('meera', op);
    expect(a).toMatchObject({ status: 'APPLIED', version: 2 });
    const [b] = await t.sync('meera', op); // the reply was lost, so the phone sends it again
    expect(b).toMatchObject({ status: 'APPLIED', version: 2, duplicate: true });
    expect((await t.gig())['dayVersion']).toBe(2);
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM gig_changes WHERE field = 'LOAD_IN'`)).rows).toEqual([{ n: 1 }]);
  });

  it('drains a batch in order and acknowledges the Day Sheet', async () => {
    const t = await setup();
    const r = await t.sync('rohan', { kind: 'ACK', opId: randomUUID(), gigId: GIG }, { kind: 'ACK', opId: randomUUID(), gigId: GIG });
    expect(r.map((x) => x['status'])).toEqual(['APPLIED', 'APPLIED']);
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM gig_acks WHERE user_id = '${U.rohan}'`)).rows).toEqual([{ n: 1 }]); // acknowledging twice is one acknowledgement
  });

  it('refuses what crew may not change and what offline cannot change, without losing the rest of the batch', async () => {
    const t = await setup();
    const r = await t.sync('rohan', { kind: 'GIG_EDIT', opId: randomUUID(), gigId: GIG, baseVersion: 1, patch: { curfewAt: T(18) } }, { kind: 'ACK', opId: randomUUID(), gigId: GIG });
    expect(r[0]).toMatchObject({ status: 'REJECTED' });
    expect(r[1]).toMatchObject({ status: 'APPLIED' });
    const bad = await t.call('rohan', 'POST', '/sync/writes', { ops: [{ kind: 'GIG_EDIT', opId: randomUUID(), gigId: GIG, baseVersion: 1, patch: { status: 'CANCELLED' } }] });
    expect(bad.statusCode).toBe(400);
    expect((await t.call('rohan', 'POST', '/sync/writes', { ops: [] })).statusCode).toBe(400);
  });
});

describe('conflicts (US-00.08)', () => {
  it('shows before, theirs and mine when the manager moved soundcheck while the phone was offline, and applies nothing', async () => {
    const t = await setup();
    await t.call('manager', 'PATCH', `/gigs/${GIG}`, { soundcheckAt: T(13, 30) }); // online edit: version 2
    const [c] = await t.sync('meera', { kind: 'GIG_EDIT', opId: randomUUID(), gigId: GIG, baseVersion: 1, patch: { soundcheckAt: T(12, 30) } });
    expect(c).toMatchObject({ status: 'CONFLICT', currentVersion: 2 });
    expect(c!['conflicts']).toEqual([{ field: 'SOUNDCHECK', label: 'Soundcheck', before: T(12), theirs: T(13, 30), mine: T(12, 30) }]);
    expect((await t.gig())['soundcheckAt']).toBe(T(13, 30)); // nothing was overwritten
  });

  it('keeps mine when the person chooses it, and tells the crew like any other change', async () => {
    const t = await setup();
    await t.call('manager', 'PATCH', `/gigs/${GIG}`, { soundcheckAt: T(13, 30) });
    const [r] = await t.sync('meera', { kind: 'GIG_EDIT', opId: randomUUID(), gigId: GIG, baseVersion: 2, patch: { soundcheckAt: T(12, 30) }, resolution: 'MINE' });
    expect(r).toMatchObject({ status: 'APPLIED', kept: 'MINE', version: 3 });
    expect((await t.gig())['soundcheckAt']).toBe(T(12, 30));
    // Going through the normal edit path means the change log (which drives the crew alert and the acknowledgement request) records it.
    expect((await t.pg.query(`SELECT field FROM gig_changes WHERE version = 3`)).rows).toEqual([{ field: 'SOUNDCHECK' }]);
  });

  it('keeps theirs when the person chooses that: nothing is written', async () => {
    const t = await setup();
    await t.call('manager', 'PATCH', `/gigs/${GIG}`, { soundcheckAt: T(13, 30) });
    const [r] = await t.sync('meera', { kind: 'GIG_EDIT', opId: randomUUID(), gigId: GIG, baseVersion: 2, patch: { soundcheckAt: T(12, 30) }, resolution: 'THEIRS' });
    expect(r).toMatchObject({ status: 'APPLIED', kept: 'THEIRS', version: 2 });
    expect((await t.gig())['dayVersion']).toBe(2);
  });

  it('is not a conflict when the other edit touched a different field, or ended in the same place', async () => {
    const t = await setup();
    await t.call('manager', 'PATCH', `/gigs/${GIG}`, { curfewAt: T(17, 30), soundcheckAt: T(13) });
    const [r] = await t.sync('meera', { kind: 'GIG_EDIT', opId: randomUUID(), gigId: GIG, baseVersion: 1, patch: { loadInAt: T(10), soundcheckAt: T(13) } });
    expect(r).toMatchObject({ status: 'APPLIED' });
    const g = await t.gig();
    expect(g['loadInAt']).toBe(T(10));
    expect(g['curfewAt']).toBe(T(17, 30)); // the manager's change is still there
  });

  it('merges notes field by field, so neither edit is lost', async () => {
    const t = await setup();
    await t.call('manager', 'PATCH', `/gigs/${GIG}`, { hospitalityNotes: 'Veg meals\nParking at gate 2' });
    const [r] = await t.sync('meera', { kind: 'GIG_EDIT', opId: randomUUID(), gigId: GIG, baseVersion: 1, baseNotes: { hospitalityNotes: 'Veg meals' }, patch: { hospitalityNotes: 'Veg meals\nGreen room has a fridge' } });
    expect(r).toMatchObject({ status: 'APPLIED', mergedNotes: ['hospitalityNotes'] });
    expect((await t.gig())['hospitalityNotes']).toBe('Veg meals\nParking at gate 2\nGreen room has a fridge');
  });

  it('never changes an issued invoice from the queue', async () => {
    const t = await setup();
    const [r] = await t.sync('meera', { kind: 'INVOICE_EDIT', opId: randomUUID(), invoiceId: INV, patch: { taxable_paise: 1 } });
    expect(r).toMatchObject({ status: 'REJECTED' });
    expect(r!['message']).toContain('Issue a credit note instead');
    expect((await t.pg.query(`SELECT taxable_paise::text AS t FROM invoices`)).rows).toEqual([{ t: '100000' }]);
  });
});

describe('adding a gig offline (US-00.07)', () => {
  it('creates the gig once however many times the phone sends it, and returns its id', async () => {
    const t = await setup();
    const op = { kind: 'GIG_CREATE', opId: randomUUID(), gig: { workspaceId: WB, title: 'Hyderabad Club Night', eventDate: '2027-03-05', cityIata: 'hyd', status: 'INQUIRY', grossFeePaise: 8_000_000 } };
    const [a] = await t.sync('meera', op);
    expect(a).toMatchObject({ status: 'APPLIED' });
    expect(typeof a!['gigId']).toBe('string');
    const [b] = await t.sync('meera', op);
    expect(b).toMatchObject({ status: 'APPLIED', duplicate: true, gigId: a!['gigId'] });
    expect((await t.pg.query(`SELECT title, venue_city_iata AS city FROM gigs WHERE title = 'Hyderabad Club Night'`)).rows).toEqual([{ title: 'Hyderabad Club Night', city: 'HYD' }]);
  });

  it('refuses crew, and a Free workspace past its monthly limit, with the reason', async () => {
    const t = await setup();
    const crew = await t.sync('rohan', { kind: 'GIG_CREATE', opId: randomUUID(), gig: { workspaceId: WB, title: 'Nope', eventDate: '2027-03-06' } });
    expect(crew[0]).toMatchObject({ status: 'REJECTED' });
    await t.pg.exec(`UPDATE workspaces SET plan = 'FREE'`);
    const results = await t.sync('meera', ...[1, 2, 3, 4, 5, 6].map((i) => ({ kind: 'GIG_CREATE', opId: randomUUID(), gig: { workspaceId: WB, title: `Queued ${i}`, eventDate: `2027-04-0${i}` } })));
    expect(results.filter((r) => r['status'] === 'APPLIED').length).toBe(4); // the seed gig already uses one of the five
    const last = results[5]!;
    expect(last).toMatchObject({ status: 'REJECTED' });
    expect(String(last['message'])).toContain('allows 5 gigs a month');
  });
});
