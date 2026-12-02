import { todayIST } from '@stageledger/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { InsightsService } from './service.js';

export interface InsightDeps {
  insights: InsightsService;
  tokens: TokenService;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();
const day = z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
const range = z.object({ from: day, to: day }).refine((r) => r.from <= r.to, 'The start must not be after the end');

export function registerInsightRoutes(app: FastifyInstance, d: InsightDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);
  const today = () => todayIST(new Date(clock()));

  async function run(req: FastifyRequest, reply: FastifyReply, fn: (userId: string) => Promise<unknown>) {
    const userId = await userFromRequest(req, d.tokens, clock());
    if (!userId) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    try {
      return await fn(userId);
    } catch (e) {
      if (e instanceof WsError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'Invalid request' });
      throw e;
    }
  }

  app.get('/workspaces/:id/snapshot', (req, reply) => run(req, reply, (u) => d.insights.snapshot(u, param(req), today())));
  app.get('/workspaces/:id/cashflow', (req, reply) =>
    run(req, reply, (u) => {
      const q = z.object({ threshold: z.coerce.number().int().min(0).optional() }).parse(req.query);
      return d.insights.cashflow(u, param(req), today(), q.threshold);
    }),
  );
  app.get('/workspaces/:id/client-speed', (req, reply) => run(req, reply, (u) => d.insights.clientSpeed(u, param(req))));
  app.get('/workspaces/:id/insight-settings', (req, reply) => run(req, reply, async (u) => ({ settings: await d.insights.settings(u, param(req)) })));
  app.put('/workspaces/:id/insight-settings', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({
        troughThresholdPaise: z.number().int().min(0).max(10_000_000_000).optional(),
        slowPayerDays: z.number().int().min(1).max(365).optional(),
        tallyCompany: z.string().trim().min(1).max(200).nullable().optional(),
        tallyLedgers: z.object({
          sales: z.string().trim().min(1).max(100), salesReturns: z.string().trim().min(1).max(100), pureAgent: z.string().trim().min(1).max(100), outputCgst: z.string().trim().min(1).max(100),
          outputSgst: z.string().trim().min(1).max(100), outputIgst: z.string().trim().min(1).max(100), bank: z.string().trim().min(1).max(100), tdsReceivable: z.string().trim().min(1).max(100),
          roundOff: z.string().trim().min(1).max(100), cash: z.string().trim().min(1).max(100), expenseDefault: z.string().trim().min(1).max(100), expense: z.record(z.string(), z.string().trim().min(1).max(100)),
        }).partial().optional(),
      }).strict().parse(req.body);
      return { settings: await d.insights.saveSettings(u, param(req), b as never) };
    }),
  );
  app.get('/gigs/:id/advance-prompt', (req, reply) => run(req, reply, (u) => d.insights.advancePrompt(u, param(req))));
  app.get('/gigs/:id/load-warning', (req, reply) => run(req, reply, async (u) => ({ warning: await d.insights.loadWarning(u, param(req)) })));
  app.get('/me/schedule-load', (req, reply) =>
    run(req, reply, async (u) => {
      const q = range.parse(req.query);
      return { spans: await d.insights.scheduleLoad(u, q.from, q.to) };
    }),
  );
  app.get('/workspaces/:id/tally.xml', (req, reply) =>
    run(req, reply, async (u) => {
      const q = range.parse(req.query);
      const t = await d.insights.tally(u, param(req), q.from, q.to);
      return reply.header('content-type', 'application/xml; charset=utf-8').header('content-disposition', `attachment; filename="Tally_${q.from}_${q.to}.xml"`).header('x-voucher-count', String(t.vouchers)).send(t.xml);
    }),
  );
  app.get('/workspaces/:id/tally/trial-balance', (req, reply) =>
    run(req, reply, (u) => {
      const q = range.parse(req.query);
      return d.insights.tallyTrialBalance(u, param(req), q.from, q.to);
    }),
  );
}
