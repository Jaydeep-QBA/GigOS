import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { AviationStackProvider, type FlightStatusProvider } from '../src/flights/provider.js';
import { FlightWatcher } from '../src/flights/watcher.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { UserMessenger } from '../src/notify/direct.js';
import type { PushMessage, PushResult, PushSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2027-02-20T05:00:00Z'); // 10:30 IST on the day
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', lone: '00000000-0000-4000-8000-0000000000a9' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const GIG = '00000000-0000-4000-8000-0000000000c1';
const LEG = '00000000-0000-4000-8000-0000000000d1';

class FakePush implements PushSender {
  sent: PushMessage[] = [];
  async send(m: PushMessage[]): Promise<PushResult[]> { this.sent.push(...m); return m.map(() => ({ ok: true, id: 'x' }) as PushResult); }
}
class FakeWa implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  async sendTemplate(to: string, template: string, params: string[]): Promise<SendResult> { this.sent.push({ to, template, params }); return { ok: true, id: 'w' }; }
}
class FakeFlights implements FlightStatusProvider {
  calls = 0;
  constructor(public next: Awaited<ReturnType<FlightStatusProvider['status']>> | 'THROW') {}
  async status() { this.calls++; if (this.next === 'THROW') throw new Error('down'); return this.next; }
}

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.lone}', '+919820000009', 'No Device', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    UPDATE workspaces SET plan = 'SOLO_PRO';
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW');
    INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, venue_name, load_in_at, created_by)
      VALUES ('${GIG}', '${WB}', 'Mumbai Arena', 'CORPORATE', '2027-02-20', 'CONFIRMED', 'Arena', '2027-02-20T12:30:00Z', '${U.meera}');
    INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${GIG}', '${WB}', '${U.rohan}', 'Drums', 'ACCEPTED');
    INSERT INTO travel_legs (leg_id, gig_id, workspace_id, traveler_user_id, mode, carrier_code, flight_number, origin_iata, dest_iata, dep_at, arr_at)
      VALUES ('${LEG}', '${GIG}', '${WB}', '${U.rohan}', 'FLIGHT', '6E', '2145', 'DEL', 'BOM', '2027-02-20T09:05:00Z', '2027-02-20T11:20:00Z');
    INSERT INTO push_tokens (user_id, token, platform) VALUES ('${U.meera}', 'ExpoPushToken[meera]', 'android'), ('${U.rohan}', 'ExpoPushToken[rohan]', 'android');
  `);
  const db = adaptPglite(pg);
  const push = new FakePush();
  const wa = new FakeWa();
  const clock = { t: NOW };
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const app = buildServer({ store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => clock.t } });
  const call = async (as: 'meera' | 'rohan', method: 'GET' | 'POST', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const watcher = (p: FlightStatusProvider) => new FlightWatcher(db, p, new UserMessenger(db, push, wa));
  return { pg, call, push, wa, watcher, clock };
}

describe('reading a pasted confirmation (US-05.01)', () => {
  it('returns proposals and saves nothing', async () => {
    const t = await setup();
    const r = await t.call('rohan', 'POST', `/gigs/${GIG}/travel/parse`, { text: 'PNR: QX7K2M\n20 Feb 2027\n6E 2145 DEL → BOM 14:35 16:50' });
    expect(r.statusCode).toBe(200);
    expect(r.json().legs[0]).toMatchObject({ mode: 'FLIGHT', flightNumber: '2145', originIata: 'DEL', destIata: 'BOM', pnr: 'QX7K2M' });
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM travel_legs`)).rows).toEqual([{ n: 1 }]); // just the seeded one
    expect((await t.call('rohan', 'POST', `/gigs/${GIG}/travel/parse`, { text: 'short' })).statusCode).toBe(400);
  });
});

describe('flight delay alerts (US-05.09)', () => {
  it('tells the traveller and the bandleader once, and shows the status on the Day Sheet', async () => {
    const t = await setup();
    const flights = new FlightWatcher(adaptPglite(t.pg), new FakeFlights({ state: 'DELAYED', estDepAt: '2027-02-20T09:50:00.000Z', estArrAt: '2027-02-20T12:05:00.000Z' }), new UserMessenger(adaptPglite(t.pg), t.push, t.wa));
    const r = await flights.tick(new Date(NOW));
    expect(r).toEqual({ checked: 1, alerts: 1, errors: 0 });
    expect(t.push.sent.map((m) => m.to).sort()).toEqual(['ExpoPushToken[meera]', 'ExpoPushToken[rohan]']);
    expect(t.push.sent[0]).toMatchObject({ title: 'Flight delayed 45 min: 6E 2145 DEL → BOM', data: { type: 'FLIGHT', gigId: GIG } });
    expect(t.push.sent[0]!.body).toContain('first call is 18:00 IST'); // lands about 17:35, call 18:00
    const sheet = (await t.call('rohan', 'GET', `/gigs/${GIG}/daysheet`)).json();
    expect(sheet.travel[0].flightStatus).toMatchObject({ state: 'DELAYED', delayMinutes: 45 });
  });

  it('does not repeat the same alert, and stays quiet for a flight with nothing new', async () => {
    const t = await setup();
    const p = new FakeFlights({ state: 'DELAYED', estDepAt: '2027-02-20T09:50:00.000Z' });
    const w = t.watcher(p);
    await w.tick(new Date(NOW));
    const n = t.push.sent.length;
    expect(await w.tick(new Date(NOW + 5 * 60_000))).toEqual({ checked: 0, alerts: 0, errors: 0 }); // looked 5 minutes ago
    expect((await w.tick(new Date(NOW + 11 * 60_000))).alerts).toBe(0); // looked again: same delay, nobody told twice
    expect(p.calls).toBe(2);
    expect(t.push.sent.length).toBe(n);
  });

  it('falls back to a WhatsApp template when the person has no device, and tells nobody when the service is down', async () => {
    const t = await setup();
    await t.pg.exec(`UPDATE push_tokens SET disabled_at = now() WHERE user_id = '${U.rohan}'`);
    const down = t.watcher(new FakeFlights('THROW'));
    expect(await down.tick(new Date(NOW))).toEqual({ checked: 0, alerts: 0, errors: 1 });
    expect(t.push.sent).toEqual([]);
    const w = t.watcher(new FakeFlights({ state: 'CANCELLED' }));
    await w.tick(new Date(NOW + 20 * 60_000));
    expect(t.wa.sent.map((m) => [m.to, m.template])).toEqual([['+919820000003', 'flight_alert_v1']]);
    expect(t.push.sent.map((m) => m.to)).toEqual(['ExpoPushToken[meera]']);
  });

  it('ignores flights that are far away, already landed, or on a cancelled gig', async () => {
    const t = await setup();
    const p = new FakeFlights({ state: 'DELAYED', estDepAt: '2027-02-20T10:00:00.000Z' });
    expect((await t.watcher(p).tick(new Date(NOW - 3 * 86_400_000))).checked).toBe(0);
    await t.pg.exec(`UPDATE travel_legs SET status_json = '{"state":"LANDED","delayMinutes":0,"checkedAt":"2027-02-20T00:00:00Z"}'`);
    expect((await t.watcher(p).tick(new Date(NOW))).checked).toBe(0);
    await t.pg.exec(`UPDATE travel_legs SET status_json = NULL; UPDATE gigs SET status = 'CANCELLED'`);
    expect((await t.watcher(p).tick(new Date(NOW))).checked).toBe(0);
    expect(p.calls).toBe(0);
  });
});

describe('AviationStack reader', () => {
  const body = (row: unknown) => async () => ({ status: 200, json: async () => ({ data: [row] }) });
  it('reads a delayed and a cancelled flight from the documented response shape', async () => {
    const d = new AviationStackProvider('k', body({ flight_status: 'scheduled', departure: { estimated: '2027-02-20T09:50:00+00:00', delay: 45 }, arrival: { estimated: '2027-02-20T12:05:00+00:00' } }));
    expect(await d.status('6E', '2145', '2027-02-20')).toEqual({ state: 'DELAYED', estDepAt: '2027-02-20T09:50:00.000Z', estArrAt: '2027-02-20T12:05:00.000Z' });
    const c = new AviationStackProvider('k', body({ flight_status: 'cancelled' }));
    expect(await c.status('6E', '2145', '2027-02-20')).toEqual({ state: 'CANCELLED' });
  });
  it('returns null for an unknown flight and throws when the service fails', async () => {
    expect(await new AviationStackProvider('k', async () => ({ status: 200, json: async () => ({ data: [] }) })).status('6E', '1', '2027-02-20')).toBeNull();
    await expect(new AviationStackProvider('k', async () => ({ status: 503, json: async () => ({}) })).status('6E', '1', '2027-02-20')).rejects.toThrow('HTTP 503');
    await expect(new AviationStackProvider('k', async () => ({ status: 200, json: async () => ({ error: { code: 'usage_limit_reached' } }) })).status('6E', '1', '2027-02-20')).rejects.toThrow();
  });
});
