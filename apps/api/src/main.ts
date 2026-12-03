import { createDevDb } from './dev-db.js';
import { FileEvidenceStore, MemoryEvidenceRepo } from './evidence.js';
import { MemoryOtpStore, OtpService } from './auth/otp.js';
import { MemoryRefreshStore, TokenService } from './auth/tokens.js';
import { UserRepo } from './auth/users.js';
import { DaySheetRepo } from './gigs/daysheet.js';
import { GigRepo } from './gigs/repo.js';
import { SecretBox } from './crypto/secretbox.js';
import { BandService } from './finance/band.js';
import { CommissionService } from './finance/commission.js';
import { AgencyService } from './agency/service.js';
import { RiderService } from './advance/riders.js';
import { AdvanceService } from './advance/service.js';
import { ReviewInbox } from './advance/inbox.js';
import { DriftService, SafetyService } from './showday/service.js';
import { FinanceRepo } from './finance/repo.js';
import { ClientRepo, TaxProfileRepo } from './invoicing/profile.js';
import { InvoiceService } from './invoicing/service.js';
import { LineupRepo } from './gigs/lineup.js';
import { InviteWorker } from './notify/invites.js';
import { PlanService } from './plans/service.js';
import { SyncService } from './sync/service.js';
import { Metrics } from './ops/metrics.js';
import { withPrivacyNotice } from './privacy/notice.js';
import { SubService } from './subs/service.js';
import { UserMessenger } from './notify/direct.js';
import { IngestService } from './ingest/service.js';
import { SesWebhook, withSuppression } from './email/ses.js';
import { formatDateIN, formatINR } from '@stageledger/domain';
import type { PaidInfo } from './finance/band.js';
import { AviationStackProvider } from './flights/provider.js';
import { FlightWatcher } from './flights/watcher.js';
import { RazorpayLinks } from './invoicing/payment-link.js';
import { ContractService } from './contracts/service.js';
import { InsightsService } from './insights/service.js';
import { CreditService } from './credits/service.js';
import { PrivacyService } from './privacy/service.js';
import { ReceiptFallback } from './notify/fallback.js';
import { ReceiptRepo } from './notify/receipts.js';
import { ReminderWorker } from './notify/reminders.js';
import { consoleEmail, consolePush, consoleSms, consoleWhatsApp } from './notify/senders.js';
import { WorkspaceRepo } from './workspaces/repo.js';
import { NotificationWorker } from './notify/worker.js';
import { buildServer } from './server.js';

/**
 * LOCAL DEVELOPMENT ENTRY POINT ONLY.
 * - Database: in-process PostgreSQL (PGlite) with the real migrations; data is lost on restart.
 * - OTP "delivery": the code is printed here instead of being sent. Never enabled in production.
 * Production wiring (RDS, Redis, S3 Object Lock, Meta/MSG91 senders, SQS) lands in R1.1 — see docs/implementation-plan.docx.
 */
if (process.env['NODE_ENV'] === 'production') throw new Error('main.ts is the development entry point; do not run it in production');

const db = await createDevDb();
const devWorkspace = process.env['DEV_WORKSPACE_ID'] ?? '00000000-0000-0000-0000-0000000000b1';

const tokens = new TokenService(new MemoryRefreshStore(), { secret: process.env['JWT_SECRET'] ?? 'dev-only-jwt-secret-change-me-0123456789' });

const evidenceStore = new FileEvidenceStore(process.env['EVIDENCE_DIR'] ?? '.evidence-local');

// PAN and bank details are encrypted before they reach the database. The dev key below is for local use only; production
// unwraps a KMS data key at start-up (NFR-03).
const box = new SecretBox(process.env['FIELD_ENCRYPTION_KEY'] ?? '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', process.env['FIELD_HASH_KEY'] ?? '0f1e2d3c4b5a69788796a5b4c3d2e1f0');
const profiles = new TaxProfileRepo(db, box);

const publicBase = process.env['PUBLIC_BASE_URL'] ?? 'http://localhost:3000';
// Email to people who may have no account (clients, promoters, producers) carries the link to the short privacy notice (US-01.07).
const opsMetrics = new Metrics();
// Mail to an address that bounced for good or reported us as spam is never sent again (US-00.12).
const suppressedEmail = withSuppression(consoleEmail, db, opsMetrics.email);
const thirdPartyEmail = withPrivacyNotice(suppressedEmail, publicBase);
const privacy = new PrivacyService(db, evidenceStore, { email: consoleEmail, whatsapp: consoleWhatsApp });
setInterval(() => void privacy.runDueErasures().then(() => privacy.purgeAudit()).catch((e) => console.error('erasure run failed', e)), 15 * 60_000).unref();
/** Demo mode only (DEMO=1): the last sign-in code sent to each number, so the demo seed and the recorded walkthrough can sign in. Never on in production. */
const demoOtp = new Map<string, string>();
const otp = new OtpService(
  new MemoryOtpStore(),
  {
    whatsapp: async (phone, code) => (demoOtp.set(phone, code), console.log(`[DEV OTP] ${phone}  code ${code}  (WhatsApp)`), 'sent'),
    sms: async (phone, code) => (demoOtp.set(phone, code), console.log(`[DEV OTP] ${phone}  code ${code}  (SMS)`), 'sent'),
  },
  // This is the local dev server (in-memory database): any 6-digit code signs in. Set STRICT_OTP=1 to check codes as production does.
  { secret: process.env['OTP_SECRET'] ?? 'dev-otp-secret', acceptAnyCode: process.env['STRICT_OTP'] !== '1' },
);
const planService = new PlanService(db, { ...(process.env['AI_DOC_CAP'] ? { aiDocCap: Number(process.env['AI_DOC_CAP']) } : {}), ...(process.env['FREE_AI_DOC_CAP'] ? { freeAiDocCap: Number(process.env['FREE_AI_DOC_CAP']) } : {}) });
const subService = new SubService(db, consoleWhatsApp, process.env['PUBLIC_BASE_URL'] ?? 'http://localhost:3000');
const credits = new CreditService(db, evidenceStore, otp, { email: thirdPartyEmail, whatsapp: consoleWhatsApp }, process.env['PUBLIC_BASE_URL'] ?? 'http://localhost:3000');
const gigRepo = new GigRepo(db);
const financeRepo = new FinanceRepo(db, evidenceStore);
const ingest = new IngestService(db, gigRepo, new DaySheetRepo(db));
const messenger = new UserMessenger(db, consolePush, consoleWhatsApp);
/** Tells a band member their payment was recorded. WhatsApp is used only when they have no working device (template payout_recorded_v1). */
const tellPaid = (member: string, i: PaidInfo) => {
  const amount = formatINR(i.amountPaise);
  const body = `${amount} was paid to you for ${i.title}${i.date ? ` (${formatDateIN(i.date)})` : ''}. UTR ${i.utr}.${i.settled ? '' : ' This is a part payment.'} Check your UPI app.`;
  return messenger.tell(member, { title: `Payment recorded: ${amount}`, body, data: { type: 'PAYOUT' }, template: { name: 'payout_recorded_v1', params: [i.title, amount, i.utr] } });
};
const insights = new InsightsService(db, (u, g) => financeRepo.pnl(u, g));
const contracts = new ContractService(db, evidenceStore, otp, gigRepo, { email: thirdPartyEmail, whatsapp: consoleWhatsApp }, process.env['PUBLIC_BASE_URL'] ?? 'http://localhost:3000', process.env['IP_HASH_SECRET'] ?? 'dev-ip-secret');
const receipts = new ReceiptRepo(db, (ids) => new ReceiptFallback(db, thirdPartyEmail).run(ids));
const app = buildServer({
  onStatuses: (s) => receipts.apply(s),
  store: evidenceStore,
  repo: new MemoryEvidenceRepo(),
  whatsapp: { appSecret: process.env['WHATSAPP_APP_SECRET'] ?? 'dev-secret', verifyToken: process.env['WHATSAPP_VERIFY_TOKEN'] ?? 'dev-verify-token' },
  resolveWorkspace: async () => devWorkspace,
  enqueue: async (job) => {
    // Always stored and hashed; whether the AI reads it now or a person does depends on the plan's monthly cap (US-00.13).
    const route = await planService.routeDocument(job.workspaceId, job.sha256Hex);
    console.log('enqueue', job.messageId, job.sha256Hex.slice(0, 12), route);
    // The raw message is already stored and hashed. What the reader makes of it waits for approval; a failure here must not make Meta resend.
    if (job.message) await ingest.handle(job.workspaceId, job.message).catch((e) => console.error('ingest', e));
  },
  auth: {
    otp,
    tokens,
    users: new UserRepo(db),
    ipSecret: process.env['IP_HASH_SECRET'] ?? 'dev-ip-secret',
  },
  gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens },
  devices: { db, tokens },
  workspaces: { workspaces: new WorkspaceRepo(db), lineup: new LineupRepo(db), tokens },
  finance: { finance: new FinanceRepo(db, evidenceStore), tokens },
  credits: { credits, tokens },
  contracts: { contracts, tokens },
  insights: { insights, tokens },
  econ: { commission: new CommissionService(db), band: new BandService(db, (u, g) => financeRepo.pnl(u, g), tellPaid), tokens },
  agency: { agency: new AgencyService(db, gigRepo), tokens },
  advance: { riders: new RiderService(db, evidenceStore), advance: new AdvanceService(db, evidenceStore, otp, gigRepo, process.env['PUBLIC_BASE_URL'] ?? 'http://localhost:3000', process.env['IP_HASH_SECRET'] ?? 'dev-ip-secret'), inbox: new ReviewInbox(db, evidenceStore), tokens },
  subs: { subs: subService, tokens },
  ingest: { ingest, tokens },
  plans: { plans: planService, tokens },
  sync: { sync: new SyncService(db, gigRepo, new DaySheetRepo(db)), tokens },
  ses: { ses: new SesWebhook({ db, getCert: async (u) => (await fetch(u)).text(), confirm: async (u) => { await fetch(u); }, topicArns: (process.env['SES_TOPIC_ARNS'] ?? '').split(',').map((x) => x.trim()).filter(Boolean), counters: opsMetrics.email }) },
  ops: { metrics: opsMetrics, db, ...(process.env['OPS_TOKEN'] ? { opsToken: process.env['OPS_TOKEN'] } : {}) },
  privacyContact: process.env['PRIVACY_CONTACT_EMAIL'] ?? null,
  showDay: { drift: new DriftService(db, gigRepo), safety: new SafetyService(db, evidenceStore), tokens },
  privacy: { privacy, tokens, ...(process.env['OPS_TOKEN'] ? { opsToken: process.env['OPS_TOKEN'] } : {}) },
  invoicing: { db, store: evidenceStore, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, evidenceStore, profiles), tokens, notify: { email: thirdPartyEmail, whatsapp: consoleWhatsApp }, ...(process.env['RAZORPAY_KEY_ID'] && process.env['RAZORPAY_KEY_SECRET'] ? { paymentLinks: new RazorpayLinks(process.env['RAZORPAY_KEY_ID'], process.env['RAZORPAY_KEY_SECRET']) } : {}), ...(process.env['RAZORPAY_WEBHOOK_SECRET'] ? { gateway: { secret: process.env['RAZORPAY_WEBHOOK_SECRET'] } } : {}) },
});

// Delivery worker: in dev it prints alerts instead of sending them. Production runs it as its own process with real senders.
const worker = new NotificationWorker(db, consolePush, consoleWhatsApp);
const inviteWorker = new InviteWorker(db, consoleWhatsApp, consoleSms);
const reminderWorker = new ReminderWorker(db, consoleWhatsApp, thirdPartyEmail);
setInterval(() => void reminderWorker.runOnce().catch((e) => console.error('reminder worker', e)), 5_000).unref();
setInterval(() => void inviteWorker.runOnce().catch((e) => console.error('invite worker', e)), 5_000).unref();
setInterval(() => void worker.runOnce().catch((e) => console.error('worker', e)), 5_000).unref();

setInterval(() => void subService.tick().catch((e) => console.error('sub cascade', e)), 15_000).unref();

// Flight delay alerts need a flight status service key; without one the watcher stays off (US-05.09).
if (process.env['AVIATIONSTACK_KEY']) {
  const watcher = new FlightWatcher(db, new AviationStackProvider(process.env['AVIATIONSTACK_KEY']), messenger);
  setInterval(() => void watcher.tick().catch((e) => console.error('flight watcher', e)), 5 * 60_000).unref();
}

if (process.env['DEMO'] === '1') {
  app.get('/dev/otp/:phone', async (req) => {
    const p = (req.params as { phone: string }).phone;
    return { code: demoOtp.get(`+91${p}`) ?? demoOtp.get(p) ?? null };
  });
}

// Local preview in a browser (Expo web on :8081) calls this API from another origin. Off unless asked for.
if (process.env['DEV_CORS_ORIGIN']) {
  const origin = process.env['DEV_CORS_ORIGIN'];
  app.addHook('onRequest', async (req, reply) => {
    reply.header('access-control-allow-origin', origin).header('access-control-allow-headers', 'authorization,content-type,x-ops-token').header('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS').header('vary', 'origin');
    if (req.method === 'OPTIONS') return reply.code(204).send();
  });
}

const port = Number(process.env['PORT'] ?? 3001);
await app.listen({ port, host: '0.0.0.0' });
console.log(`StageLedger dev API on :${port}  (in-memory Postgres, OTP codes printed here)`);
