import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import type { Db } from '../auth/users.js';

export interface DeviceDeps {
  db: Db;
  tokens: TokenService;
  now?: () => number;
}

const expoToken = z.string().regex(/^(Exponent|Expo)PushToken\[[^\]\s]+\]$/);

/** Register / remove this phone's push token (called by the app after sign-in and on sign-out). */
export function registerDeviceRoutes(app: FastifyInstance, d: DeviceDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());

  app.post('/me/devices', async (req, reply) => {
    const userId = await userFromRequest(req, d.tokens, clock());
    if (!userId) return reply.code(401).send({ error: 'UNAUTHENTICATED' });
    const b = z.object({ token: expoToken, platform: z.enum(['android', 'ios']) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'INVALID_REQUEST' });
    await d.db.asUser(userId, (tx) => tx.query(`SELECT app.register_push_token($1, $2)`, [b.data.token, b.data.platform]));
    return reply.code(204).send();
  });

  app.delete('/me/devices/:token', async (req, reply) => {
    const userId = await userFromRequest(req, d.tokens, clock());
    if (!userId) return reply.code(401).send({ error: 'UNAUTHENTICATED' });
    const token = (req.params as { token: string }).token;
    await d.db.asUser(userId, (tx) => tx.query(`DELETE FROM push_tokens WHERE token = $1`, [token]));
    return reply.code(204).send();
  });
}
