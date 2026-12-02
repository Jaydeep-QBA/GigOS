import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import { MAX_INCIDENT_BYTES, type DriftService, type SafetyService } from './service.js';

export interface ShowDayDeps {
  drift: DriftService;
  safety: SafetyService;
  tokens: TokenService;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();
const b64 = z.string().regex(/^[A-Za-z0-9+/_-]+={0,2}$/);

/** Show-day drift (US-04.09) and the Safe-Gig toolkit (US-04.10). */
export function registerShowDayRoutes(app: FastifyInstance, d: ShowDayDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);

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

  // ---- drift ----------------------------------------------------------------------------------------------------
  app.get('/gigs/:id/drift', (req, reply) => run(req, reply, (u) => d.drift.get(u, param(req))));
  app.post('/gigs/:id/delays', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ kind: z.enum(['SOUNDCHECK_LATE', 'EARLIER_ACT_LATE', 'OTHER']), minutes: z.number().int().min(0).max(600).optional(), actualAt: z.string().datetime({ offset: true }).optional(), note: z.string().trim().max(300).optional() }).strict().parse(req.body);
      return reply.code(201).send(await d.drift.record(u, param(req), b));
    }),
  );
  app.post('/gigs/:id/drift/apply', (req, reply) =>
    run(req, reply, (u) => d.drift.apply(u, param(req), z.object({ option: z.enum(['KEEP_LENGTH', 'SHORTEN']) }).strict().parse(req.body).option)),
  );

  // ---- safe gig -------------------------------------------------------------------------------------------------
  app.get('/safety/emergency', (req, reply) => run(req, reply, async () => d.safety.emergency()));
  app.get('/me/safety-contact', (req, reply) => run(req, reply, async (u) => ({ contact: await d.safety.contact(u) })));
  app.put('/me/safety-contact', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ name: z.string().trim().min(1).max(80), phone: z.string().trim().min(5).max(20) }).strict().parse(req.body);
      return { contact: await d.safety.setContact(u, b.name, b.phone) };
    }),
  );
  app.delete('/me/safety-contact', (req, reply) => run(req, reply, async (u) => { await d.safety.clearContact(u); return { ok: true }; }));

  // The phone seals each entry; the body carries only the sealed bytes (base64) and their fingerprints.
  app.post('/me/incidents', { bodyLimit: Math.ceil(MAX_INCIDENT_BYTES * 1.4) + 4096 }, (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ kind: z.enum(['TEXT', 'PHOTO', 'AUDIO']), gigId: uuid.nullable().optional(), nonceB64: b64.max(64), cipherB64: b64, plainSha256: z.string().regex(/^[0-9a-f]{64}$/), capturedAt: z.string().datetime({ offset: true }).nullable().optional() }).strict().parse(req.body);
      return reply.code(201).send({ incident: await d.safety.addIncident(u, { kind: b.kind, gigId: b.gigId ?? null, nonceB64: b.nonceB64, cipher: Buffer.from(b.cipherB64, 'base64'), plainSha256: b.plainSha256, capturedAt: b.capturedAt ?? null }) });
    }),
  );
  app.get('/me/incidents', (req, reply) => run(req, reply, async (u) => ({ incidents: await d.safety.list(u) })));
  app.get('/me/incidents/:id', (req, reply) =>
    run(req, reply, async (u) => {
      const r = await d.safety.get(u, param(req));
      return { incident: r.incident, cipherB64: Buffer.from(r.cipher).toString('base64') };
    }),
  );
  app.delete('/me/incidents/:id', (req, reply) => run(req, reply, async (u) => { await d.safety.remove(u, param(req)); return { ok: true }; }));
}
