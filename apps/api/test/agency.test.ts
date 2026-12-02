import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { AgencyService } from '../src/agency/service.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { GigRepo } from '../src/gigs/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2027-01-05T05:00:00Z');
const U = { sana: '00000000-0000-4000-8000-0000000000c1', rohan: '00000000-0000-4000-8000-0000000000c2', outsider: '00000000-0000-4000-8000-0000000000c3' };
const WA = '00000000-0000-4000-8000-0000000000d1'; // the agency
const WB = '00000000-0000-4000-8000-0000000000d2'; // an ordinary band

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.sana}', '+919820000011', 'Sana', '1990-01-01'), ('${U.rohan}', '+919820000012', 'Rohan', '1990-01-01'), ('${U.outsider}', '+919820000013', 'Out', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WA}', 'AGENCY', 'Dhun Artists', '${U.sana}'), ('${WB}', 'BAND', 'A Band', '${U.sana}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WA}', '${U.sana}', 'ROLE_ADMIN'), ('${WA}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.sana}', 'ROLE_ADMIN');
  `);
  const db = adaptPglite(pg);
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const gigs = new GigRepo(db);
  const app = buildServer({
    store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs, daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    agency: { agency: new AgencyService(db, gigs), tokens, now: () => NOW },
  });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], NOW)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const act = async (name: string, home = 'BOM') => (await call('sana', 'POST', `/workspaces/${WA}/acts`, { name, homeCityIata: home })).json().act.actId as string;
  return { call, act, pg };
}

describe('agency acts', () => {
  it('manages a roster of acts, only for agency workspaces and only for managers', async () => {
    const t = await setup();
    const a = await t.call('sana', 'POST', `/workspaces/${WA}/acts`, { name: 'Aarav Band', homeCityIata: 'bom' });
    expect(a.statusCode).toBe(201);
    expect(a.json().act).toMatchObject({ name: 'Aarav Band', homeCityIata: 'BOM' });
    expect((await t.call('sana', 'POST', `/workspaces/${WA}/acts`, { name: ' aarav band ' })).statusCode).toBe(409);
    expect((await t.call('sana', 'POST', `/workspaces/${WB}/acts`, { name: 'Nope' })).statusCode).toBe(400);
    expect((await t.call('rohan', 'GET', `/workspaces/${WA}/acts`)).statusCode).toBe(403);
    expect((await t.call('outsider', 'GET', `/workspaces/${WA}/acts`)).statusCode).toBe(404);
    expect((await t.call('sana', 'GET', `/workspaces/${WA}/acts`)).json().acts).toHaveLength(1);
    expect((await t.call('sana', 'DELETE', `/workspaces/${WA}/acts/${a.json().act.actId}`)).statusCode).toBe(200);
    expect((await t.call('sana', 'GET', `/workspaces/${WA}/acts`)).json().acts).toHaveLength(0);
    // The name can be reused once the old act is archived.
    expect((await t.call('sana', 'POST', `/workspaces/${WA}/acts`, { name: 'Aarav Band' })).statusCode).toBe(201);
  });
});

describe('roster and tours', () => {
  it('shows each act\'s dates and which acts are free', async () => {
    const t = await setup();
    const a = await t.act('Aarav Band');
    const b = await t.act('Beats');
    expect((await t.call('sana', 'POST', `/workspaces/${WA}/tours`, { actId: a, name: 'Jan run', stops: [{ eventDate: '2027-02-01', cityIata: 'BOM', venueName: 'Blue Frog' }, { eventDate: '2027-02-03', cityIata: 'BLR', venueName: 'Biergarten' }, { eventDate: '2027-02-05', cityIata: 'DEL' }] })).statusCode).toBe(201);
    const first = (await t.call('sana', 'GET', `/workspaces/${WA}/tours`)).json().tours[0];
    const held = await t.call('sana', 'POST', `/tours/${first.tourId}/holds`);
    expect(held.statusCode).toBe(201);
    expect(held.json()).toMatchObject({ created: 3, skipped: 0 });
    expect(held.json().tour.status).toBe('HELD');

    const roster = (await t.call('sana', 'GET', `/workspaces/${WA}/roster?from=2027-02-01&to=2027-02-28`)).json();
    const ra = roster.acts.find((x: { actId: string }) => x.actId === a);
    const rb = roster.acts.find((x: { actId: string }) => x.actId === b);
    expect(ra.days.map((d: { date: string; state: string }) => [d.date, d.state])).toEqual([['2027-02-01', 'HELD'], ['2027-02-03', 'HELD'], ['2027-02-05', 'HELD']]);
    expect(rb.days).toEqual([]);
    expect(ra.gigsInConflict).toBe(0);

    // Running the holds again does nothing new.
    const again = await t.call('sana', 'POST', `/tours/${first.tourId}/holds`);
    expect(again.json()).toMatchObject({ created: 0, skipped: 3 });
    expect((await t.call('sana', 'GET', `/workspaces/${WA}/roster?from=2027-02-01&to=2026-01-01`)).statusCode).toBe(400);
  });

  it('flags an impossible hop in a plan, and checks it against what the act already has', async () => {
    const t = await setup();
    const a = await t.act('Aarav Band');
    const stops = [
      { eventDate: '2027-03-01', cityIata: 'BOM', setEndAt: '2027-03-01T11:30:00Z' },
      { eventDate: '2027-03-01', cityIata: 'BLR', loadInAt: '2027-03-01T14:00:00Z' },
    ];
    const check = (await t.call('sana', 'POST', `/workspaces/${WA}/tours/check`, { actId: a, stops })).json().check;
    expect(check.ok).toBe(false);
    expect(check.legs[0]).toMatchObject({ gapMinutes: 150, requiredMinutes: 270, shortfallMinutes: 120 });

    // A confirmed gig already sits in Goa the day before; Mumbai load-in three hours after the Goa curfew is too tight.
    await t.call('sana', 'POST', '/gigs', { workspaceId: WA, title: 'Goa wedding', eventDate: '2027-04-09', status: 'CONFIRMED', cityIata: 'GOI', setEndAt: '2027-04-09T17:30:00Z' }).then((r) => {
      // actId is not a public field of the create route, so the gig is assigned to the act directly.
      expect(r.statusCode).toBe(201);
      return t.pg.query(`UPDATE gigs SET act_id = '${a}' WHERE gig_id = '${r.json().gig.id}'`);
    });
    const next = (await t.call('sana', 'POST', `/workspaces/${WA}/tours/check`, { actId: a, stops: [{ eventDate: '2027-04-10', cityIata: 'BOM', loadInAt: '2027-04-09T20:30:00Z' }] })).json().check;
    expect(next.ok).toBe(false);
    expect(next.conflicts[0]).toMatchObject({ type: 'IMPOSSIBLE_TRANSIT' });
  });

  it('refuses to rewrite stops that already have holds, and to hold over a confirmed clash', async () => {
    const t = await setup();
    const a = await t.act('Aarav Band');
    const tour = (await t.call('sana', 'POST', `/workspaces/${WA}/tours`, { actId: a, name: 'Short', stops: [{ eventDate: '2027-05-01', cityIata: 'BOM' }] })).json().tour;
    expect((await t.call('sana', 'PUT', `/tours/${tour.tourId}/stops`, { stops: [{ eventDate: '2027-05-02', cityIata: 'PNQ' }] })).json().tour.stops[0].cityIata).toBe('PNQ');
    await t.call('sana', 'POST', `/tours/${tour.tourId}/holds`);
    expect((await t.call('sana', 'PUT', `/tours/${tour.tourId}/stops`, { stops: [{ eventDate: '2027-05-03', cityIata: 'PNQ' }] })).statusCode).toBe(400);
    expect((await t.call('rohan', 'GET', `/tours/${tour.tourId}`)).statusCode).toBe(404);
    expect((await t.call('sana', 'POST', `/workspaces/${WA}/tours`, { actId: a, name: 'x', stops: [{ eventDate: '2027-05-03', cityIata: 'BOMBAY' }] })).statusCode).toBe(400);
  });
});

describe('festival curfews', () => {
  it('checks a delay on one stage against the shared curfew and cross-stage acts without changing anything', async () => {
    const t = await setup();
    const fest = (await t.call('sana', 'POST', `/workspaces/${WA}/festivals`, { name: 'Sunburn Lite', eventDate: '2027-03-06', curfewAt: '2027-03-06T18:30:00Z', changeoverMinutes: 15, actTravelMinutes: 30 })).json().festival;
    const at = (hhmm: string) => `2027-03-06T${hhmm}:00Z`;
    const put = await t.call('sana', 'PUT', `/festivals/${fest.festivalId}/slots`, { slots: [
      { stage: 'Main', act: 'Aarav', startAt: at('15:00'), endAt: at('16:00') },
      { stage: 'Main', act: 'Beats', startAt: at('16:15'), endAt: at('17:15') },
      { stage: 'Main', act: 'Closer', startAt: at('17:30'), endAt: at('18:15') },
      { stage: 'Side', act: 'beats', startAt: at('17:45'), endAt: at('18:15') },
    ] });
    expect(put.statusCode).toBe(200);
    expect(put.json().check.ok).toBe(true);

    const slotId = (await t.call('sana', 'GET', `/festivals/${fest.festivalId}`)).json().check.slots.find((s: { act: string }) => s.act === 'Aarav').id;
    const slip = (await t.call('sana', 'POST', `/festivals/${fest.festivalId}/slip`, { slotId, minutes: 40 })).json();
    expect(slip.check.ok).toBe(false);
    expect(slip.check.trimByStage).toEqual([{ stage: 'Main', minutes: 25 }]);
    const side = slip.check.slots.find((s: { stage: string }) => s.stage === 'Side');
    expect(side.issues[0]).toMatchObject({ kind: 'ACT_CLASH' });

    // The published order is untouched by the what-if.
    expect((await t.call('sana', 'GET', `/festivals/${fest.festivalId}`)).json().check.ok).toBe(true);
    expect((await t.call('sana', 'POST', `/festivals/${fest.festivalId}/slip`, { slotId: '00000000-0000-4000-8000-000000000000', minutes: 5 })).statusCode).toBe(404);
    expect((await t.call('sana', 'PUT', `/festivals/${fest.festivalId}/slots`, { slots: [{ stage: 'Main', act: 'X', startAt: at('16:00'), endAt: at('15:00') }] })).statusCode).toBe(400);
    expect((await t.call('rohan', 'GET', `/festivals/${fest.festivalId}`)).statusCode).toBe(404);
  });
});

describe('agency report', () => {
  it('adds up gigs, commission and payouts per act', async () => {
    const t = await setup();
    const a = await t.act('Aarav Band');
    const b = await t.act('Beats');
    const mk = async (actId: string, date: string, fee: number) => {
      const r = await t.call('sana', 'POST', '/gigs', { workspaceId: WA, title: `Gig ${date}`, eventDate: date, status: 'CONFIRMED', grossFeePaise: fee * 100 });
      expect(r.statusCode).toBe(201);
      await t.pg.query(`UPDATE gigs SET act_id = '${actId}' WHERE gig_id = '${r.json().gig.id}'`);
      return r.json().gig.id as string;
    };
    const g1 = await mk(a, '2027-02-10', 100_000);
    await mk(a, '2027-02-20', 50_000);
    await mk(b, '2027-02-12', 80_000);
    await t.pg.query(`INSERT INTO commission_lines (workspace_id, gig_id, rule_index, payee_name, role, base, base_paise, rate_bps, amount_paise, tier, event_date, gig_title) VALUES ('${WA}', '${g1}', 0, 'Sana', 'MANAGER', 'GROSS_FEE', 10000000, 1000, 1000000, 'FULL', '2027-02-10', 'Gig')`);
    await t.pg.query(`INSERT INTO band_payout_lines (workspace_id, gig_id, user_id, role_label, amount_paise, paid_paise, status) VALUES ('${WA}', '${g1}', '${U.rohan}', 'Drums', 3000000, 1000000, 'PARTIALLY_PAID')`);

    const rep = (await t.call('sana', 'GET', `/workspaces/${WA}/agency-report?from=2027-02-01&to=2027-02-28`)).json();
    const ra = rep.acts.find((x: { actId: string }) => x.actId === a);
    expect(ra).toMatchObject({ gigs: 2, grossPaise: 15_000_000, commissionPaise: 1_000_000, payoutOwedPaise: 3_000_000, payoutPaidPaise: 1_000_000 });
    expect(rep.acts.find((x: { actId: string }) => x.actId === b)).toMatchObject({ gigs: 1, grossPaise: 8_000_000, commissionPaise: 0 });
    expect(rep.totals).toMatchObject({ gigs: 3, grossPaise: 23_000_000, commissionPaise: 1_000_000, payoutOutstandingPaise: 2_000_000 });

    const csv = await t.call('sana', 'GET', `/workspaces/${WA}/agency-report.csv?from=2027-02-01&to=2027-02-28`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('"Aarav Band",2,150000.00,10000.00,30000.00,10000.00,20000.00');
    expect((await t.call('rohan', 'GET', `/workspaces/${WA}/agency-report?from=2027-02-01&to=2027-02-28`)).statusCode).toBe(403);
  });
});
