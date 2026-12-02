import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { BandService } from './band.js';
import type { CommissionService } from './commission.js';

export interface EconDeps {
  commission: CommissionService;
  band: BandService;
  tokens: TokenService;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();
const day = z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
const range = z.object({ from: day, to: day, payee: z.string().trim().min(1).max(120).optional() }).refine((r) => r.from <= r.to, 'The start must not be after the end');
const rule = z.object({
  gigId: uuid.nullable().optional(),
  payee: z.string().trim().min(1).max(120),
  role: z.enum(['BOOKING_AGENT', 'MANAGER', 'COMBINED']),
  bps: z.number().int().min(1).max(3500),
  base: z.enum(['GROSS_FEE', 'NET_AFTER_AGREED_EXPENSES']).default('GROSS_FEE'),
  categories: z.array(z.string().trim().min(1).max(40)).max(30).nullable().default(null),
  termEndsOn: day.nullable().default(null),
  sunset: z.array(z.object({ fromMonth: z.number().int().min(0).max(240), percentOfRate: z.number().int().min(0).max(100) })).max(12).default([]),
}).strict();

/** Commission rules and statements (US-06.04, 06.05) and band splits and payouts (US-06.06, 06.07). */
export function registerEconRoutes(app: FastifyInstance, d: EconDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);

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

  // ---- commission ----------------------------------------------------------------------------------------------
  app.get('/workspaces/:id/commission-rules', (req, reply) =>
    run(req, reply, async (u) => {
      const q = z.object({ gigId: uuid.optional() }).parse(req.query);
      return { rules: await d.commission.rules(u, param(req), q.gigId) };
    }),
  );
  app.post('/workspaces/:id/commission-rules', (req, reply) => run(req, reply, async (u) => reply.code(201).send({ rule: await d.commission.addRule(u, param(req), rule.parse(req.body)) })));
  app.delete('/workspaces/:id/commission-rules/:ruleId', (req, reply) =>
    run(req, reply, async (u) => {
      await d.commission.removeRule(u, param(req), param(req, 'ruleId'));
      return { ok: true };
    }),
  );
  app.get('/gigs/:id/commission', (req, reply) => run(req, reply, (u) => d.commission.forGig(u, param(req))));
  app.post('/gigs/:id/commission/recalculate', (req, reply) => run(req, reply, (u) => d.commission.recalculate(u, param(req))));
  app.get('/workspaces/:id/commission-statement', (req, reply) =>
    run(req, reply, (u) => {
      const q = range.parse(req.query);
      return d.commission.statement(u, param(req), q.from, q.to, q.payee);
    }),
  );
  app.get('/workspaces/:id/commission-statement.csv', (req, reply) =>
    run(req, reply, async (u) => {
      const q = range.parse(req.query);
      const csv = await d.commission.statementCsv(u, param(req), q.from, q.to, q.payee);
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="Commission_${q.from}_${q.to}.csv"`).send(csv);
    }),
  );
  app.get('/workspaces/:id/commission-statement.pdf', (req, reply) =>
    run(req, reply, async (u) => {
      const q = range.parse(req.query);
      const pdf = await d.commission.statementPdf(u, param(req), q.from, q.to, q.payee);
      return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="Commission_${q.from}_${q.to}.pdf"`).send(Buffer.from(pdf));
    }),
  );

  // ---- band splits ---------------------------------------------------------------------------------------------
  const bandRule = z.object({ gigId: uuid.nullable().optional(), mode: z.enum(['EQUAL', 'FIXED_FEE', 'PERCENT_AFTER_FUND']), fundBps: z.number().int().min(0).max(10_000).default(0) }).strict();
  app.get('/workspaces/:id/band-rule', (req, reply) =>
    run(req, reply, async (u) => {
      const q = z.object({ gigId: uuid.optional() }).parse(req.query);
      return { rule: await d.band.rule(u, param(req), q.gigId) };
    }),
  );
  app.put('/workspaces/:id/band-rule', (req, reply) => run(req, reply, async (u) => ({ rule: await d.band.saveRule(u, param(req), bandRule.parse(req.body)) })));
  app.get('/workspaces/:id/band-members', (req, reply) => run(req, reply, async (u) => ({ members: await d.band.members(u, param(req)) })));
  app.put('/workspaces/:id/band-members/:userId', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ shareBps: z.number().int().min(0).max(10_000).optional(), upiVpa: z.string().trim().max(120).nullable().optional() }).strict().parse(req.body);
      return { members: await d.band.saveMember(u, param(req), param(req, 'userId'), b) };
    }),
  );
  app.get('/workspaces/:id/band-fund', (req, reply) => run(req, reply, (u) => d.band.fund(u, param(req))));
  app.get('/gigs/:id/band-payouts', (req, reply) => run(req, reply, (u) => d.band.forGig(u, param(req))));
  app.post('/band-payout-lines/:id/pay', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ amountPaise: z.number().int().positive().optional(), utr: z.string().trim().min(6).max(40), paidOn: day }).strict().parse(req.body);
      return { line: await d.band.pay(u, param(req), b) };
    }),
  );
  app.get('/me/band-payouts', (req, reply) => run(req, reply, async (u) => ({ payouts: await d.band.mine(u) })));
}
