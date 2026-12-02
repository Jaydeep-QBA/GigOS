import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { PlanService } from '../src/plans/service.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2027-02-10T08:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const SHA = 'a'.repeat(64);

async function setup(limits = {}) {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW');
  `);
  const db = adaptPglite(pg);
  const clock = { t: NOW };
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const plans = new PlanService(db, limits, () => new Date(clock.t));
  const app = buildServer({
    store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => clock.t }, plans: { plans, tokens, now: () => clock.t },
  });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const newGig = (day: number) => call('meera', 'POST', '/gigs', { workspaceId: WB, title: `Gig ${day}`, eventDate: `2027-03-${String(day).padStart(2, '0')}`, status: 'INQUIRY' });
  const art = async (n: number) => pg.exec(`INSERT INTO evidence_artifacts (workspace_id, source_channel, raw_object_key, sha256_hex) VALUES ('${WB}', 'WHATSAPP', 'k${n}', '${n === 0 ? SHA : String(n).padStart(64, 'b')}')`);
  return { pg, call, clock, plans, newGig, art };
}

describe('Free plan gig limit (US-00.13)', () => {
  it('allows five gigs in a month, refuses the sixth with a clear message, and resets next month', async () => {
    const t = await setup();
    for (let d = 1; d <= 5; d++) expect((await t.newGig(d)).statusCode).toBe(201);
    const sixth = await t.newGig(6);
    expect(sixth.statusCode).toBe(402);
    expect(sixth.json().error).toBe('PLAN_LIMIT');
    expect(sixth.json().message).toContain('Free plan allows 5 gigs a month');
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/plan`)).json().gigs).toMatchObject({ used: 5, limit: 5, allowed: false });
    t.clock.t = Date.parse('2027-03-01T08:00:00Z');
    expect((await t.newGig(7)).statusCode).toBe(201);
  });

  it('counts a cancelled gig, so cancelling is not a way round the limit', async () => {
    const t = await setup();
    const ids: string[] = [];
    for (let d = 1; d <= 5; d++) ids.push((await t.newGig(d)).json().gig.id);
    await t.pg.exec(`UPDATE gigs SET status = 'CANCELLED' WHERE workspace_id = '${WB}'`);
    expect((await t.newGig(6)).statusCode).toBe(402);
  });

  it('does not limit a paid plan, and the workspace cannot upgrade itself', async () => {
    const t = await setup();
    await expect(t.pg.query(`UPDATE workspaces SET plan = 'SOLO_PRO' WHERE workspace_id = '${WB}'`)).resolves.toBeDefined(); // billing (the owner role) can
    for (let d = 1; d <= 7; d++) expect((await t.newGig(d)).statusCode).toBe(201);
    // From inside a session, an admin changing the plan is refused.
    const db = adaptPglite(t.pg);
    await expect(db.asUser(U.meera, (tx) => tx.query(`UPDATE workspaces SET plan = 'ADMIN_SEAT' WHERE workspace_id = $1`, [WB]))).rejects.toThrow(/PLAN_BILLING_ONLY/);
  });

  it('shows the plan to the admin only', async () => {
    const t = await setup();
    const s = (await t.call('meera', 'GET', `/workspaces/${WB}/plan`)).json();
    expect(s).toMatchObject({ plan: 'FREE', planLabel: 'Free', period: '2027-02', freeSeats: ['Crew', 'Guest promoter', 'Accountant (read-only)'] });
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/plan`)).statusCode).toBe(403);
  });
});

describe('AI document cap', () => {
  it('reads documents up to the cap, then keeps them for a person, warning on the way', async () => {
    const t = await setup({ freeAiDocCap: 5 });
    for (let n = 1; n <= 6; n++) await t.art(n);
    const outcomes: string[] = [];
    for (let n = 1; n <= 6; n++) outcomes.push(await t.plans.routeDocument(WB, String(n).padStart(64, 'b')));
    expect(outcomes).toEqual(['EXTRACT', 'EXTRACT', 'EXTRACT', 'EXTRACT', 'EXTRACT', 'MANUAL_REVIEW']);
    expect((await t.pg.query(`SELECT approval_status FROM evidence_artifacts ORDER BY raw_object_key`)).rows.map((r) => (r as { approval_status: string }).approval_status))
      .toEqual(['PENDING_REVIEW', 'PENDING_REVIEW', 'PENDING_REVIEW', 'PENDING_REVIEW', 'PENDING_REVIEW', 'MANUAL_REVIEW']); // all six are stored; only the last waits
    const q = (await t.call('meera', 'GET', `/workspaces/${WB}/plan`)).json().ai;
    expect(q).toMatchObject({ state: 'OVER', used: 5, cap: 5 });
  });

  it('starts again in the next month, and two documents at once cannot both take the last place', async () => {
    const t = await setup({ freeAiDocCap: 1 });
    await t.art(1); await t.art(2);
    const both = await Promise.all([t.plans.routeDocument(WB, '1'.padStart(64, 'b')), t.plans.routeDocument(WB, '2'.padStart(64, 'b'))]);
    expect(both.sort()).toEqual(['EXTRACT', 'MANUAL_REVIEW']);
    expect(await t.plans.routeDocument(WB, '2'.padStart(64, 'b'), new Date('2027-03-02T08:00:00Z'))).toBe('EXTRACT');
  });
});
