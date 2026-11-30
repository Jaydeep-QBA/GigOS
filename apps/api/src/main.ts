import { FileEvidenceStore, MemoryEvidenceRepo } from './evidence.js';
import { buildServer } from './server.js';

/**
 * Local development entry point. Uses a disk evidence store and in-memory metadata.
 * Production wiring (S3 Object Lock store, Postgres repo as app_system, SQS enqueue) lands in R1.1 — see
 * docs/implementation-plan.docx, US-09.01.
 */
const appSecret = process.env['WHATSAPP_APP_SECRET'] ?? 'dev-secret';
const verifyToken = process.env['WHATSAPP_VERIFY_TOKEN'] ?? 'dev-verify-token';
const devWorkspace = process.env['DEV_WORKSPACE_ID'] ?? '00000000-0000-0000-0000-0000000000b1';

const app = buildServer({
  store: new FileEvidenceStore(process.env['EVIDENCE_DIR'] ?? '.evidence-local'),
  repo: new MemoryEvidenceRepo(),
  whatsapp: { appSecret, verifyToken },
  resolveWorkspace: async () => devWorkspace,
  enqueue: async (job) => console.log('enqueue', job.messageId, job.sha256Hex.slice(0, 12)),
});

const port = Number(process.env['PORT'] ?? 3001);
await app.listen({ port, host: '0.0.0.0' });
console.log(`StageLedger API listening on :${port}`);
