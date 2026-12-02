import type { FastifyInstance } from 'fastify';
import type { SesWebhook } from './ses.js';

/**
 * Where AWS SNS posts SES bounce and complaint notices. SNS sends JSON with a `text/plain` content type, so that type is read as text and
 * checked here. Anything not signed by AWS is refused.
 */
export function registerSesRoutes(app: FastifyInstance, d: { ses: SesWebhook }): void {
  if (!app.hasContentTypeParser('text/plain')) app.addContentTypeParser('text/plain', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
  app.post('/webhooks/ses', async (req, reply) => {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
    const out = await d.ses.handle(raw);
    if (out === 'INVALID') return reply.code(400).send({ error: 'INVALID' });
    if (out === 'FORBIDDEN') return reply.code(403).send({ error: 'FORBIDDEN' });
    return reply.code(200).send({ ok: true, outcome: out });
  });
}
