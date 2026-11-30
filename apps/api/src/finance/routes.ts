import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import { FinanceRepo, MAX_RECEIPT_BYTES } from './repo.js';

export interface FinanceDeps {
  finance: FinanceRepo;
  tokens: TokenService;
  now?: () => number;
}

const uuid = z.string().uuid();
const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const CATEGORY = z.enum(['FLIGHT', 'TRAIN', 'HOTEL', 'CAB_TOLL', 'EXCESS_BAGGAGE', 'MEALS', 'BACKLINE', 'OTHER']);

export function registerFinanceRoutes(app: FastifyInstance, d: FinanceDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);

  // Receipt photos arrive as the raw file bytes (not JSON), so the phone can upload straight from the camera roll.
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_RECEIPT_BYTES }, (_req, body, done) => done(null, body));

  async function guarded(req: FastifyRequest, reply: FastifyReply, fn: (userId: string) => Promise<unknown>) {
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

  app.post('/gigs/:id/expenses', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({
          category: CATEGORY,
          merchant: z.string().trim().max(200).optional(),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          amountPaise: z.number().int().positive(),
          gstPaise: z.number().int().nonnegative().optional(),
          classification: z.enum(['LANDED_COST', 'INCIDENTAL_TAXABLE', 'PURE_AGENT_RULE33']),
          clientGstinOnBill: z.string().max(15).optional(),
          clientOpId: uuid.optional(),
        })
        .parse(req.body);
      const r = await d.finance.createExpense(u, { gigId: param(req), ...b });
      return reply.code(r.created ? 201 : 200).send(r);
    }),
  );
  app.get('/gigs/:id/expenses', (req, reply) => guarded(req, reply, (u) => d.finance.listExpenses(u, param(req))));
  app.post('/expenses/:id/review', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.finance.review(u, param(req), z.object({ decision: z.enum(['APPROVED', 'REJECTED']) }).parse(req.body).decision);
      return reply.code(204).send();
    }),
  );
  app.delete('/expenses/:id', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.finance.deleteExpense(u, param(req));
      return reply.code(204).send();
    }),
  );
  app.put('/expenses/:id/receipt', { bodyLimit: MAX_RECEIPT_BYTES }, (req, reply) =>
    guarded(req, reply, async (u) => {
      if (!Buffer.isBuffer(req.body)) throw new WsError('INVALID', 'Send the photo as the request body');
      return reply.code(201).send(await d.finance.attachReceipt(u, param(req), req.body));
    }),
  );
  app.get('/expenses/:id/receipt', (req, reply) =>
    guarded(req, reply, async (u) => {
      const r = await d.finance.receipt(u, param(req));
      return reply.header('content-type', r.contentType).header('cache-control', 'private, max-age=300').send(Buffer.from(r.bytes));
    }),
  );

  app.get('/me/gear', (req, reply) => guarded(req, reply, async (u) => ({ gear: await d.finance.gear(u) })));
  app.post('/me/gear', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z.object({ name: z.string().trim().min(1).max(100), weightGrams: z.number().int().min(1).max(100_000), cabin: z.boolean().optional(), lithium: z.boolean().optional() }).parse(req.body);
      return reply.code(201).send(await d.finance.addGear(u, b));
    }),
  );
  app.delete('/me/gear/:id', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.finance.removeGear(u, param(req));
      return reply.code(204).send();
    }),
  );
  app.get('/gigs/:id/baggage', (req, reply) => guarded(req, reply, (u) => d.finance.baggage(u, param(req), new Date(clock()))));

  app.patch('/gigs/:id/financials', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({ grossFeePaise: z.number().int().nonnegative(), dealStructure: z.enum(['LANDED', 'PLUS_TRAVEL']), commissionBps: z.number().int().min(0).max(5000), commissionBase: z.enum(['GROSS_FEE', 'NET_AFTER_AGREED_EXPENSES']) })
        .partial()
        .parse(req.body);
      await d.finance.updateFinancials(u, param(req), b);
      return reply.code(204).send();
    }),
  );
  app.get('/gigs/:id/pnl', (req, reply) => guarded(req, reply, (u) => d.finance.pnl(u, param(req))));
  app.get('/finance/unbilled', (req, reply) => guarded(req, reply, (u) => d.finance.unbilled(u)));
}
