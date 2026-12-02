import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { PlanService } from './service.js';

export interface PlanDeps { plans: PlanService; tokens: TokenService; now?: () => number }
const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;

export function registerPlanRoutes(app: FastifyInstance, d: PlanDeps): void {
  app.get('/workspaces/:id/plan', async (req, reply) => {
    const u = await userFromRequest(req, d.tokens, d.now ? d.now() : Date.now());
    if (!u) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    try {
      return await d.plans.summary(u, z.string().uuid().parse((req.params as { id: string }).id));
    } catch (e) {
      if (e instanceof WsError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'Invalid request' });
      throw e;
    }
  });
}
