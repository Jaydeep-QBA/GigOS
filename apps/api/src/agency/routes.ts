import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { AgencyService } from './service.js';

export interface AgencyDeps {
  agency: AgencyService;
  tokens: TokenService;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();
const day = z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
const instant = z.string().datetime({ offset: true });
const range = z.object({ from: day, to: day }).refine((r) => r.from <= r.to, 'The start must not be after the end').refine((r) => Date.parse(r.to) - Date.parse(r.from) <= 400 * 86_400_000, 'Ask for at most 400 days');
const city = z.string().trim().regex(/^[A-Za-z]{3}$/);
const stop = z.object({
  eventDate: day, cityIata: city, venueName: z.string().trim().min(1).max(120).nullable().optional(),
  loadInAt: instant.nullable().optional(), setStartAt: instant.nullable().optional(), setEndAt: instant.nullable().optional(),
  feePaise: z.number().int().min(0).max(100_000_000_00).optional(),
}).strict();
const stops = z.array(stop).min(1).max(60);
const slot = z.object({ stage: z.string().trim().min(1).max(60), act: z.string().trim().min(1).max(120), startAt: instant, endAt: instant }).strict();

/** Roster, tour routing, festival interlocking and reporting for agencies (US-11.07). */
export function registerAgencyRoutes(app: FastifyInstance, d: AgencyDeps): void {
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

  app.get('/workspaces/:id/acts', (req, reply) => run(req, reply, async (u) => ({ acts: await d.agency.acts(u, param(req)) })));
  app.post('/workspaces/:id/acts', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ name: z.string().trim().min(1).max(120), homeCityIata: city.nullable().optional() }).strict().parse(req.body);
      return reply.code(201).send({ act: await d.agency.addAct(u, param(req), { name: b.name, homeCityIata: b.homeCityIata ? b.homeCityIata.toUpperCase() : null }) });
    }),
  );
  app.delete('/workspaces/:id/acts/:actId', (req, reply) =>
    run(req, reply, async (u) => {
      await d.agency.archiveAct(u, param(req), param(req, 'actId'));
      return { ok: true };
    }),
  );

  app.get('/workspaces/:id/roster', (req, reply) =>
    run(req, reply, (u) => {
      const q = range.parse(req.query);
      return d.agency.roster(u, param(req), q.from, q.to);
    }),
  );

  // ---- tours ---------------------------------------------------------------------------------------------------
  app.post('/workspaces/:id/tours/check', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ actId: uuid, stops }).strict().parse(req.body);
      return { check: await d.agency.checkTour(u, param(req), b) };
    }),
  );
  app.get('/workspaces/:id/tours', (req, reply) => run(req, reply, async (u) => ({ tours: await d.agency.tours(u, param(req)) })));
  app.post('/workspaces/:id/tours', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ actId: uuid, name: z.string().trim().min(1).max(120), stops }).strict().parse(req.body);
      return reply.code(201).send({ tour: await d.agency.createTour(u, param(req), b) });
    }),
  );
  app.get('/tours/:id', (req, reply) => run(req, reply, async (u) => ({ tour: await d.agency.tour(u, param(req)) })));
  app.put('/tours/:id/stops', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ stops }).strict().parse(req.body);
      return { tour: await d.agency.replaceStops(u, param(req), b.stops) };
    }),
  );
  app.post('/tours/:id/holds', (req, reply) => run(req, reply, async (u) => reply.code(201).send(await d.agency.holdAll(u, param(req), new Date(clock())))));

  // ---- festivals -----------------------------------------------------------------------------------------------
  app.get('/workspaces/:id/festivals', (req, reply) => run(req, reply, async (u) => ({ festivals: await d.agency.festivals(u, param(req)) })));
  app.post('/workspaces/:id/festivals', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ name: z.string().trim().min(1).max(120), eventDate: day, curfewAt: instant, changeoverMinutes: z.number().int().min(0).max(240).optional(), actTravelMinutes: z.number().int().min(0).max(240).optional() }).strict().parse(req.body);
      return reply.code(201).send({ festival: await d.agency.createFestival(u, param(req), b) });
    }),
  );
  app.get('/festivals/:id', (req, reply) => run(req, reply, (u) => d.agency.festival(u, param(req))));
  app.put('/festivals/:id/slots', (req, reply) =>
    run(req, reply, (u) => {
      const b = z.object({ slots: z.array(slot).max(300) }).strict().parse(req.body);
      return d.agency.setSlots(u, param(req), b.slots);
    }),
  );
  /** "Stage 2 is running 25 minutes late": what that does to the curfew and to the acts that play two stages. Changes nothing. */
  app.post('/festivals/:id/slip', (req, reply) =>
    run(req, reply, (u) => {
      const b = z.object({ slotId: uuid, minutes: z.number().int().min(-120).max(240) }).strict().parse(req.body);
      return d.agency.festival(u, param(req), b);
    }),
  );

  // ---- reporting -----------------------------------------------------------------------------------------------
  app.get('/workspaces/:id/agency-report', (req, reply) =>
    run(req, reply, (u) => {
      const q = range.parse(req.query);
      return d.agency.report(u, param(req), q.from, q.to);
    }),
  );
  app.get('/workspaces/:id/agency-report.csv', (req, reply) =>
    run(req, reply, async (u) => {
      const q = range.parse(req.query);
      const csv = await d.agency.reportCsv(u, param(req), q.from, q.to);
      return reply.header('content-disposition', `attachment; filename="agency-report-${q.from}-to-${q.to}.csv"`).type('text/csv; charset=utf-8').send(csv);
    }),
  );
}
