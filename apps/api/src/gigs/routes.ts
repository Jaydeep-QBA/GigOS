import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { parseTravelText, todayIST } from '@stageledger/domain';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { DaySheetRepo } from './daysheet.js';
import { renderDaySheetPdf } from './daysheet-pdf.js';
import { GigError, type GigRepo } from './repo.js';

export interface GigDeps {
  gigs: GigRepo;
  daySheets: DaySheetRepo;
  tokens: TokenService;
  now?: () => number;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const instant = z.string().datetime({ offset: true });
const iata = z
  .string()
  .regex(/^[A-Za-z]{3}$/)
  .transform((s) => s.toUpperCase());
const uuid = z.string().uuid();

const newGig = z.object({
  workspaceId: uuid,
  title: z.string().trim().min(1).max(200),
  category: z.string().max(40).optional(),
  status: z.enum(['INQUIRY', 'FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED']).default('INQUIRY'),
  eventDate: date,
  venueName: z.string().max(200).optional(),
  cityIata: iata.optional(),
  stateCode: z.string().regex(/^\d{2}$/).optional(),
  loadInAt: instant.optional(),
  soundcheckAt: instant.optional(),
  setStartAt: instant.optional(),
  setEndAt: instant.optional(),
  curfewAt: instant.optional(),
  holdExpiresAt: instant.optional(),
  dealStructure: z.enum(['LANDED', 'PLUS_TRAVEL']).optional(),
  grossFeePaise: z.number().int().nonnegative().optional(),
  overrideReason: z.string().max(500).optional(),
});

const patchGig = z
  .object({
    title: z.string().trim().min(1).max(200),
    venueName: z.string().max(200),
    cityIata: iata,
    stateCode: z.string().regex(/^\d{2}$/),
    eventDate: date,
    loadInAt: instant,
    soundcheckAt: instant,
    setStartAt: instant,
    setEndAt: instant,
    curfewAt: instant,
    pocName: z.string().max(120),
    pocPhone: z.string().max(30),
    dressCode: z.string().max(200),
    hospitalityNotes: z.string().max(1000),
  })
  .partial();

const range = z.object({ from: date, to: date });
const STATUS_HTTP = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID_TRANSITION: 409, CONFLICT: 409, INVALID: 400, PLAN_LIMIT: 402 } as const;

export function registerGigRoutes(app: FastifyInstance, d: GigDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const err = (code: string, message: string) => ({ error: code, message });
  const idOf = (req: FastifyRequest) => uuid.parse((req.params as { id: string }).id);

  /** Runs `fn` as the signed-in user and maps domain errors to HTTP. */
  async function guarded(req: FastifyRequest, reply: FastifyReply, fn: (userId: string) => Promise<unknown>) {
    const userId = await userFromRequest(req, d.tokens, clock());
    if (!userId) return reply.code(401).send(err('UNAUTHENTICATED', 'Sign in'));
    try {
      return await fn(userId);
    } catch (e) {
      if (e instanceof GigError) return reply.code(STATUS_HTTP[e.code]).send({ ...err(e.code, e.message), conflicts: e.conflicts });
      if (e instanceof z.ZodError) return reply.code(400).send(err('INVALID_REQUEST', 'Invalid request'));
      throw e;
    }
  }

  app.get('/me/workspaces', (req, reply) => guarded(req, reply, async (u) => ({ workspaces: await d.gigs.workspaces(u) })));

  app.get('/gigs', (req, reply) =>
    guarded(req, reply, async (u) => {
      const q = range.parse(req.query);
      return { gigs: await d.gigs.list(u, q.from, q.to) };
    }),
  );

  app.get('/gigs/conflicts', (req, reply) =>
    guarded(req, reply, async (u) => {
      const q = range.parse(req.query);
      return { conflicts: await d.gigs.conflicts(u, q.from, q.to) };
    }),
  );

  app.get('/gigs/:id', (req, reply) => guarded(req, reply, async (u) => ({ gig: await d.gigs.get(u, idOf(req)) })));

  app.post('/gigs', (req, reply) =>
    guarded(req, reply, async (u) => {
      const r = await d.gigs.create(u, newGig.parse(req.body), new Date(clock()));
      return reply.code(201).send(r);
    }),
  );

  app.patch('/gigs/:id', (req, reply) =>
    guarded(req, reply, async (u) => ({ gig: await d.gigs.update(u, idOf(req), patchGig.parse(req.body)) })),
  );

  app.delete('/gigs/:id/travel/:legId', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.daySheets.removeTravel(u, idOf(req), uuid.parse((req.params as { legId: string }).legId));
      return reply.code(204).send();
    }),
  );

  app.get('/gigs/:id/daysheet', (req, reply) => guarded(req, reply, async (u) => d.daySheets.daySheet(u, idOf(req), new Date(clock()))));

  // "I have read the latest Day Sheet" (US-04.06). Idempotent.
  app.get('/gigs/:id/daysheet.pdf', (req, reply) =>
    guarded(req, reply, async (u) => {
      const now = new Date(clock());
      const pdf = await renderDaySheetPdf(await d.daySheets.daySheet(u, idOf(req), now), now);
      return reply.header('content-type', 'application/pdf').header('content-disposition', 'attachment; filename="DaySheet.pdf"').send(Buffer.from(pdf));
    }),
  );
  app.post('/gigs/:id/ack', (req, reply) => guarded(req, reply, async (u) => d.daySheets.acknowledge(u, idOf(req))));

  // Read a pasted booking confirmation into proposed legs (US-05.01, 05.02). Nothing is saved: the person checks and adds each leg.
  app.post('/gigs/:id/travel/parse', (req, reply) =>
    guarded(req, reply, async () => {
      const b = z.object({ text: z.string().min(10).max(20_000) }).parse(req.body);
      return { legs: parseTravelText(b.text, { today: todayIST(new Date(clock())) }) };
    }),
  );

  // Manual travel entry (US-05.03).
  app.post('/gigs/:id/travel', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({
          mode: z.enum(['FLIGHT', 'TRAIN', 'HOTEL', 'CAB']),
          travelerUserId: uuid.optional(),
          carrierCode: z.string().max(3).optional(),
          flightNumber: z.string().max(10).optional(),
          pnr: z.string().max(10).optional(),
          originIata: iata.optional(),
          destIata: iata.optional(),
          depAt: instant.optional(),
          arrAt: instant.optional(),
          hotelName: z.string().max(200).optional(),
          confirmationNo: z.string().max(40).optional(),
          bookedBy: z.enum(['PROMOTER', 'ARTIST_OOP']).optional(),
        })
        .parse(req.body);
      return reply.code(201).send({ leg: await d.daySheets.addTravel(u, idOf(req), b) });
    }),
  );

  app.post('/gigs/:id/status', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({ to: z.enum(['FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED', 'COMPLETED', 'CANCELLED']), overrideReason: z.string().max(500).optional() })
        .parse(req.body);
      return d.gigs.setStatus(u, idOf(req), b.to, b.overrideReason);
    }),
  );

  // Pre-filled "Challenge 1st Hold" message for the user to review and send (US-03.04). Nothing is sent from here.
  app.get('/gigs/:id/challenge-draft', (req, reply) =>
    guarded(req, reply, async (u) => {
      const g = await d.gigs.get(u, idOf(req));
      if (g.status !== 'SECOND_HOLD') throw new GigError('INVALID', undefined, 'Only a second hold can challenge a first hold');
      const deadline = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
        new Date(clock() + 24 * 3_600_000),
      );
      return {
        text: `Hi, I have another enquiry for ${g.eventDate}. Could you please confirm or release your hold for "${g.title}" by ${deadline} IST? Thanks!`,
        responseWindowHours: 24,
      };
    }),
  );

  app.get('/blackouts', (req, reply) => guarded(req, reply, async (u) => ({ blackouts: await d.gigs.blackouts(u) })));
  app.post('/blackouts', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({ startsAt: instant, endsAt: instant, reason: z.string().max(200).optional() })
        .refine((x) => Date.parse(x.endsAt) > Date.parse(x.startsAt))
        .parse(req.body);
      return reply.code(201).send({ blackout: await d.gigs.addBlackout(u, b) });
    }),
  );
  app.delete('/blackouts/:id', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.gigs.removeBlackout(u, idOf(req));
      return reply.code(204).send(undefined);
    }),
  );
}
