import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { MAX_RECEIPT_BYTES, sniffReceipt } from '../finance/repo.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import { ClientRepo, TaxProfileRepo } from './profile.js';
import { BsaService } from './bsa.js';
import { Gstr1Export } from './gstr1-export.js';
import { GatewayService } from './gateway.js';
import { ManualReminderService } from './manual-reminder.js';
import { NoticeService, type NoticeSenders } from './notice.js';
import { OdrService } from './odr.js';
import { PaymentLinkService, type PaymentLinkProvider } from './payment-link.js';
import { UpiService } from './upi.js';
import { ReminderRepo } from './reminders.js';
import { MAX_TDS_FILE_BYTES, TdsService } from './tds.js';
import type { InvoiceService } from './service.js';

export interface InvoicingDeps {
  db: Db;
  store: EvidenceStore;
  profiles: TaxProfileRepo;
  clients: ClientRepo;
  invoices: InvoiceService;
  tokens: TokenService;
  /** Channels for the gentle s.43B(h) notice; without them the notice can be drafted but not sent. */
  notify?: NoticeSenders;
  /** Payment-gateway webhook secret (Razorpay). Without it the webhook is not served. */
  gateway?: { secret: string };
  /** Creates Razorpay payment links; without it invoices show "online payment is not set up". */
  paymentLinks?: PaymentLinkProvider;
  now?: () => number;
}

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;

const profileBody = z.object({
  legalName: z.string().trim().min(1).max(200),
  tradeName: z.string().trim().max(200).optional(),
  address: z.string().trim().min(1).max(500),
  stateCode: z.string().regex(/^\d{2}$/),
  gstStatus: z.enum(['UNREGISTERED', 'REGULAR', 'COMPOSITION']),
  gstin: z.string().max(15).optional(),
  pan: z.string().min(10).max(10),
  udyamNumber: z.string().max(30).optional(),
  udyamRegDate: date.optional(),
  upiVpa: z.string().max(100).optional(),
  bank: z.object({ accountName: z.string().trim().min(1).max(100), accountNumber: z.string().max(20), ifsc: z.string().max(11) }).optional(),
});

const clientBody = z.object({
  entityName: z.string().trim().min(1).max(200),
  contactName: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().max(200).optional(),
  address: z.string().trim().max(500).optional(),
  gstin: z.string().trim().max(15).optional(),
  tan: z.string().trim().max(10).optional(),
  pan: z.string().trim().max(10).optional(),
});

const invoiceBody = z.object({
  kind: z.enum(['FULL', 'ADVANCE', 'BALANCE']),
  advancePercent: z.number().gt(0).lt(100).optional(),
  expenseIds: z.array(uuid).max(100).optional(),
  invoiceDate: date.optional(),
  agreedCreditDays: z.number().int().min(0).max(365).nullable().optional(),
  tdsNature: z.enum(['PROFESSIONAL', 'TECHNICAL', 'CONTRACT_INDIVIDUAL', 'CONTRACT_OTHER', 'NONE']).optional(),
});

export function registerInvoicingRoutes(app: FastifyInstance, d: InvoicingDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);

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

  // Supplier tax profile (per workspace). Reading returns PAN and bank details masked.
  app.get('/workspaces/:id/tax-profile', (req, reply) => guarded(req, reply, async (u) => ({ profile: await d.profiles.get(u, param(req)) })));
  app.put('/workspaces/:id/tax-profile', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.profiles.put(u, param(req), profileBody.parse(req.body));
      return reply.code(204).send();
    }),
  );
  app.get('/workspaces/:id/tax-status', (req, reply) => guarded(req, reply, (u) => d.invoices.taxStatus(u, param(req))));

  // Clients
  app.get('/workspaces/:id/clients', (req, reply) => guarded(req, reply, async (u) => ({ clients: await d.clients.list(u, param(req)) })));
  app.post('/workspaces/:id/clients', (req, reply) => guarded(req, reply, async (u) => reply.code(201).send({ client: await d.clients.create(u, param(req), clientBody.parse(req.body)) })));
  app.put('/workspaces/:id/clients/:clientId', (req, reply) => guarded(req, reply, async (u) => ({ client: await d.clients.update(u, param(req), param(req, 'clientId'), clientBody.parse(req.body)) })));
  app.put('/gigs/:id/client', (req, reply) =>
    guarded(req, reply, async (u) => {
      await d.clients.assign(u, param(req), z.object({ clientId: uuid }).parse(req.body).clientId);
      return reply.code(204).send();
    }),
  );

  // The client's written authorisation for an expense (Rule 33 condition 1): uploaded as raw bytes, hashed, linked.
  app.put('/expenses/:id/authorization', { bodyLimit: MAX_RECEIPT_BYTES }, (req, reply) =>
    guarded(req, reply, async (u) => {
      if (!Buffer.isBuffer(req.body)) throw new WsError('INVALID', 'Send the file as the request body');
      const bytes = req.body;
      const type = sniffReceipt(bytes);
      if (!type) throw new WsError('INVALID', 'Send a photo, screenshot or PDF of the client’s email or message');
      const exp = await d.db.asUser(u, (tx) => tx.query<{ workspace_id: string; ok: boolean }>(`SELECT workspace_id, app.can_manage(workspace_id) AS ok FROM expenses WHERE expense_id = $1`, [param(req)]));
      if (!exp.rows[0]) throw new WsError('NOT_FOUND');
      if (!exp.rows[0].ok) throw new WsError('FORBIDDEN');
      const sha = sha256Hex(bytes);
      const key = `authorizations/${exp.rows[0].workspace_id}/${param(req)}/${sha}`;
      await d.store.putOnce(key, bytes);
      await d.db.asUser(u, (tx) => tx.query(`SELECT app.attach_authorization($1, $2, $3, $4, $5)`, [param(req), key, sha, type, bytes.length])).catch((e) => {
        if (/AUTH_FORBIDDEN/.test((e as Error).message)) throw new WsError('FORBIDDEN');
        return mapDbError(e);
      });
      return reply.code(201).send({ sha256: sha, contentType: type });
    }),
  );

  // Invoices
  app.post('/gigs/:id/invoices/preview', (req, reply) => guarded(req, reply, (u) => d.invoices.preview(u, param(req), invoiceBody.parse(req.body))));
  app.post('/gigs/:id/invoices', (req, reply) => guarded(req, reply, async (u) => reply.code(201).send(await d.invoices.issue(u, param(req), invoiceBody.parse(req.body)))));
  app.get('/invoices/:id', (req, reply) => guarded(req, reply, (u) => d.invoices.get(u, param(req))));
  const links = new PaymentLinkService(d.db, d.paymentLinks ?? null, () => (d.now ? new Date(d.now()) : new Date()));
  app.get('/invoices/:id/pdf', (req, reply) =>
    guarded(req, reply, async (u) => {
      const p = await d.invoices.pdf(u, param(req));
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `inline; filename="${p.number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf"`)
        .header('etag', `"${createHash('sha1').update(p.bytes).digest('hex')}"`)
        .send(Buffer.from(p.bytes));
    }),
  );
  app.post('/invoices/:id/payments', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z
        .object({ creditPaise: z.number().int().positive(), tdsPaise: z.number().int().nonnegative().optional(), receivedOn: date, utr: z.string().trim().min(6).max(30).optional(), method: z.enum(['UPI', 'NEFT', 'RTGS', 'CASH', 'CHEQUE', 'OTHER']).optional() })
        .parse(req.body);
      const paid = await d.invoices.recordPayment(u, param(req), b);
      await links.closeIfSettled(u, param(req));
      return reply.code(201).send(paid);
    }),
  );
  app.post('/invoices/:id/credit-note', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z.object({ creditTaxablePaise: z.number().int().positive().optional(), reason: z.string().trim().min(1).max(300) }).parse(req.body);
      const note = await d.invoices.creditNote(u, param(req), b);
      await links.closeIfSettled(u, param(req));
      return reply.code(201).send({ invoice: note });
    }),
  );

  // Payment reminders (US-07.13): the timeline, and the per-invoice and per-client switches. The worker does the sending.
  const reminders = new ReminderRepo(d.db);
  app.get('/invoices/:id/reminders', (req, reply) => guarded(req, reply, (u) => reminders.get(u, param(req))));
  app.put('/invoices/:id/reminders', (req, reply) =>
    guarded(req, reply, async (u) => {
      await reminders.setInvoice(u, param(req), z.object({ enabled: z.boolean() }).parse(req.body).enabled);
      return reply.code(204).send();
    }),
  );
  app.put('/workspaces/:id/clients/:clientId/reminders', (req, reply) =>
    guarded(req, reply, async (u) => {
      await reminders.setClient(u, param(req), param(req, 'clientId'), z.object({ paused: z.boolean() }).parse(req.body).paused);
      return reply.code(204).send();
    }),
  );

  // MSME ODR filing pack (US-08.08). Prepared here, filed by the artist on the portal.
  const odr = new OdrService(d.db, d.store, d.now ? () => new Date(d.now!()) : undefined);
  app.put('/workspaces/:id/udyam-certificate', { bodyLimit: MAX_RECEIPT_BYTES }, (req, reply) =>
    guarded(req, reply, async (u) => {
      if (!Buffer.isBuffer(req.body)) throw new WsError('INVALID', 'Send the PDF as the request body');
      return reply.code(201).send(await odr.attachCertificate(u, param(req), req.body));
    }),
  );
  app.get('/invoices/:id/odr', (req, reply) => guarded(req, reply, (u) => odr.preview(u, param(req))));
  app.post('/invoices/:id/odr/preview', (req, reply) => guarded(req, reply, (u) => odr.preview(u, param(req), z.object({ coverText: z.string().max(1500).optional() }).parse(req.body ?? {}).coverText)));
  app.post('/invoices/:id/odr', (req, reply) =>
    guarded(req, reply, async (u) => {
      const p = await odr.export(u, param(req), z.object({ coverText: z.string().max(1500).optional() }).parse(req.body ?? {}).coverText);
      return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${p.name}"`).header('x-pack-sha256', p.sha256).send(Buffer.from(p.bytes));
    }),
  );

  // "Send reminder now": the fitting reminder goes out immediately, after the artist confirms the preview.
  const manual = new ManualReminderService(d.db, d.notify ?? null, () => (d.now ? new Date(d.now()) : new Date()));
  app.get('/invoices/:id/reminders/send-now', (req, reply) => guarded(req, reply, (u) => manual.state(u, param(req))));
  app.post('/invoices/:id/reminders/send-now', (req, reply) =>
    guarded(req, reply, async (u) => {
      z.object({ confirm: z.literal(true) }).parse(req.body);
      return reply.code(201).send(await manual.send(u, param(req)));
    }),
  );

  const upi = new UpiService(d.db);
  app.get('/invoices/:id/upi', (req, reply) => guarded(req, reply, (u) => upi.state(u, param(req))));

  // Pay-online link for what is still owed on an invoice.
  app.get('/invoices/:id/payment-link', (req, reply) => guarded(req, reply, (u) => links.state(u, param(req))));
  app.post('/invoices/:id/payment-link', (req, reply) => guarded(req, reply, async (u) => reply.code(201).send(await links.create(u, param(req)))));
  app.post('/invoices/:id/payment-link/cancel', (req, reply) => guarded(req, reply, (u) => links.cancel(u, param(req))));

  // Payment gateway: a captured payment marks the invoice paid. Signed by the gateway; no user token.
  if (d.gateway) {
    const gw = new GatewayService(d.db, d.store, d.invoices, d.gateway.secret);
    app.post('/webhooks/payments/razorpay', async (req, reply) => {
      const raw = (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
      const sig = req.headers['x-razorpay-signature'];
      if (!gw.verify(raw, typeof sig === 'string' ? sig : undefined)) return reply.code(401).send({ error: 'invalid signature' });
      const id = req.headers['x-razorpay-event-id'];
      try {
        return reply.code(200).send(await gw.handle(raw, typeof id === 'string' ? id : undefined));
      } catch (e) {
        if (e instanceof WsError) return reply.code(400).send({ error: e.code, message: e.message });
        throw e; // a fault on our side: 5xx, so the gateway retries
      }
    });
    app.get('/workspaces/:id/gateway-events', (req, reply) => guarded(req, reply, async (u) => ({ events: await gw.unresolved(u, param(req)) })));
  }

  // Gentle s.43B(h) notice (US-08.09): drafted for editing, sent only with confirm:true, logged and hashed.
  const dateNow = () => (d.now ? new Date(d.now()) : new Date());
  const notices = new NoticeService(d.db, d.store, d.notify ?? null, dateNow);
  app.get('/invoices/:id/notice', (req, reply) => guarded(req, reply, (u) => notices.state(u, param(req))));
  app.post('/invoices/:id/notice', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z.object({ channel: z.enum(['EMAIL', 'WHATSAPP']), subject: z.string().max(200).optional(), body: z.string().max(4000).optional(), confirm: z.literal(true) }).parse(req.body);
      return reply.code(201).send(await notices.send(u, param(req), b));
    }),
  );

  // Evidence list and the BSA s.63(4)(c) certificate bundle (US-09.04).
  const bsa = new BsaService(d.db, d.store, dateNow);
  app.get('/workspaces/:id/evidence', (req, reply) =>
    guarded(req, reply, (u) => {
      const q = z.object({ gigId: z.string().uuid().optional(), clientId: z.string().uuid().optional(), channel: z.enum(['WHATSAPP', 'EMAIL', 'PICKER', 'APP', 'MAGIC_LINK']).optional(), from: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/).optional(), to: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/).optional() }).parse(req.query);
      return bsa.list(u, param(req), q);
    }),
  );
  app.post('/workspaces/:id/evidence/:artifactId/verify', (req, reply) => guarded(req, reply, (u) => bsa.verify(u, param(req), (req.params as { artifactId: string }).artifactId)));
  app.post('/workspaces/:id/bsa-bundle', (req, reply) =>
    guarded(req, reply, async (u) => {
      const b = z.object({ artifactIds: z.array(z.string()).min(1).max(50) }).parse(req.body);
      const p = await bsa.bundle(u, param(req), b.artifactIds);
      return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${p.name}"`).header('x-bundle-sha256', p.sha256).send(Buffer.from(p.bytes));
    }),
  );

  // TDS ledger by FY / quarter / deductor, and the 26AS / AIS import (US-08.03, US-08.04). Readable by the CA; importing is for managers.
  const tds = new TdsService(d.db, d.now ? () => new Date(d.now!()) : undefined);
  const fyQuery = z.object({ fy: z.string().regex(/^\d{4}-\d{2}$/).optional() });
  app.get('/workspaces/:id/tds-ledger', (req, reply) => guarded(req, reply, (u) => tds.ledger(u, param(req), fyQuery.parse(req.query).fy)));
  app.get('/workspaces/:id/tds-ledger.csv', (req, reply) =>
    guarded(req, reply, async (u) => {
      const c = await tds.csv(u, param(req), fyQuery.parse(req.query).fy);
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${c.name}"`).send(c.text);
    }),
  );
  app.get('/workspaces/:id/tds-imports', (req, reply) => guarded(req, reply, async (u) => ({ imports: await tds.imports(u, param(req)) })));
  app.post('/workspaces/:id/tds-imports', { bodyLimit: MAX_TDS_FILE_BYTES }, (req, reply) =>
    guarded(req, reply, async (u) => {
      if (!Buffer.isBuffer(req.body)) throw new WsError('INVALID', 'Send the file as the request body');
      return reply.code(201).send(await tds.importFile(u, param(req), req.body, fyQuery.parse(req.query).fy));
    }),
  );

  // Register and GSTR-1 working papers for the CA
  app.get('/workspaces/:id/invoices', (req, reply) =>
    guarded(req, reply, (u) => {
      const q = z.object({ from: date.optional(), to: date.optional() }).parse(req.query);
      return d.invoices.register(u, param(req), q);
    }),
  );
  const gstr1x = new Gstr1Export(d.db, d.invoices, d.profiles);
  const xq = z.object({ from: date, to: date, gt: z.coerce.number().int().min(0).optional() });
  app.get('/workspaces/:id/gstr1/summary', (req, reply) => guarded(req, reply, (u) => gstr1x.summary(u, param(req), xq.parse(req.query))));
  app.get('/workspaces/:id/gstr1/export', (req, reply) =>
    guarded(req, reply, async (u) => {
      const q = xq.extend({ format: z.enum(['zip', 'json']).default('zip') }).parse(req.query);
      const x = await gstr1x.export(u, param(req), q, q.format);
      return reply.header('content-type', q.format === 'zip' ? 'application/zip' : 'application/json').header('content-disposition', `attachment; filename="${x.name}"`).header('x-export-sha256', x.sha256).send(Buffer.from(x.bytes));
    }),
  );
  app.get('/workspaces/:id/gstr1', (req, reply) =>
    guarded(req, reply, (u) => {
      const q = z.object({ from: date, to: date }).parse(req.query);
      return d.invoices.gstr1(u, param(req), q);
    }),
  );
}
