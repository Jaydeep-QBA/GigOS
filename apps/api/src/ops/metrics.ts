import { timingSafeEqual } from 'node:crypto';
import { errorBudget, evaluateAlerts, percentile, type Alert, type AlertInput, type Budget } from '@stageledger/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../auth/users.js';

/** Counts that other modules bump without having to know about the metrics object. */
export const counters = { rlsViolations: 0 };
export const noteRlsViolation = (): void => { counters.rlsViolations++; };

const WINDOW = 500;

/** What the API measures about itself: requests by route, server errors, and how long the webhook takes (US-00.12). */
export class Metrics {
  requests = 0;
  serverErrors = 0;
  private readonly byRoute = new Map<string, { count: number; errors: number; totalMs: number }>();
  private readonly webhookMs: number[] = [];
  private rlsSeen = counters.rlsViolations; // only violations from now on
  email = { sent: 0, bounced: 0, complaints: 0 };
  templateQuality: AlertInput['templateQuality'] = 'UNKNOWN';

  observe(method: string, route: string, status: number, ms: number): void {
    this.requests++;
    if (status >= 500) this.serverErrors++;
    const k = `${method} ${route}`;
    const r = this.byRoute.get(k) ?? { count: 0, errors: 0, totalMs: 0 };
    r.count++;
    r.totalMs += ms;
    if (status >= 500) r.errors++;
    this.byRoute.set(k, r);
    if (route.startsWith('/webhooks/') || route.includes('/flow')) {
      this.webhookMs.push(ms);
      if (this.webhookMs.length > WINDOW) this.webhookMs.shift();
    }
  }

  /** RLS violations since the last time this was asked, so an alert clears once it has been looked at. */
  takeRlsViolations(): number {
    const n = counters.rlsViolations - this.rlsSeen;
    this.rlsSeen = counters.rlsViolations;
    return n;
  }

  flowP95(): number | null { return percentile(this.webhookMs, 95); }

  prometheus(extra: { deadLetterDepth: number }): string {
    const lines = ['# TYPE stageledger_requests_total counter'];
    for (const [k, v] of this.byRoute) {
      const [method, ...rest] = k.split(' ');
      lines.push(`stageledger_requests_total{method="${method}",route="${rest.join(' ').replace(/"/g, '')}"} ${v.count}`);
    }
    lines.push('# TYPE stageledger_server_errors_total counter', `stageledger_server_errors_total ${this.serverErrors}`,
      '# TYPE stageledger_rls_violations_total counter', `stageledger_rls_violations_total ${counters.rlsViolations}`,
      '# TYPE stageledger_dead_letter_depth gauge', `stageledger_dead_letter_depth ${extra.deadLetterDepth}`,
      '# TYPE stageledger_webhook_p95_ms gauge', `stageledger_webhook_p95_ms ${this.flowP95() ?? 0}`);
    return lines.join('\n') + '\n';
  }
}

export interface OpsDeps { metrics: Metrics; db?: Db; opsToken?: string }
export interface OpsStatus { ok: boolean; alerts: Alert[]; budget: Budget; deadLetterDepth: number; queues: { notificationsPending: number; notificationsFailed: number; invitesFailed: number }; flowP95Ms: number | null }

/** Jobs that gave up, over the last seven days so that an old failure does not page forever. */
async function queueDepths(db: Db | undefined): Promise<OpsStatus['queues']> {
  if (!db) return { notificationsPending: 0, notificationsFailed: 0, invitesFailed: 0 };
  const r = await db.query<{ p: string; f: string; i: string }>(
    `SELECT (SELECT count(*) FROM notifications WHERE status = 'PENDING')::text AS p,
            (SELECT count(*) FROM notifications WHERE status = 'FAILED' AND created_at > now() - interval '7 days')::text AS f,
            (SELECT count(*) FROM invitations WHERE delivery_status = 'FAILED' AND created_at > now() - interval '7 days')::text AS i`);
  const x = r.rows[0];
  return { notificationsPending: Number(x?.p ?? 0), notificationsFailed: Number(x?.f ?? 0), invitesFailed: Number(x?.i ?? 0) };
}

export async function opsStatus(d: OpsDeps): Promise<OpsStatus> {
  const queues = await queueDepths(d.db);
  const m = d.metrics;
  const dead = queues.notificationsFailed + queues.invitesFailed;
  const input: AlertInput = {
    deadLetterDepth: dead, rlsViolations: m.takeRlsViolations(), flowP95Ms: m.flowP95(), templateQuality: m.templateQuality,
    emailSent: m.email.sent, emailBounced: m.email.bounced, emailComplaints: m.email.complaints, requests: m.requests, serverErrors: m.serverErrors,
  };
  const alerts = evaluateAlerts(input);
  return { ok: !alerts.some((a) => a.severity === 'PAGE'), alerts, budget: errorBudget(m.requests, m.serverErrors), deadLetterDepth: dead, queues, flowP95Ms: input.flowP95Ms };
}

export function registerOpsRoutes(app: FastifyInstance, d: OpsDeps): void {
  app.addHook('onResponse', (req, reply, done) => {
    d.metrics.observe(req.method, req.routeOptions?.url ?? 'unmatched', reply.statusCode, reply.elapsedTime);
    done();
  });

  // Liveness says the process is up. Readiness says it can reach the database, so a load balancer stops sending it traffic when it cannot.
  app.get('/ready', async (_req, reply) => {
    try {
      if (d.db) await d.db.query('SELECT 1');
      return { ready: true };
    } catch {
      return reply.code(503).send({ ready: false });
    }
  });

  if (!d.opsToken) return;
  const secret = Buffer.from(d.opsToken);
  const guard = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const h = req.headers['x-ops-token'];
    const given = Buffer.from(typeof h === 'string' ? h : '');
    if (given.length === secret.length && timingSafeEqual(given, secret)) return true;
    void reply.code(401).send({ error: 'UNAUTHENTICATED' });
    return false;
  };
  app.get('/ops/status', async (req, reply) => (guard(req, reply) ? opsStatus(d) : reply));
  app.get('/metrics', async (req, reply) => {
    if (!guard(req, reply)) return reply;
    const q = await queueDepths(d.db);
    return reply.header('content-type', 'text/plain; version=0.0.4').send(d.metrics.prometheus({ deadLetterDepth: q.notificationsFailed + q.invitesFailed }));
  });
  // Feeds from the mail and WhatsApp providers (their webhooks, or an operator), so the rate alerts have something to judge.
  app.post('/ops/provider-signals', async (req, reply) => {
    if (!guard(req, reply)) return reply;
    const b = (req.body ?? {}) as { emailSent?: number; emailBounced?: number; emailComplaints?: number; templateQuality?: AlertInput['templateQuality'] };
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
    if (n(b.emailSent) !== null) d.metrics.email.sent += n(b.emailSent)!;
    if (n(b.emailBounced) !== null) d.metrics.email.bounced += n(b.emailBounced)!;
    if (n(b.emailComplaints) !== null) d.metrics.email.complaints += n(b.emailComplaints)!;
    if (b.templateQuality && ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'].includes(b.templateQuality)) d.metrics.templateQuality = b.templateQuality;
    return { ok: true };
  });
}
