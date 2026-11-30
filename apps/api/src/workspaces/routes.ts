import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { normalizePhone } from '../auth/phone.js';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import type { LineupRepo } from '../gigs/lineup.js';
import { WsError, type WorkspaceRepo } from './repo.js';

export interface WorkspaceDeps {
  workspaces: WorkspaceRepo;
  lineup: LineupRepo;
  tokens: TokenService;
  now?: () => number;
}

const uuid = z.string().uuid();
const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;

export function registerWorkspaceRoutes(app: FastifyInstance, d: WorkspaceDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k: string) => uuid.parse((req.params as Record<string, string>)[k]);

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

  app.post('/workspaces', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z.object({ name: z.string().trim().min(1).max(100), type: z.enum(['BAND', 'AGENCY']).default('BAND') }).parse(req.body);
      return reply.code(201).send(await d.workspaces.create(u, b));
    }),
  );

  app.get('/workspaces/:id/members', (req, reply) => guarded(req, reply, (u) => d.workspaces.members(u, param(req, 'id'))));

  app.post('/workspaces/:id/invites', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({
          phone: z.string().min(5).max(30),
          role: z.enum(['ROLE_ADMIN', 'ROLE_CREW', 'ROLE_CA_READONLY']),
          instrument: z.string().trim().max(60).optional(),
          defaultFeePaise: z.number().int().nonnegative().optional(),
        })
        .parse(req.body);
      const phone = normalizePhone(b.phone);
      if (!phone) return reply.code(400).send({ error: 'INVALID_PHONE', message: 'Enter a valid mobile number' });
      return reply.code(201).send(await d.workspaces.invite(u, param(req, 'id'), { ...b, phone }));
    }),
  );

  app.delete('/workspaces/:id/invites/:inviteId', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.workspaces.revokeInvite(u, param(req, 'id'), param(req, 'inviteId'));
      return reply.code(204).send();
    }),
  );

  app.patch('/workspaces/:id/members/:userId', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({ role: z.enum(['ROLE_ADMIN', 'ROLE_CREW']), instrument: z.string().trim().max(60), defaultFeePaise: z.number().int().nonnegative() })
        .partial()
        .parse(req.body);
      await d.workspaces.changeMember(u, param(req, 'id'), param(req, 'userId'), b);
      return reply.code(204).send();
    }),
  );

  app.delete('/workspaces/:id/members/:userId', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.workspaces.removeMember(u, param(req, 'id'), param(req, 'userId'));
      return reply.code(204).send();
    }),
  );

  // The invitee's side: invitations addressed to my verified number.
  app.get('/me/invitations', (req, reply) => guarded(req, reply, async (u) => ({ invitations: await d.workspaces.myInvitations(u) })));
  app.post('/me/invitations/:id/accept', (req, reply) => guarded(req, reply, (u) => d.workspaces.accept(u, param(req, 'id'))));
  app.post('/me/invitations/:id/decline', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.workspaces.decline(u, param(req, 'id'));
      return reply.code(204).send();
    }),
  );

  // Lineup and offers.
  app.get('/gigs/:id/lineup', (req, reply) => guarded(req, reply, async (u) => ({ lineup: await d.lineup.list(u, param(req, 'id')) })));
  app.post('/gigs/:id/lineup', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z.object({ memberId: uuid, roleLabel: z.string().trim().min(1).max(60), payoutPaise: z.number().int().nonnegative().optional() }).parse(req.body);
      return reply.code(201).send(await d.lineup.add(u, param(req, 'id'), b));
    }),
  );
  app.delete('/gigs/:id/lineup/:splitId', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.lineup.remove(u, param(req, 'id'), param(req, 'splitId'));
      return reply.code(204).send();
    }),
  );
  app.post('/gigs/:id/respond', (req, reply) =>
    guarded(req, reply, async (u) => d.lineup.respond(u, param(req, 'id'), z.object({ answer: z.enum(['ACCEPTED', 'DECLINED']) }).parse(req.body).answer)),
  );
}
