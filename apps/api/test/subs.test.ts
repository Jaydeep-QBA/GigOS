import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import type { SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { buildServer } from '../src/server.js';
import { SubService, SUB_FILLED_TEMPLATE, SUB_OFFER_TEMPLATE } from '../src/subs/service.js';

const T0 = Date.parse('2027-02-10T08:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', tara: '00000000-0000-4000-8000-0000000000a4' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const GIG = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const SPLIT = '00000000-0000-4000-8000-0000000000d1';

class FakeWa implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  fail = false;
  async sendTemplate(to: string, template: string, params: string[]): Promise<SendResult> {
    if (this.fail) return { ok: false, permanent: true, error: 'template not approved' };
    this.sent.push({ to, template, params });
    return { ok: true, id: `m${this.sent.length}` };
  }
  offers() { return this.sent.filter((m) => m.template === SUB_OFFER_TEMPLATE); }
  tokenFor(phone: string): string { return this.offers().filter((m) => m.to === phone).at(-1)!.params[4]!.split('/').pop()!; }
}

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.tara}', '+919820000004', 'Tara', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW');
    INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, venue_name, venue_city_iata, created_by)
      VALUES ('${GIG}', '${WB}', 'Pune Arena Afterparty', 'CORPORATE', '2027-02-20', 'CONFIRMED', 'Pune Arena', 'PNQ', '${U.meera}'),
             ('${OTHER}', '${WB}', 'Goa club night', 'CORPORATE', '2027-02-20', 'CONFIRMED', 'Club', 'GOI', '${U.meera}');
    INSERT INTO gig_lineup_splits (split_id, gig_id, workspace_id, user_id, role_label, offer_status, payout_paise) VALUES ('${SPLIT}', '${GIG}', '${WB}', '${U.rohan}', 'Guitar', 'ACCEPTED', 800000);
  `);
  const db = adaptPglite(pg);
  const clock = { t: T0 };
  const wa = new FakeWa();
  const subs = new SubService(db, wa, 'https://app.test', () => new Date(clock.t));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const app = buildServer({ store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {}, subs: { subs, tokens, now: () => clock.t } });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const pub = (method: 'GET' | 'POST', url: string) => app.inject({ method, url, payload: method === 'POST' ? ({} as never) : undefined });
  const addSub = (name: string, phone: string, rank: number, extra: Record<string, unknown> = {}) => call('meera', 'POST', `/workspaces/${WB}/subs`, { name, phone, roleLabel: 'Guitar', callRank: rank, ...extra });
  return { pg, call, pub, clock, wa, subs, addSub };
}

describe('sub roster', () => {
  it('keeps subs for the admin only and ignores a repeat', async () => {
    const t = await setup();
    expect((await t.addSub('Karan', '98200 11111', 1)).statusCode).toBe(201);
    expect((await t.addSub('Karan S', '+919820011111', 2)).statusCode).toBe(201); // same person and role: updated, not doubled
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/subs`)).json().subs).toHaveLength(1);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/subs`)).json().subs[0]).toMatchObject({ name: 'Karan S', phone: '+919820011111', callRank: 2 });
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/subs`)).json().subs).toEqual([]); // crew see nothing
    expect((await t.call('rohan', 'POST', `/workspaces/${WB}/subs`, { name: 'X', phone: '9820099999', roleLabel: 'Guitar' })).statusCode).toBe(403);
    expect((await t.addSub('Bad', '123', 1)).statusCode).toBe(400);
  });
});

describe('Auto-Book cascade (US-03.13)', () => {
  it('asks one at a time, moves on at a decline or a timeout, and tells the admin when it runs out', async () => {
    const t = await setup();
    await t.addSub('Karan', '9820011111', 1);
    await t.addSub('Dev', '9820022222', 2);
    await t.addSub('Isha', '9820033333', 3);
    const made = await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'AUTO', replacesSplitId: SPLIT, timerMinutes: 60 });
    expect(made.statusCode).toBe(201);
    const slot = made.json().slot;
    expect(slot).toMatchObject({ roleLabel: 'Guitar', status: 'OPEN', payoutPaise: 800000, mode: 'AUTO' });
    expect(slot.offers.map((o: { status: string }) => o.status)).toEqual(['PENDING', 'QUEUED', 'QUEUED']);
    expect(t.wa.offers().map((m) => m.to)).toEqual(['+919820011111']);
    expect(t.wa.offers()[0]!.params.slice(0, 4)).toEqual(['Karan', 'The Kaveri Collective', 'Pune Arena Afterparty on 20 Feb 2027', '₹8,000']);

    // Karan declines: Dev is asked straight away.
    expect((await t.pub('POST', `/public/sub/${t.wa.tokenFor('+919820011111')}/decline`)).json().result).toBe('DECLINED');
    expect(t.wa.offers().map((m) => m.to)).toEqual(['+919820011111', '+919820022222']);

    // Dev does not answer within the hour: Isha is asked.
    t.clock.t += 61 * 60_000;
    expect((await t.subs.tick(new Date(t.clock.t))).expired).toBe(1);
    expect(t.wa.offers().map((m) => m.to).at(-1)).toBe('+919820033333');
    // Dev's late yes does nothing.
    const late = await t.pub('POST', `/public/sub/${t.wa.tokenFor('+919820022222')}/accept`);
    expect(late.json().result).toBe('TOO_LATE');

    // Isha is the last one. When her time passes the admin is told, with a nudge toward Shotgun.
    t.clock.t += 61 * 60_000;
    await t.subs.tick(new Date(t.clock.t));
    const after = (await t.call('meera', 'GET', `/sub-slots/${slot.slotId}`)).json().slot;
    expect(after.status).toBe('EXHAUSTED');
    expect(after.suggestShotgun).toBe(true);
    expect(after.events.map((e: { kind: string }) => e.kind)).toEqual(['START', 'OFFER', 'DECLINED', 'OFFER', 'TIMEOUT', 'OFFER', 'LATE_ACCEPT', 'TIMEOUT', 'EXHAUSTED']);
    expect(after.offers.map((o: { status: string }) => o.status)).toEqual(['DECLINED', 'EXPIRED', 'EXPIRED']);
  });

  it('stops at the first yes, puts a registered sub on the gig as crew with the agreed pay, and clears the replaced member', async () => {
    const t = await setup();
    await t.addSub('Tara', '9820000004', 1); // already has an account
    await t.addSub('Dev', '9820022222', 2);
    const slot = (await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'AUTO', replacesSplitId: SPLIT })).json().slot;
    const pg = t.pg;
    const r = await t.pub('POST', `/public/sub/${t.wa.tokenFor('+919820000004')}/accept`);
    expect(r.json().result).toBe('ACCEPTED');
    const done = (await t.call('meera', 'GET', `/sub-slots/${slot.slotId}`)).json().slot;
    expect(done).toMatchObject({ status: 'FILLED', onboarding: 'ADDED', filledBy: 'Tara' });
    expect(done.offers.map((o: { status: string }) => o.status)).toEqual(['ACCEPTED', 'CLOSED']);
    expect(t.wa.offers()).toHaveLength(1); // Dev was never asked, so is not told it is filled
    expect((await pg.query(`SELECT role FROM workspace_members WHERE user_id = '${U.tara}'`)).rows).toEqual([{ role: 'ROLE_CREW' }]);
    expect((await pg.query(`SELECT offer_status, payout_paise::text AS p FROM gig_lineup_splits WHERE user_id = '${U.tara}' AND gig_id = '${GIG}'`)).rows).toEqual([{ offer_status: 'ACCEPTED', p: '800000' }]);
    expect((await pg.query(`SELECT offer_status FROM gig_lineup_splits WHERE split_id = '${SPLIT}'`)).rows).toEqual([{ offer_status: 'SUB_CASCADED' }]);
    // Crew never see the cascade, only the admin does.
    expect((await t.call('tara', 'GET', `/gigs/${GIG}/sub-slots`)).json().slots).toEqual([]);
    expect((await t.pub('GET', `/public/sub/${t.wa.tokenFor('+919820000004')}`)).json().state).toBe('ACCEPTED');
  });

  it('invites a sub who has no account yet', async () => {
    const t = await setup();
    await t.addSub('Karan', '9820011111', 1);
    const slot = (await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'AUTO', roleLabel: 'Guitar', payoutPaise: 500000 })).json().slot;
    await t.pub('POST', `/public/sub/${t.wa.tokenFor('+919820011111')}/accept`);
    expect((await t.call('meera', 'GET', `/sub-slots/${slot.slotId}`)).json().slot.onboarding).toBe('INVITED');
    expect((await t.pg.query(`SELECT role, phone_e164, default_fee_paise::text AS fee FROM invitations WHERE workspace_id = '${WB}'`)).rows).toEqual([{ role: 'ROLE_CREW', phone_e164: '+919820011111', fee: '500000' }]);
  });

  it('can be cancelled, and a cancelled link says so', async () => {
    const t = await setup();
    await t.addSub('Karan', '9820011111', 1);
    const slot = (await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'AUTO', roleLabel: 'Guitar' })).json().slot;
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'SHOTGUN', roleLabel: 'Guitar' })).statusCode).toBe(409); // one open call per role
    const tok = t.wa.tokenFor('+919820011111');
    expect((await t.call('meera', 'DELETE', `/sub-slots/${slot.slotId}`)).statusCode).toBe(200);
    expect((await t.pub('GET', `/public/sub/${tok}`)).json().state).toBe('CANCELLED');
    expect((await t.pub('POST', `/public/sub/${tok}/accept`)).json().result).toBe('TOO_LATE');
    expect((await t.pub('GET', '/public/sub/not-a-real-token-at-all-0123')).statusCode).toBe(404);
  });
});

describe('Shotgun (US-03.14)', () => {
  it('asks every eligible sub at once, and the first yes wins even when two answer together', async () => {
    const t = await setup();
    await t.addSub('Karan', '9820011111', 1);
    await t.addSub('Dev', '9820022222', 2);
    await t.addSub('Isha', '9820033333', 3);
    const slot = (await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'SHOTGUN', roleLabel: 'Guitar', payoutPaise: 600000 })).json().slot;
    expect(t.wa.offers()).toHaveLength(3);
    expect(slot.offers.every((o: { status: string }) => o.status === 'PENDING')).toBe(true);

    const [a, b] = await Promise.all([
      t.pub('POST', `/public/sub/${t.wa.tokenFor('+919820011111')}/accept`),
      t.pub('POST', `/public/sub/${t.wa.tokenFor('+919820022222')}/accept`),
    ]);
    expect([a.json().result, b.json().result].sort()).toEqual(['ACCEPTED', 'TOO_LATE']);
    const done = (await t.call('meera', 'GET', `/sub-slots/${slot.slotId}`)).json().slot;
    expect(done.status).toBe('FILLED');
    expect(done.offers.filter((o: { status: string }) => o.status === 'ACCEPTED')).toHaveLength(1);
    // Everyone else who was asked is told it is filled: the loser and the one who never answered.
    const filled = t.wa.sent.filter((m) => m.template === SUB_FILLED_TEMPLATE);
    expect(filled).toHaveLength(2);
    expect(filled.map((m) => m.to).includes(t.wa.sent.find((m) => m.template === SUB_FILLED_TEMPLATE)!.to)).toBe(true);
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM invitations`)).rows).toEqual([{ n: 1 }]); // one booking, one invitation
    // A late yes after it is filled books nothing.
    expect((await t.pub('POST', `/public/sub/${t.wa.tokenFor('+919820033333')}/accept`)).json().result).toBe('TOO_LATE');
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM invitations`)).rows).toEqual([{ n: 1 }]);
    expect(done.events.some((e: { kind: string }) => e.kind === 'LATE_ACCEPT')).toBe(true); // the losing yes is on the record, with no booking
  });

  it('only asks subs who fit: right role, same city, and free that day', async () => {
    const t = await setup();
    await t.addSub('Karan', '9820011111', 1, { cityIata: 'PNQ' });
    await t.addSub('Meher', '9820044444', 2, { cityIata: 'BOM' }); // wrong city
    await t.addSub('Tara', '9820000004', 3); // free
    await t.pg.exec(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${OTHER}', '${WB}', '${U.tara}', 'Guitar', 'ACCEPTED')`); // now booked on the same date
    await t.call('meera', 'POST', `/workspaces/${WB}/subs`, { name: 'Zed', phone: '9820055555', roleLabel: 'Drums' });
    const slot = (await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'SHOTGUN', roleLabel: 'guitar' })).json().slot;
    expect(slot.offers.map((o: { subName: string }) => o.subName)).toEqual(['Karan']);
    const none = await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'SHOTGUN', roleLabel: 'Keys' });
    expect(none.statusCode).toBe(400);
    expect(none.json().message).toContain('No Keys sub is free');
  });

  it('writes a failed send to the feed and lets the admin share the link by hand', async () => {
    const t = await setup();
    t.wa.fail = true;
    await t.addSub('Karan', '9820011111', 1);
    const slot = (await t.call('meera', 'POST', `/gigs/${GIG}/sub-slots`, { mode: 'AUTO', roleLabel: 'Guitar' })).json().slot;
    const seen = (await t.call('meera', 'GET', `/sub-slots/${slot.slotId}`)).json().slot;
    expect(seen.events.map((e: { kind: string }) => e.kind)).toEqual(['START', 'OFFER', 'SEND_FAILED']);
    const l = (await t.call('meera', 'POST', `/sub-slots/${slot.slotId}/offers/${seen.offers[0].offerId}/link`)).json().link as string;
    expect(l).toMatch(/^https:\/\/app\.test\/sub\/[A-Za-z0-9_-]{20,}$/);
    const pubView = (await t.pub('GET', `/public/sub/${l.split('/').pop()}`)).json();
    expect(pubView).toMatchObject({ state: 'OPEN', roleLabel: 'Guitar', artist: 'The Kaveri Collective' });
    expect(JSON.stringify(pubView)).not.toContain('Rohan'); // nothing about the rest of the band
    expect((await t.call('rohan', 'POST', `/sub-slots/${slot.slotId}/offers/${seen.offers[0].offerId}/link`)).statusCode).toBe(404);
  });
});
