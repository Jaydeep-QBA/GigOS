import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { IngestService } from './service.js';

export interface IngestDeps { ingest: IngestService; tokens: TokenService; now?: () => number }

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();

/** Things that arrived on WhatsApp, waiting for approval (EP-02). */
export function registerIngestRoutes(app: FastifyInstance, d: IngestDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const ws = (req: FastifyRequest) => uuid.parse((req.params as Record<string, string>)['id']);
  const pid = (req: FastifyRequest) => uuid.parse((req.params as Record<string, string>)['pid']);

  async function run(req: FastifyRequest, reply: FastifyReply, fn: (userId: string) => Promise<unknown>) {
    const userId = await userFromRequest(req, d.tokens, clock());
    if (!userId) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    try {
      return await fn(userId);
    } catch (e) {
      if (e instanceof WsError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST', message: e.issues[0]?.message ?? 'Invalid request' });
      throw e;
    }
  }

  app.get('/workspaces/:id/ingest', (req, reply) => run(req, reply, async (u) => ({ proposals: await d.ingest.list(u, ws(req)) })));
  app.post('/workspaces/:id/ingest/:pid/approve-enquiry', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z
        .object({
          title: z.string().trim().min(1).max(200).optional(), eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), venueName: z.string().trim().max(200).optional(),
          cityIata: z.string().regex(/^[A-Za-z]{3}$/).transform((s) => s.toUpperCase()).optional(), grossFeePaise: z.number().int().min(0).optional(), category: z.string().max(40).optional(),
        })
        .strict()
        .parse(req.body ?? {});
      return reply.code(201).send(await d.ingest.approveEnquiry(u, ws(req), pid(req), b));
    }),
  );
  app.post('/workspaces/:id/ingest/:pid/approve-travel', (req, reply) =>
    run(req, reply, async (u) => d.ingest.approveTravel(u, ws(req), pid(req), z.object({ gigId: uuid }).strict().parse(req.body).gigId)),
  );
  app.post('/workspaces/:id/ingest/:pid/dismiss', (req, reply) => run(req, reply, async (u) => { await d.ingest.dismiss(u, ws(req), pid(req)); return { ok: true }; }));
}
