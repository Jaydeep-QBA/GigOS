import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import { BREACH_CATEGORIES, KEPT_ON_ERASURE, type PrivacyService } from './service.js';

export interface PrivacyDeps {
  privacy: PrivacyService;
  tokens: TokenService;
  /** Shared secret for the operator routes (/ops/*). Without it they are not served. */
  opsToken?: string;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export function registerPrivacyRoutes(app: FastifyInstance, d: PrivacyDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  async function run(req: FastifyRequest, reply: FastifyReply, fn: (userId: string | null) => Promise<unknown>, needUser = true) {
    const userId = needUser ? await userFromRequest(req, d.tokens, clock()) : null;
    if (needUser && !userId) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    try {
      return await fn(userId);
    } catch (e) {
      if (e instanceof WsError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'Invalid request' });
      throw e;
    }
  }

  // Privacy Centre
  app.get('/me/privacy', (req, reply) => run(req, reply, async (u) => ({ requests: await d.privacy.list(u!), nominee: await d.privacy.nominee(u!), keptOnErasure: KEPT_ON_ERASURE })));
  app.get('/me/data-export', (req, reply) =>
    run(req, reply, async (u) => {
      const x = await d.privacy.export(u!);
      return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${x.name}"`).header('x-export-sha256', x.sha256).send(Buffer.from(x.bytes));
    }),
  );
  app.put('/me/nominee', (req, reply) =>
    run(req, reply, async (u) => {
      await d.privacy.setNominee(u!, z.object({ name: z.string().trim().min(1).max(100), phone: z.string().trim().min(8).max(20), relationship: z.string().trim().min(1).max(50) }).parse(req.body));
      return reply.code(204).send();
    }),
  );
  app.delete('/me/nominee', (req, reply) => run(req, reply, async (u) => { await d.privacy.removeNominee(u!); return reply.code(204).send(); }));
  app.post('/me/erasure', (req, reply) => run(req, reply, async (u) => reply.code(202).send(await d.privacy.requestErasure(u!))));
  app.delete('/me/erasure', (req, reply) => run(req, reply, async (u) => { await d.privacy.cancelErasure(u!); return reply.code(204).send(); }));
  app.post('/nominee-claims', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ ownerPhone: z.string().trim().min(8).max(20), reason: z.string().trim().min(1).max(500) }).parse(req.body);
      return reply.code(202).send({ ...(await d.privacy.nomineeClaim(u!, b.ownerPhone, b.reason)), message: 'Support will contact you to check documents. Nothing is shared or deleted until then.' });
    }),
  );

  // Non-users: a published way to ask for contact details to be removed (no sign-in)
  app.post('/public/privacy/removal-requests', (req, reply) =>
    run(req, reply, async () => reply.code(202).send({ ...(await d.privacy.requestRemoval(z.object({ phone: z.string().max(20).optional(), email: z.string().email().max(200).optional(), note: z.string().max(500).optional() }).parse(req.body))), message: 'We have your request and will remove these contact details from workspaces after checking it.' }), false),
  );

  // Operator routes: breach response, erasure run, third-party removals
  if (d.opsToken) {
    const secret = Buffer.from(d.opsToken);
    const ops = (req: FastifyRequest, reply: FastifyReply, fn: () => Promise<unknown>) => {
      const h = req.headers['x-ops-token'];
      const given = Buffer.from(typeof h === 'string' ? h : '');
      if (given.length !== secret.length || !timingSafeEqual(given, secret)) return reply.code(401).send({ error: 'UNAUTHENTICATED' });
      return run(req, reply, fn, false);
    };
    app.post('/ops/breaches', (req, reply) =>
      ops(req, reply, async () => {
        const b = z.object({ description: z.string().trim().min(1).max(1000), categories: z.array(z.enum(BREACH_CATEGORIES as [string, ...string[]])).min(1), detectedAt: z.string().datetime().optional() }).parse(req.body);
        return reply.code(201).send(await d.privacy.declareBreach({ description: b.description, categories: b.categories as never, ...(b.detectedAt ? { detectedAt: new Date(b.detectedAt) } : {}) }));
      }),
    );
    app.post('/ops/breaches/:id/notify-users', (req, reply) => ops(req, reply, async () => ({ notified: await d.privacy.notifyBreach(uuid.parse((req.params as { id: string }).id)) })));
    app.post('/ops/breaches/:id/board-reported', (req, reply) => ops(req, reply, async () => { await d.privacy.markBoardReported(uuid.parse((req.params as { id: string }).id)); return reply.code(204).send(); }));
    app.post('/ops/breach-drills', (req, reply) => ops(req, reply, async () => { const b = z.object({ summary: z.string().trim().min(1).max(2000), heldOn: day }).parse(req.body); return reply.code(201).send(await d.privacy.recordDrill(b.summary, b.heldOn)); }));
    app.post('/ops/erasures/run', (req, reply) => ops(req, reply, async () => ({ erased: await d.privacy.runDueErasures(), auditPurged: await d.privacy.purgeAudit() })));
    app.post('/ops/removal-requests/:id/apply', (req, reply) => ops(req, reply, async () => ({ recordsChanged: await d.privacy.applyRemoval(uuid.parse((req.params as { id: string }).id)) })));
  }
}
