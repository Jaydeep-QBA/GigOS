import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { Metrics, noteRlsViolation } from '../src/ops/metrics.js';
import { buildServer } from '../src/server.js';

const TOKEN = 'ops-secret-for-tests-0123456789abcdef';
async function setup(withDb = true) {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  const db = adaptPglite(pg);
  const metrics = new Metrics();
  const app = buildServer({ store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {}, ops: { metrics, ...(withDb ? { db } : {}), opsToken: TOKEN } });
  const ops = (method: 'GET' | 'POST', url: string, payload?: unknown, token = TOKEN) => app.inject({ method, url, payload: payload as never, headers: { 'x-ops-token': token } });
  return { pg, app, metrics, ops };
}

describe('reliability and observability (US-00.12)', () => {
  it('says whether it can reach the database', async () => {
    const t = await setup();
    expect((await t.app.inject({ method: 'GET', url: '/ready' })).json()).toEqual({ ready: true });
    const broken = buildServer({ store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
      ops: { metrics: new Metrics(), db: { query: async () => { throw new Error('down'); }, transaction: async () => { throw new Error('down'); }, asUser: async () => { throw new Error('down'); } } } });
    expect((await broken.inject({ method: 'GET', url: '/ready' })).statusCode).toBe(503);
  });

  it('keeps status and metrics for the operator only', async () => {
    const t = await setup();
    expect((await t.ops('GET', '/ops/status', undefined, 'wrong')).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(401);
    const s = (await t.ops('GET', '/ops/status')).json();
    expect(s).toMatchObject({ ok: true, alerts: [], deadLetterDepth: 0 });
  });

  it('counts requests by route and exposes them in Prometheus format', async () => {
    const t = await setup();
    await t.app.inject({ method: 'GET', url: '/health' });
    await t.app.inject({ method: 'GET', url: '/health' });
    const body = (await t.ops('GET', '/metrics')).body;
    expect(body).toContain('stageledger_requests_total{method="GET",route="/health"} 2');
    expect(body).toContain('stageledger_dead_letter_depth 0');
  });

  it('pages on a job that gave up, and clears when it is old', async () => {
    const t = await setup();
    await t.pg.exec(`
      INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('00000000-0000-4000-8000-0000000000a2', '+919820000002', 'Meera', '1990-01-01');
      INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('00000000-0000-4000-8000-0000000000b2', 'BAND', 'B', '00000000-0000-4000-8000-0000000000a2');
      INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, created_by) VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000b2', 'G', 'OTHER', '2027-02-20', 'CONFIRMED', '00000000-0000-4000-8000-0000000000a2');
      INSERT INTO notifications (workspace_id, gig_id, user_id, version, channel, status) VALUES ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a2', 1, 'PUSH', 'FAILED');
    `);
    const s = (await t.ops('GET', '/ops/status')).json();
    expect(s.deadLetterDepth).toBe(1);
    expect(s.ok).toBe(false);
    expect(s.alerts[0]).toMatchObject({ code: 'DLQ_DEPTH', severity: 'PAGE' });
    await t.pg.exec(`UPDATE notifications SET created_at = now() - interval '9 days'`);
    expect((await t.ops('GET', '/ops/status')).json().deadLetterDepth).toBe(0);
  });

  it('pages once on a row-level-security violation, then clears', async () => {
    const t = await setup();
    t.metrics.takeRlsViolations();
    noteRlsViolation();
    expect((await t.ops('GET', '/ops/status')).json().alerts.map((a: { code: string }) => a.code)).toEqual(['RLS_VIOLATION']);
    expect((await t.ops('GET', '/ops/status')).json().alerts).toEqual([]);
  });

  it('takes email and template signals from the providers and alerts on them', async () => {
    const t = await setup();
    expect((await t.ops('POST', '/ops/provider-signals', { emailSent: 1000, emailBounced: 30, emailComplaints: 0, templateQuality: 'RED' })).statusCode).toBe(200);
    const codes = (await t.ops('GET', '/ops/status')).json().alerts.map((a: { code: string }) => a.code);
    expect(codes).toEqual(['TEMPLATE_QUALITY', 'EMAIL_BOUNCE']);
  });
});
