import type { FastifyRequest } from 'fastify';
import type { TokenService } from './tokens.js';

/** Returns the signed-in user id from `Authorization: Bearer <access token>`, or null. */
export async function userFromRequest(req: FastifyRequest, tokens: TokenService, now: number): Promise<string | null> {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return null;
  try {
    return (await tokens.verify(h.slice(7), 'access', now)).sub;
  } catch {
    return null;
  }
}
