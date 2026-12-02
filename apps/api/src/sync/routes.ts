import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import type { SyncService } from './service.js';

export interface SyncDeps { sync: SyncService; tokens: TokenService; now?: () => number }

const uuid = z.string().uuid();
const iso = z.string().datetime({ offset: true });
const patch = z.object({
  title: z.string().trim().min(1).max(200), venueName: z.string().trim().max(200), cityIata: z.string().trim().length(3), stateCode: z.string().trim().length(2), eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  loadInAt: iso, soundcheckAt: iso, setStartAt: iso, setEndAt: iso, curfewAt: iso,
  pocName: z.string().trim().max(120), pocPhone: z.string().trim().max(20), dressCode: z.string().max(2000), hospitalityNotes: z.string().max(4000),
}).partial().strict();
const newGig = z.object({
  workspaceId: uuid, title: z.string().trim().min(1).max(200), category: z.string().max(40).optional(), status: z.enum(['INQUIRY', 'FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED']).default('INQUIRY'),
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), venueName: z.string().trim().max(200).optional(), cityIata: z.string().trim().length(3).transform((x) => x.toUpperCase()).optional(), stateCode: z.string().regex(/^\d{2}$/).optional(),
  loadInAt: iso.optional(), soundcheckAt: iso.optional(), setStartAt: iso.optional(), setEndAt: iso.optional(), curfewAt: iso.optional(), holdExpiresAt: iso.optional(),
  dealStructure: z.enum(['LANDED', 'PLUS_TRAVEL']).optional(), grossFeePaise: z.number().int().min(0).optional(), overrideReason: z.string().max(500).optional(),
}).strict();
const op = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('GIG_CREATE'), opId: uuid, gig: newGig }).strict(),
  z.object({ kind: z.literal('GIG_EDIT'), opId: uuid, gigId: uuid, baseVersion: z.number().int().min(0), patch, baseNotes: z.object({ hospitalityNotes: z.string().max(4000).nullable().optional(), dressCode: z.string().max(2000).nullable().optional() }).strict().optional(), resolution: z.enum(['MINE', 'THEIRS']).optional() }).strict(),
  z.object({ kind: z.literal('ACK'), opId: uuid, gigId: uuid }).strict(),
  z.object({ kind: z.literal('INVOICE_EDIT'), opId: uuid, invoiceId: uuid, patch: z.record(z.string(), z.unknown()) }).strict(),
]);

/** The phone's offline queue drains here (US-00.07, 00.08). */
export function registerSyncRoutes(app: FastifyInstance, d: SyncDeps): void {
  app.post('/sync/writes', async (req, reply) => {
    const u = await userFromRequest(req, d.tokens, d.now ? d.now() : Date.now());
    if (!u) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    const parsed = z.object({ ops: z.array(op).min(1).max(100) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST', message: parsed.error.issues[0]?.message ?? 'Invalid request' });
    return { results: await d.sync.apply(u, parsed.data.ops as never) };
  });
}
