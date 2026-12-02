import Fastify, { type FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { sha256Hex, type EvidenceRepo, type EvidenceStore, KeyConflictError } from './evidence.js';
import { parseStatuses, parseWebhook, verifyMetaSignature, type InboundMessage, type WaStatus } from './whatsapp.js';
import { registerAuthRoutes, type AuthDeps } from './auth/routes.js';
import { registerGigRoutes, type GigDeps } from './gigs/routes.js';
import { registerEconRoutes, type EconDeps } from './finance/econ-routes.js';
import { registerAgencyRoutes, type AgencyDeps } from './agency/routes.js';
import { registerAdvanceRoutes, type AdvanceDeps } from './advance/routes.js';
import { registerShowDayRoutes, type ShowDayDeps } from './showday/routes.js';
import { registerSyncRoutes, type SyncDeps } from './sync/routes.js';
import { registerOpsRoutes, type OpsDeps } from './ops/metrics.js';
import { registerNoticeRoutes } from './privacy/notice.js';
import { registerPlanRoutes, type PlanDeps } from './plans/routes.js';
import { registerSubRoutes, type SubDeps } from './subs/routes.js';
import { registerIngestRoutes, type IngestDeps } from './ingest/routes.js';
import { registerSesRoutes } from './email/routes.js';
import type { SesWebhook } from './email/ses.js';
import { registerFinanceRoutes, type FinanceDeps } from './finance/routes.js';
import { registerInvoicingRoutes, type InvoicingDeps } from './invoicing/routes.js';
import { registerContractRoutes, type ContractDeps } from './contracts/routes.js';
import { registerCreditRoutes, type CreditDeps } from './credits/routes.js';
import { registerInsightRoutes, type InsightDeps } from './insights/routes.js';
import { registerPrivacyRoutes, type PrivacyDeps } from './privacy/routes.js';
import { registerDeviceRoutes, type DeviceDeps } from './notify/routes.js';
import { registerWorkspaceRoutes, type WorkspaceDeps } from './workspaces/routes.js';

export interface ServerDeps {
  store: EvidenceStore;
  repo: EvidenceRepo;
  whatsapp: { appSecret: string; verifyToken: string };
  /** Delivery callbacks from the WhatsApp webhook ("delivered", "read", "failed"). */
  onStatuses?: (statuses: WaStatus[]) => Promise<unknown>;
  /** Resolves which workspace an inbound sender's phone belongs to. Unknown senders get a sign-up reply (US-02.01 AC-3). */
  resolveWorkspace(waId: string): Promise<string | null>;
  /** Hand a stored artifact to the async pipeline (media download → STT → extraction). */
  enqueue(job: { artifactKey: string; sha256Hex: string; messageId: string; workspaceId: string; message?: InboundMessage }): Promise<void>;
  now?: () => Date;
  region?: string;
  /** Phone-OTP sign-in, sign-up and DPDP consent routes (EP-00, EP-01). */
  auth?: AuthDeps;
  /** Gigs, calendar and blackouts (EP-03). */
  gigs?: GigDeps;
  /** Push-token registration (EP-04 crew alerts). */
  devices?: DeviceDeps;
  /** Bands, members, invitations and lineups (EP-00, EP-03). */
  workspaces?: WorkspaceDeps;
  /** Expenses, receipts, gear, baggage and deal P&L (EP-05, EP-06). */
  finance?: FinanceDeps;
  /** Tax profile, clients, GST invoices, payments, credit notes, register (EP-07, EP-08). */
  invoicing?: InvoicingDeps;
  privacy?: PrivacyDeps;
  /** Studio session credit sheets, producer co-sign, discography (EP-10). */
  credits?: CreditDeps;
  /** Generated engagement contracts and the client's OTP e-sign (EP-09). */
  contracts?: ContractDeps;
  /** Home tiles, cash flow, payment speed, schedule load, Tally export (EP-11). */
  insights?: InsightDeps;
  econ?: EconDeps;
  /** Acts, roster, tour routing, festival curfews, agency reports (US-11.07). */
  agency?: AgencyDeps;
  /** Tech riders, the promoter's show advance by link, and the review inbox (US-04.07, 04.08). */
  advance?: AdvanceDeps;
  /** Show-day drift and the Safe-Gig toolkit (US-04.09, 04.10). */
  showDay?: ShowDayDeps;
  subs?: SubDeps;
  ingest?: IngestDeps;
  /** Receives SES bounce and complaint notices from SNS. */
  ses?: { ses: SesWebhook };
  plans?: PlanDeps;
  ops?: OpsDeps;
  sync?: SyncDeps;
  /** The published address non-users can write to about their details (US-01.07). */
  privacyContact?: string | null;
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  const now = deps.now ?? (() => new Date());
  const region = deps.region ?? 'ap-south-1';

  // Keep the exact bytes Meta sent: the signature and the evidence hash are both over the raw body.
  // The exact bytes are kept on `rawBody` (needed for the signature check and the evidence hash); JSON is parsed for everyone else.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as unknown as { rawBody: Buffer }).rawBody = body as Buffer;
    if ((body as Buffer).length === 0) return done(null, undefined);
    try {
      done(null, JSON.parse((body as Buffer).toString('utf8')));
    } catch {
      const err = new Error('Invalid JSON') as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  app.get('/health', async () => ({ ok: true }));
  if (deps.ops) registerOpsRoutes(app, deps.ops);
  if (deps.sync) registerSyncRoutes(app, deps.sync);
  if (deps.auth) registerAuthRoutes(app, deps.auth);
  if (deps.gigs) registerGigRoutes(app, deps.gigs);
  if (deps.devices) registerDeviceRoutes(app, deps.devices);
  if (deps.workspaces) registerWorkspaceRoutes(app, deps.workspaces);
  if (deps.finance) registerFinanceRoutes(app, deps.finance);
  if (deps.invoicing) registerInvoicingRoutes(app, deps.invoicing);
  if (deps.privacy) registerPrivacyRoutes(app, deps.privacy);
  if (deps.credits) registerCreditRoutes(app, deps.credits);
  if (deps.contracts) registerContractRoutes(app, deps.contracts);
  if (deps.insights) registerInsightRoutes(app, deps.insights);
  if (deps.econ) registerEconRoutes(app, deps.econ);
  if (deps.agency) registerAgencyRoutes(app, deps.agency);
  if (deps.advance) registerAdvanceRoutes(app, deps.advance);
  if (deps.showDay) registerShowDayRoutes(app, deps.showDay);
  if (deps.subs) registerSubRoutes(app, deps.subs);
  if (deps.ingest) registerIngestRoutes(app, deps.ingest);
  if (deps.ses) registerSesRoutes(app, deps.ses);
  if (deps.plans) registerPlanRoutes(app, deps.plans);
  registerNoticeRoutes(app, deps.privacyContact ?? null);

  // Meta subscription handshake.
  app.get('/webhooks/whatsapp', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] && safeEqual(q['hub.verify_token'], deps.whatsapp.verifyToken)) {
      return reply.type('text/plain').send(q['hub.challenge'] ?? '');
    }
    return reply.code(403).send({ error: 'verification failed' });
  });

  app.post('/webhooks/whatsapp', async (req, reply) => {
    const raw = (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    const sig = req.headers['x-hub-signature-256'];
    if (!verifyMetaSignature(raw, typeof sig === 'string' ? sig : undefined, deps.whatsapp.appSecret)) {
      return reply.code(401).send({ error: 'invalid signature' });
    }

    // 1. Hash the raw bytes first, before parsing anything (BSA s.63 — NFR-05).
    const digest = sha256Hex(raw);
    const ingestedAt = now();

    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      return reply.code(400).send({ error: 'invalid json' });
    }
    const messages = parseWebhook(json);
    const statuses = parseStatuses(json);
    if (statuses.length && deps.onStatuses) await deps.onStatuses(statuses); // a failure here returns 5xx so Meta retries

    let created = 0;
    for (const m of messages) {
      const workspaceId = await deps.resolveWorkspace(m.from);
      if (!workspaceId) continue; // sign-up reply is sent by the outbound worker; nothing is stored for strangers

      // 2. Store the raw webhook bytes write-once, 3. record chain-of-custody metadata, 4. only then enqueue.
      const key = `whatsapp/${workspaceId}/${m.id}.json`;
      try {
        await deps.store.putOnce(key, raw);
      } catch (e) {
        if (e instanceof KeyConflictError) continue; // same message id with different bytes: keep the first, never overwrite
        throw e; // storage failure → 5xx → Meta retries; nothing proceeds unhashed
      }
      const { created: isNew } = await deps.repo.insertIfNew({
        workspaceId,
        sourceChannel: 'WHATSAPP',
        rawObjectKey: key,
        sha256Hex: digest,
        contentType: 'application/json',
        sizeBytes: raw.length,
        senderMeta: { waId: m.from, name: m.fromName ?? null, messageType: m.type, phoneNumberId: m.phoneNumberId ?? null, mediaId: m.mediaId ?? null },
        sourceWebhookId: m.id,
        ingestedAtUtc: ingestedAt.toISOString(),
        serverRegion: region,
      });
      if (!isNew) continue; // duplicate delivery (Meta retries): idempotent
      await deps.enqueue({ artifactKey: key, sha256Hex: digest, messageId: m.id, workspaceId, message: m });
      created++;
    }
    return reply.code(200).send({ received: messages.length, created, statuses: statuses.length });
  });

  return app;
}
