import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { SecretBox } from '../src/crypto/secretbox.js';
import { FinanceRepo } from '../src/finance/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { ClientRepo, TaxProfileRepo } from '../src/invoicing/profile.js';
import { InvoiceService } from '../src/invoicing/service.js';
import { RazorpayLinks, type CreateLinkRequest, type CreateLinkResult, type PaymentLinkProvider } from '../src/invoicing/payment-link.js';
import { ReceiptFallback } from '../src/notify/fallback.js';
import { ReceiptRepo } from '../src/notify/receipts.js';
import { ReminderWorker } from '../src/notify/reminders.js';
import type { EmailAttachment, EmailSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const APP_SECRET = 'meta-secret';
const GW_SECRET = 'gateway-secret';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const CERT = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('Udyam certificate '.repeat(10))]);
const profile = { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01' };
const day = (d: string) => Date.parse(`${d}T05:00:00Z`);

class Whats implements WhatsAppSender {
  sent: { to: string; template: string; params: string[]; id: string }[] = [];
  next: SendResult[] = [];
  n = 0;
  async sendTemplate(to: string, template: string, params: string[]) {
    const r = this.next.shift();
    if (r && !r.ok) return r;
    const id = `wamid.${++this.n}`;
    this.sent.push({ to, template, params, id });
    return { ok: true as const, id };
  }
}
class Mail implements EmailSender {
  sent: { to: string; subject: string; body: string; attachments: EmailAttachment[] }[] = [];
  next: SendResult[] = [];
  async send(to: string, subject: string, body: string, attachments: EmailAttachment[] = []) {
    const r = this.next.shift();
    if (r && !r.ok) return r;
    this.sent.push({ to, subject, body, attachments });
    return { ok: true as const, id: 'm' };
  }
}

async function setup(opts: { consent?: boolean; gateway?: boolean; links?: boolean } = {}) {
  const fake = new FakeLinks();
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY');
    ${opts.consent === false ? '' : `INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${U.meera}', 'CLIENT_PAYMENT_REMINDERS', 'v1', 'en', 'GRANTED');`}
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const wa = new Whats();
  const mail = new Mail();
  const profiles = new TaxProfileRepo(db, new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const receipts = new ReceiptRepo(db, (ids) => new ReceiptFallback(db, mail, () => new Date(clock.t)).run(ids));
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: APP_SECRET, verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    onStatuses: (s) => receipts.apply(s),
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    finance: { finance: new FinanceRepo(db, store), tokens, now: () => NOW },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, store, profiles, () => new Date(clock.t)), tokens, now: () => clock.t, notify: { email: mail, whatsapp: wa }, ...(opts.links === false ? {} : { paymentLinks: fake }), ...(opts.gateway === false ? {} : { gateway: { secret: GW_SECRET } }) },
  });
  const call = async (as: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const token = (await tokens.issue(U[as as keyof typeof U], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}`, ...headers } });
  };
  const metaHook = (body: unknown, secret = APP_SECRET) => {
    const raw = JSON.stringify(body);
    return app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` } });
  };
  const gwHook = (body: unknown, opts2: { secret?: string; eventId?: string } = {}) => {
    const raw = JSON.stringify(body);
    return app.inject({ method: 'POST', url: '/webhooks/payments/razorpay', payload: raw, headers: { 'content-type': 'application/json', 'x-razorpay-signature': createHmac('sha256', opts2.secret ?? GW_SECRET).update(raw).digest('hex'), ...(opts2.eventId ? { 'x-razorpay-event-id': opts2.eventId } : {}) } });
  };
  const worker = new ReminderWorker(db, wa, mail, { baseDelayMs: 60_000 });
  return { pg, call, clock, store, wa, mail, worker, metaHook, gwHook, fake };
}
type T = Awaited<ReturnType<typeof setup>>;

/** ₹1,47,500 invoice of 30 Nov 2026 (due 14 Jan 2027) to a client reachable on WhatsApp and email. */
async function invoiced(t: T, client: Record<string, unknown> = { phone: '98200 01234', email: 'accounts@percept.example' }) {
  await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
  const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Percept Live', address: 'Lower Parel, Mumbai', gstin: g('27', 'AAACB8921K'), ...client })).json().client.id as string;
  const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 12_500_000 })).json().gig.id as string;
  await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
  return (await t.call('meera', 'POST', `/gigs/${gig}/invoices`, { kind: 'FULL', invoiceDate: '2026-11-30', agreedCreditDays: 45, expenseIds: [] })).json().invoice as { id: string; number: string };
}
const status = (id: string, s: string, ts: number, errors?: unknown[]) => ({ object: 'whatsapp_business_account', entry: [{ id: 'e', changes: [{ value: { metadata: { phone_number_id: 'p' }, statuses: [{ id, status: s, timestamp: String(ts), recipient_id: '919820001234', ...(errors ? { errors } : {}) }] } }] }] });
const timeline = async (t: T, id: string) => (await t.call('meera', 'GET', `/invoices/${id}/reminders`)).json().timeline as { step: string; label: string; status: string; channel: string | null; delivery: { status: string; deliveredAt: string | null; readAt: string | null; failure: string | null } | null }[];
const ts = (iso: string) => Math.floor(Date.parse(iso) / 1000);

describe('WhatsApp delivery receipts', () => {
  it('shows sent, then delivered, then read on the reminder, and never steps backwards', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.worker.runOnce(new Date(day('2026-12-01')));
    await t.worker.runOnce(new Date(day('2027-01-12')));
    const id = t.wa.sent[0]!.id;
    expect((await timeline(t, inv.id))[0]).toMatchObject({ step: 'DUE_MINUS_2', status: 'SENT', channel: 'WHATSAPP', delivery: { status: 'SENT', deliveredAt: null, readAt: null } });

    expect((await t.metaHook(status(id, 'delivered', ts('2027-01-12T05:01:00Z')))).statusCode).toBe(200);
    expect((await timeline(t, inv.id))[0]!.delivery).toMatchObject({ status: 'DELIVERED', deliveredAt: '2027-01-12T05:01:00.000Z', readAt: null });
    await t.metaHook(status(id, 'read', ts('2027-01-12T09:00:00Z')));
    expect((await timeline(t, inv.id))[0]!.delivery).toMatchObject({ status: 'READ', deliveredAt: '2027-01-12T05:01:00.000Z', readAt: '2027-01-12T09:00:00.000Z' });
    // Callbacks arrive late and twice: a late "delivered" or "sent", or a "failed", must not undo a read.
    await t.metaHook(status(id, 'delivered', ts('2027-01-12T05:02:00Z')));
    await t.metaHook(status(id, 'sent', ts('2027-01-12T05:00:30Z')));
    await t.metaHook(status(id, 'failed', ts('2027-01-12T09:30:00Z'), [{ code: 131026, title: 'Message undeliverable' }]));
    expect((await timeline(t, inv.id))[0]!.delivery).toMatchObject({ status: 'READ', deliveredAt: '2027-01-12T05:01:00.000Z', failure: null });
  });
  it('a read that arrives before the delivered callback still records the delivery', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.worker.runOnce(new Date(day('2026-12-01')));
    await t.worker.runOnce(new Date(day('2027-01-12')));
    await t.metaHook(status(t.wa.sent[0]!.id, 'read', ts('2027-01-12T09:00:00Z')));
    expect((await timeline(t, inv.id))[0]!.delivery).toMatchObject({ status: 'READ', deliveredAt: '2027-01-12T09:00:00.000Z', readAt: '2027-01-12T09:00:00.000Z' });
  });
  it('records why a message was not delivered', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.worker.runOnce(new Date(day('2026-12-01')));
    await t.worker.runOnce(new Date(day('2027-01-12')));
    await t.metaHook(status(t.wa.sent[0]!.id, 'failed', ts('2027-01-12T05:01:00Z'), [{ code: 131026, title: 'Message undeliverable' }]));
    expect((await timeline(t, inv.id))[0]!.delivery).toMatchObject({ status: 'FAILED', failure: '131026 Message undeliverable' });
  });
  it('rejects a callback that is not signed by Meta, and ignores messages it never sent', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.worker.runOnce(new Date(day('2026-12-01')));
    await t.worker.runOnce(new Date(day('2027-01-12')));
    expect((await t.metaHook(status(t.wa.sent[0]!.id, 'read', 1), 'wrong-secret')).statusCode).toBe(401);
    expect((await t.metaHook(status('wamid.someone-else', 'read', 1))).statusCode).toBe(200);
    expect((await timeline(t, inv.id))[0]!.delivery).toMatchObject({ status: 'SENT' });
    expect((await t.pg.query(`SELECT 1 FROM wa_messages`)).rows).toHaveLength(1);
  });
  it('email reminders have no receipt, and the notice and the MSME pack carry the WhatsApp ones', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-02-20');
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, { channel: 'WHATSAPP', confirm: true })).statusCode).toBe(201);
    const id = t.wa.sent[0]!.id;
    await t.metaHook(status(id, 'delivered', ts('2027-02-20T05:05:00Z')));
    await t.metaHook(status(id, 'read', ts('2027-02-20T07:00:00Z')));
    const h = (await t.call('meera', 'GET', `/invoices/${inv.id}/notice`)).json().history[0];
    expect(h.delivery).toMatchObject({ status: 'READ', readAt: '2027-02-20T07:00:00.000Z' });
    await t.call('meera', 'PUT', `/workspaces/${WB}/udyam-certificate`, CERT, { 'content-type': 'application/pdf' });
    const zip = await t.call('meera', 'POST', `/invoices/${inv.id}/odr`, {});
    const proof = strFromU8(unzipSync(new Uint8Array(zip.rawPayload))['03_Delivery_Proof.csv']!);
    expect(proof).toContain('Delivery receipt from WhatsApp: read by the recipient');
  });
});

describe('send reminder now', () => {
  it('shows what would go out, sends it, logs it on the timeline and tracks its receipts', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-01-14');
    const pre = (await t.call('meera', 'GET', `/invoices/${inv.id}/reminders/send-now`)).json();
    expect(pre).toMatchObject({ available: true, reason: null, preview: { channel: 'WHATSAPP', to: '+919820001234' } });
    expect(pre.preview.text).toContain('is due today');
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, {})).statusCode).toBe(400); // no confirmation, nothing sent
    expect(t.wa.sent).toEqual([]);
    const r = await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ channel: 'WHATSAPP' });
    expect(t.wa.sent).toEqual([{ to: '+919820001234', template: 'payment_due_v1', params: ['Percept Live', 'INV-2026-27/001', '₹1,47,500', '14 Jan 2027', 'The Kaveri Collective LLP'], id: 'wamid.1' }]);
    const tl = await timeline(t, inv.id);
    expect(tl).toHaveLength(1);
    expect(tl[0]).toMatchObject({ step: 'MANUAL', label: 'Sent by you', status: 'SENT', channel: 'WHATSAPP', delivery: { status: 'SENT' } });
    await t.metaHook(status('wamid.1', 'delivered', ts('2027-01-14T05:01:00Z')));
    expect((await timeline(t, inv.id))[0]!.delivery!.status).toBe('DELIVERED');
  });
  it('uses overdue wording once the invoice is late, and does not disturb the automatic schedule', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-01-25');
    await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true });
    expect(t.wa.sent[0]).toMatchObject({ template: 'payment_overdue_msme_v1' });
    expect(t.wa.sent[0]!.params[3]).toBe('11');
    expect((await t.worker.runOnce(new Date(day('2026-12-01')))).planned).toBe(1); // the four planned reminders still get planned
    expect((await t.pg.query(`SELECT step FROM payment_reminders ORDER BY step`)).rows.map((r: any) => r.step)).toEqual(['DUE', 'DUE_MINUS_2', 'MANUAL', 'OVERDUE_30', 'OVERDUE_7']);
  });
  it('allows one a day: a second is refused until 24 hours have passed', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-01-25');
    await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true });
    const again = await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true });
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toMatch(/You sent a reminder just now/);
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}/reminders/send-now`)).json().available).toBe(false);
    t.clock.t = day('2027-01-25') + 25 * 3_600_000;
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true })).statusCode).toBe(201);
    expect(t.wa.sent).toHaveLength(2);
  });
  it('falls back to email when WhatsApp fails, and logs a failure without starting the cooldown', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-01-25');
    t.wa.next.push({ ok: false, permanent: true, error: 'not on WhatsApp' });
    const r = await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true });
    expect(r.json()).toEqual({ channel: 'EMAIL' });
    expect(t.mail.sent).toHaveLength(1);
    expect((await t.pg.query(`SELECT channel, status FROM payment_reminders WHERE step = 'MANUAL' ORDER BY channel DESC`)).rows).toEqual([{ channel: 'WHATSAPP', status: 'FAILED' }, { channel: 'EMAIL', status: 'SENT' }]);

    const t2 = await setup();
    const inv2 = await invoiced(t2);
    t2.clock.t = day('2027-01-25');
    t2.wa.next.push({ ok: false, permanent: true, error: 'x' });
    t2.mail.next.push({ ok: false, permanent: true, error: 'y' });
    const bad = await t2.call('meera', 'POST', `/invoices/${inv2.id}/reminders/send-now`, { confirm: true });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/could not be delivered/);
    expect((await t2.call('meera', 'POST', `/invoices/${inv2.id}/reminders/send-now`, { confirm: true })).statusCode).toBe(201); // retry at once
  });
  it('needs consent, a reachable client, an unpaid invoice, and a manager', async () => {
    const noConsent = await setup({ consent: false });
    const a = await invoiced(noConsent);
    noConsent.clock.t = day('2027-01-25');
    expect((await noConsent.call('meera', 'POST', `/invoices/${a.id}/reminders/send-now`, { confirm: true })).json().message).toMatch(/Allow messages to your clients/);
    const t = await setup();
    const inv = await invoiced(t, {});
    t.clock.t = day('2027-01-25');
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true })).json().message).toMatch(/no mobile number or email/);
    expect((await t.call('rohan', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true })).statusCode).toBe(404);
    expect((await t.call('ca', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true })).statusCode).toBe(403);
    const paid = await setup();
    const p = await invoiced(paid);
    paid.clock.t = day('2027-01-25');
    await paid.call('meera', 'POST', `/invoices/${p.id}/payments`, { creditPaise: 14_750_000, tdsPaise: 0, receivedOn: '2027-01-20' });
    expect((await paid.call('meera', 'POST', `/invoices/${p.id}/reminders/send-now`, { confirm: true })).json().message).toMatch(/Nothing is owed/);
  });
});

/** A Razorpay "payment.captured" for this invoice. */
const captured = (invoiceId: string | null, o: { id?: string; amount?: number; currency?: string; status?: string; method?: string } = {}) => ({
  entity: 'event', event: 'payment.captured',
  payload: { payment: { entity: { id: o.id ?? 'pay_001', amount: o.amount ?? 5_000_000, currency: o.currency ?? 'INR', status: o.status ?? 'captured', method: o.method ?? 'upi', created_at: ts('2027-01-20T06:00:00Z'), notes: invoiceId ? { invoice_id: invoiceId } : [] } } },
});
const invoiceRow = async (t: T, id: string) => (await t.pg.query<{ status: string; settled: string }>(`SELECT status, amount_settled_paise::text AS settled FROM invoices WHERE invoice_id = '${id}'`)).rows[0]!;

describe('payment gateway webhook', () => {
  it('marks an invoice part paid and then paid, as the system, and stops the reminders', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.worker.runOnce(new Date(day('2026-12-01')));
    const a = await t.gwHook(captured(inv.id), { eventId: 'evt_1' });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toEqual({ result: 'APPLIED', reason: null });
    expect(await invoiceRow(t, inv.id)).toEqual({ status: 'PARTIALLY_PAID', settled: '5000000' });
    const row = (await t.pg.query<{ credit_paise: string; tds_paise: string; utr: string; method: string; source: string; recorded_by: string | null; received_on: Date }>(`SELECT credit_paise::text, tds_paise::text, utr, method, source, recorded_by, received_on FROM payments`)).rows[0]!;
    expect(row).toMatchObject({ credit_paise: '5000000', tds_paise: '0', utr: 'pay_001', method: 'UPI', source: 'GATEWAY', recorded_by: null });
    expect((await t.gwHook(captured(inv.id, { id: 'pay_002', amount: 9_750_000, method: 'card' }))).json().result).toBe('APPLIED');
    expect(await invoiceRow(t, inv.id)).toEqual({ status: 'PAID', settled: '14750000' });
    expect((await t.pg.query(`SELECT status FROM payment_reminders WHERE status = 'PENDING'`)).rows).toHaveLength(0); // all four were cancelled
    expect((await t.pg.query(`SELECT method FROM payments ORDER BY created_at DESC LIMIT 1`)).rows[0]).toEqual({ method: 'OTHER' });
    const reg = (await t.call('meera', 'GET', `/invoices/${inv.id}`)).json();
    expect(reg.payments).toHaveLength(2);
  });
  it('applies a payment once, however many times or ways the gateway tells us', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    expect((await t.gwHook(captured(inv.id))).json().result).toBe('APPLIED');
    expect((await t.gwHook(captured(inv.id))).json()).toEqual({ result: 'DUPLICATE' });
    expect((await t.gwHook({ ...captured(inv.id), event: 'order.paid' })).json()).toEqual({ result: 'DUPLICATE' });
    expect((await t.pg.query(`SELECT 1 FROM payments`)).rows).toHaveLength(1);
    expect(await invoiceRow(t, inv.id)).toMatchObject({ settled: '5000000' });
  });
  it('keeps the raw callback as hashed evidence', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.gwHook(captured(inv.id));
    const e = (await t.pg.query<{ sha256_hex: string; raw_object_key: string }>(`SELECT sha256_hex, raw_object_key FROM evidence_artifacts WHERE sender_meta->>'kind' = 'GATEWAY_EVENT'`)).rows;
    expect(e).toHaveLength(1);
    expect(e[0]!.raw_object_key).toBe(`gateway/${WB}/${e[0]!.sha256_hex}.json`);
    expect(await t.store.get(e[0]!.raw_object_key)).toBeTruthy();
    expect((await t.pg.query(`SELECT payload_sha256 FROM gateway_events`)).rows[0]).toEqual({ payload_sha256: e[0]!.sha256_hex });
  });
  it('refuses unsigned or wrongly signed callbacks, and is off when no secret is set', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    expect((await t.gwHook(captured(inv.id), { secret: 'nope' })).statusCode).toBe(401);
    expect((await t.pg.query(`SELECT 1 FROM payments`)).rows).toHaveLength(0);
    const off = await setup({ gateway: false });
    const i2 = await invoiced(off);
    expect((await off.gwHook(captured(i2.id))).statusCode).toBe(404);
  });
  it('does not guess: other events, unknown invoices, failed or foreign-currency payments are set aside', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    expect((await t.gwHook({ event: 'payment.failed', payload: {} })).json()).toEqual({ result: 'IGNORED_EVENT' });
    expect((await t.gwHook(captured(null, { id: 'pay_a' }))).json()).toEqual({ result: 'IGNORED', reason: 'NO_INVOICE_IN_NOTES' });
    expect((await t.gwHook(captured('00000000-0000-4000-8000-0000000000ff', { id: 'pay_b' }))).json()).toEqual({ result: 'IGNORED', reason: 'UNKNOWN_INVOICE' });
    expect((await t.gwHook(captured(inv.id, { id: 'pay_c', status: 'authorized' }))).json().reason).toBe('STATUS_AUTHORIZED');
    expect((await t.gwHook(captured(inv.id, { id: 'pay_d', currency: 'USD' }))).json().reason).toBe('NOT_INR');
    expect((await t.pg.query(`SELECT 1 FROM payments`)).rows).toHaveLength(0);
    expect((await t.gwHook(captured(inv.id, { id: 'pay_a' }))).json()).toEqual({ result: 'DUPLICATE' }); // the same payment id never gets a second look
  });
  it('rejects more than is owed and a payment on a paid invoice, and shows them to the manager only', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    expect((await t.gwHook(captured(inv.id, { id: 'pay_x', amount: 20_000_000 }))).json()).toEqual({ result: 'REJECTED', reason: 'MORE_THAN_OUTSTANDING' });
    expect(await invoiceRow(t, inv.id)).toMatchObject({ status: 'ISSUED', settled: '0' });
    await t.gwHook(captured(inv.id, { id: 'pay_full', amount: 14_750_000 }));
    expect((await t.gwHook(captured(inv.id, { id: 'pay_late', amount: 100_000 }))).json()).toEqual({ result: 'REJECTED', reason: 'ALREADY_PAID' });
    const ev = (await t.call('meera', 'GET', `/workspaces/${WB}/gateway-events`)).json().events;
    expect(ev.map((e: any) => [e.paymentId, e.reason])).toEqual([['pay_late', 'ALREADY_PAID'], ['pay_x', 'MORE_THAN_OUTSTANDING']]);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/gateway-events`)).json().events).toEqual([]);
    expect((await t.pg.query(`SELECT 1 FROM payments`)).rows).toHaveLength(1);
  });
});

class FakeLinks implements PaymentLinkProvider {
  made: CreateLinkRequest[] = [];
  cancelled: string[] = [];
  failNext: string | null = null;
  failCancel = false;
  async create(r: CreateLinkRequest): Promise<CreateLinkResult> {
    if (this.failNext) { const error = this.failNext; this.failNext = null; return { ok: false, error }; }
    this.made.push(r);
    return { ok: true, id: `plink_${this.made.length}`, url: `https://rzp.io/i/abc${this.made.length}` };
  }
  async cancel(id: string) {
    if (this.failCancel) return false;
    this.cancelled.push(id);
    return true;
  }
}

describe('payment links', () => {
  it('makes one link for what is owed, with the invoice named in its notes, and reuses it', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2026-12-01');
    const pre = (await t.call('meera', 'GET', `/invoices/${inv.id}/payment-link`)).json();
    expect(pre).toMatchObject({ available: true, reason: null, link: null, shareText: null });
    const r = await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ reused: false, link: { url: 'https://rzp.io/i/abc1', amountPaise: 14_750_000, status: 'ACTIVE', stale: false } });
    expect(r.json().shareText).toContain('Percept Live');
    expect(r.json().shareText).toContain('₹1,47,500');
    expect(r.json().shareText).toContain('https://rzp.io/i/abc1');
    expect(t.fake.made).toHaveLength(1);
    expect(t.fake.made[0]).toMatchObject({ amountPaise: 14_750_000, invoiceId: inv.id, customer: { name: 'Percept Live', contact: '+919820001234', email: 'accounts@percept.example' } });
    expect(t.fake.made[0]!.expireBy).toBe(Math.floor((day('2026-12-01') + 30 * 86_400_000) / 1000));
    const again = (await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`)).json();
    expect(again).toMatchObject({ reused: true, link: { url: 'https://rzp.io/i/abc1' } });
    expect(t.fake.made).toHaveLength(1);
  });
  it('replaces the link when part of the invoice has been paid, and closes the old one at Razorpay', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    await t.call('meera', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: 5_000_000, tdsPaise: 0, receivedOn: '2026-12-02' });
    const stale = (await t.call('meera', 'GET', `/invoices/${inv.id}/payment-link`)).json();
    expect(stale.link).toMatchObject({ stale: true });
    expect(stale.shareText).toBeNull();
    const r = (await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`)).json();
    expect(r).toMatchObject({ reused: false, link: { url: 'https://rzp.io/i/abc2', amountPaise: 9_750_000, status: 'ACTIVE', stale: false } });
    expect(t.fake.cancelled).toEqual(['plink_1']);
    expect((await t.pg.query(`SELECT status FROM payment_links ORDER BY provider_link_id`)).rows).toEqual([{ status: 'CANCELLED' }, { status: 'ACTIVE' }]);
  });
  it('makes a fresh link once the old one has expired', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    t.clock.t += 31 * 86_400_000;
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}/payment-link`)).json().link.status).toBe('EXPIRED');
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`)).json()).toMatchObject({ reused: false, link: { status: 'ACTIVE', url: 'https://rzp.io/i/abc2' } });
  });
  it('is closed by the payment that settles the invoice', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    const body = { entity: 'event', event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1' } }, payment: { entity: { id: 'pay_77', amount: 14_750_000, currency: 'INR', status: 'captured', method: 'upi', created_at: ts('2026-12-05T06:00:00Z'), notes: { invoice_id: inv.id } } } } };
    expect((await t.gwHook(body)).json().result).toBe('APPLIED');
    expect((await t.pg.query(`SELECT status FROM payment_links`)).rows).toEqual([{ status: 'PAID' }]);
    const s = (await t.call('meera', 'GET', `/invoices/${inv.id}/payment-link`)).json();
    expect(s).toMatchObject({ available: false, reason: 'Nothing is owed on this invoice', link: { status: 'PAID' }, shareText: null });
  });
  it('can be cancelled, and says so when Razorpay refuses or fails', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link/cancel`)).statusCode).toBe(400);
    t.fake.failNext = 'Authentication failed';
    const bad = await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe('The payment link could not be made: Authentication failed');
    expect((await t.pg.query(`SELECT 1 FROM payment_links`)).rows).toHaveLength(0);
    await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    t.fake.failCancel = true;
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link/cancel`)).statusCode).toBe(400);
    t.fake.failCancel = false;
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link/cancel`)).json().link.status).toBe('CANCELLED');
    expect(t.fake.cancelled).toEqual(['plink_1']);
  });
  it('refuses a paid invoice, an unconfigured server and non-managers', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    expect((await t.call('rohan', 'POST', `/invoices/${inv.id}/payment-link`)).statusCode).toBe(404);
    expect((await t.call('ca', 'POST', `/invoices/${inv.id}/payment-link`)).statusCode).toBe(403);
    expect((await t.call('ca', 'GET', `/invoices/${inv.id}/payment-link`)).statusCode).toBe(403);
    await t.call('meera', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: 14_750_000, tdsPaise: 0, receivedOn: '2026-12-02' });
    const paid = await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    expect(paid.statusCode).toBe(400);
    expect(paid.json().message).toBe('Nothing is owed on this invoice');
    const off = await setup({ links: false });
    const i2 = await invoiced(off);
    expect((await off.call('meera', 'GET', `/invoices/${i2.id}/payment-link`)).json()).toMatchObject({ available: false, reason: 'Online payment is not set up on this server yet' });
  });
});

describe('Razorpay payment-link client', () => {
  const req = { referenceId: 'r', amountPaise: 1, description: 'd', invoiceId: 'i', customer: { name: 'n' }, expireBy: 1 };
  it('sends the amount, notes and expiry in the gateway format with basic auth, and reads the short url', async () => {
    const calls: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = [];
    const fetchImpl = (async (url: string, init: never) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ id: 'plink_X', short_url: 'https://rzp.io/i/xyz' }) };
    }) as never;
    const rz = new RazorpayLinks('key_id', 'key_secret', fetchImpl);
    const out = await rz.create({ referenceId: 'ref-1', amountPaise: 5_000_000, description: 'Invoice 1', invoiceId: 'inv-1', customer: { name: 'Percept Live', contact: '+919820001234' }, expireBy: 1_800_000_000 });
    expect(out).toEqual({ ok: true, id: 'plink_X', url: 'https://rzp.io/i/xyz' });
    expect(calls[0]!.url).toBe('https://api.razorpay.com/v1/payment_links');
    expect(calls[0]!.init.headers['authorization']).toBe(`Basic ${Buffer.from('key_id:key_secret').toString('base64')}`);
    expect(JSON.parse(calls[0]!.init.body)).toEqual({
      amount: 5_000_000, currency: 'INR', accept_partial: false, reference_id: 'ref-1', description: 'Invoice 1', customer: { name: 'Percept Live', contact: '+919820001234' },
      notify: { sms: false, email: false }, reminder_enable: false, expire_by: 1_800_000_000, notes: { invoice_id: 'inv-1' },
    });
  });
  it('turns gateway errors and network faults into messages, and cancels by id', async () => {
    const bad = new RazorpayLinks('k', 's', (async () => ({ ok: false, status: 400, json: async () => ({ error: { description: 'Amount too low' } }) })) as never);
    expect(await bad.create(req)).toEqual({ ok: false, error: 'Amount too low' });
    const down = new RazorpayLinks('k', 's', (async () => { throw new Error('ECONNRESET'); }) as never);
    expect(await down.create(req)).toEqual({ ok: false, error: 'ECONNRESET' });
    expect(await down.cancel('plink_1')).toBe(false);
    const urls: string[] = [];
    const ok = new RazorpayLinks('k', 's', (async (u: string) => { urls.push(u); return { ok: true, status: 200, json: async () => ({}) }; }) as never);
    expect(await ok.cancel('plink_1')).toBe(true);
    expect(urls).toEqual(['https://api.razorpay.com/v1/payment_links/plink_1/cancel']);
  });
});

describe('GSTR-1 export', () => {
  const q = (from: string, to: string, extra = '') => `from=${from}&to=${to}${extra}`;
  it('summarises the period and hands over one ZIP with the portal JSON and the CSV papers', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    const sum = (await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/summary?${q('2026-11-01', '2026-11-30')}`)).json();
    expect(sum).toMatchObject({ ready: true, reason: null, period: { kind: 'MONTH', fp: '112026' }, supplier: { legalName: 'The Kaveri Collective LLP', gstin: profile.gstin }, counts: { invoices: 1, b2b: 1, creditNotes: 0, cancelled: 0 } });
    expect(sum.totals.taxable).toBe(12_500_000);
    expect(sum.totals.igst).toBe(2_250_000); // 18% inter-state, as the invoice was made

    const z = await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/export?${q('2026-11-01', '2026-11-30')}`);
    expect(z.statusCode).toBe(200);
    expect(z.headers['content-type']).toBe('application/zip');
    expect(z.headers['content-disposition']).toBe(`attachment; filename="GSTR1_${profile.gstin}_112026.zip"`);
    const files = unzipSync(new Uint8Array(z.rawPayload));
    expect(Object.keys(files).sort()).toEqual([`GSTR1_${profile.gstin}_112026.json`, 'README.txt', 'b2b.csv', 'b2cl.csv', 'b2cs.csv', 'cdnr.csv', 'cdnur.csv', 'docs.csv', 'exemp.csv', 'hsn.csv']);
    const json = JSON.parse(strFromU8(files[`GSTR1_${profile.gstin}_112026.json`]!));
    expect(json).toMatchObject({ gstin: profile.gstin, fp: '112026' });
    expect(json.b2b[0].inv[0]).toMatchObject({ inum: inv.number, idt: '30-11-2026', val: 147_500, pos: '27', itms: [{ num: 1, itm_det: { rt: 18, txval: 125_000, iamt: 22_500 } }] });
    expect(strFromU8(files['b2b.csv']!)).toContain(inv.number);
    // The same period gives the same bytes and the same fingerprint.
    const again = await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/export?${q('2026-11-01', '2026-11-30')}`);
    expect(again.headers['x-export-sha256']).toBe(z.headers['x-export-sha256']);
    expect(Buffer.from(again.rawPayload).equals(Buffer.from(z.rawPayload))).toBe(true);
  });
  it('gives the bare portal JSON on request, with the prior-year turnover when the CA supplies it', async () => {
    const t = await setup();
    await invoiced(t);
    const r = await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/export?${q('2026-10-01', '2026-12-31', '&format=json&gt=150000000')}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toBe(`attachment; filename="GSTR1_${profile.gstin}_122026.json"`);
    expect(r.json()).toMatchObject({ gstin: profile.gstin, fp: '122026', gt: 1_500_000, cur_gt: 0 });
  });
  it('lets the accountant read and export, and shows credit notes and cancellations', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    const cnr = await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'Fee reduced', creditTaxablePaise: 1_000_000 }); expect(cnr.statusCode).toBe(201);
    const sum = (await t.call('ca', 'GET', `/workspaces/${WB}/gstr1/summary?${q('2026-12-01', '2026-12-31')}`)).json(); // the note is dated on the day it was issued
    expect(sum.counts).toMatchObject({ invoices: 0, creditNotes: 1 });
    expect(sum.totals.taxable).toBe(-1_000_000);
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/gstr1/export?${q('2026-12-01', '2026-12-31', '&format=json')}`)).json().cdnr[0].nt[0]).toMatchObject({ ntty: 'C', val: 11_800 });
  });
  it('refuses part months, unregistered suppliers and people outside the workspace, and says why', async () => {
    const t = await setup();
    await invoiced(t);
    const part = await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/summary?${q('2026-11-05', '2026-11-30')}`);
    expect(part.json()).toMatchObject({ ready: false, period: null, reason: expect.stringMatching(/whole month or one whole quarter/) });
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/export?${q('2026-11-05', '2026-11-30')}`)).statusCode).toBe(400);
    await t.pg.query(`UPDATE workspace_tax_profiles SET gst_status = 'UNREGISTERED', gstin = NULL`);
    const un = await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/summary?${q('2026-11-01', '2026-11-30')}`);
    expect(un.json()).toMatchObject({ ready: false, reason: 'GSTR-1 is only for GST-registered suppliers' });
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/gstr1/export?${q('2026-11-01', '2026-11-30')}`)).json().message).toBe('GSTR-1 is only for GST-registered suppliers');
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/gstr1/summary?${q('2026-11-01', '2026-11-30')}`)).statusCode).toBe(403);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/gstr1/export?${q('2026-11-01', '2026-11-30')}`)).statusCode).toBe(403);
  });
});

describe('email fallback when WhatsApp cannot deliver', () => {
  const fail = (id: string) => status(id, 'failed', ts('2027-01-12T05:01:00Z'), [{ code: 131026, title: 'Message undeliverable' }]);
  it('sends the same reminder once by email and says so on the timeline', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.worker.runOnce(new Date(day('2026-12-01')));
    await t.worker.runOnce(new Date(day('2027-01-12')));
    t.clock.t = day('2027-01-12');
    expect(t.mail.sent).toHaveLength(0);
    await t.metaHook(fail(t.wa.sent[0]!.id));
    expect(t.mail.sent).toHaveLength(1);
    expect(t.mail.sent[0]).toMatchObject({ to: 'accounts@percept.example' });
    expect(t.mail.sent[0]!.body).toContain('INV-2026-27/001');
    await t.metaHook(fail(t.wa.sent[0]!.id)); // the callback repeats
    expect(t.mail.sent).toHaveLength(1);
    expect((await timeline(t, inv.id))[0]!.delivery).toMatchObject({ status: 'FAILED', fallback: 'SENT' });
  });
  it('does nothing when the client has no email, the message was delivered, or the invoice is paid', async () => {
    const noMail = await setup();
    await invoiced(noMail, { phone: '98200 01234' });
    await noMail.worker.runOnce(new Date(day('2026-12-01')));
    await noMail.worker.runOnce(new Date(day('2027-01-12')));
    await noMail.metaHook(fail(noMail.wa.sent[0]!.id));
    expect(noMail.mail.sent).toHaveLength(0);
    const ok = await setup();
    await invoiced(ok);
    await ok.worker.runOnce(new Date(day('2026-12-01')));
    await ok.worker.runOnce(new Date(day('2027-01-12')));
    await ok.metaHook(status(ok.wa.sent[0]!.id, 'delivered', ts('2027-01-12T05:01:00Z')));
    await ok.metaHook(fail(ok.wa.sent[0]!.id));
    expect(ok.mail.sent).toHaveLength(0);
    const paid = await setup();
    const p = await invoiced(paid);
    await paid.worker.runOnce(new Date(day('2026-12-01')));
    await paid.worker.runOnce(new Date(day('2027-01-12')));
    await paid.call('meera', 'POST', `/invoices/${p.id}/payments`, { creditPaise: 14_750_000, tdsPaise: 0, receivedOn: '2027-01-12' });
    await paid.metaHook(fail(paid.wa.sent[0]!.id));
    expect(paid.mail.sent).toHaveLength(0);
  });
});

describe('payment-link follow-ups, UPI QR and fee preview', () => {
  it('shows what the gateway would cost, so a free UPI payment can be chosen', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    const s = (await t.call('meera', 'GET', `/invoices/${inv.id}/payment-link`)).json();
    expect(s.fee).toMatchObject({ percent: '2.36', feePaise: 348_100, youReceivePaise: 14_750_000 - 348_100 });
    expect(s.fee.note).toMatch(/costs nothing/);
  });
  it('closes the live link at the gateway when a payment or a credit note settles the invoice', async () => {
    const t = await setup();
    const a = await invoiced(t);
    await t.call('meera', 'POST', `/invoices/${a.id}/payment-link`);
    await t.call('meera', 'POST', `/invoices/${a.id}/payments`, { creditPaise: 14_750_000, tdsPaise: 0, receivedOn: '2026-12-02' });
    expect(t.fake.cancelled).toEqual(['plink_1']);
    expect((await t.pg.query(`SELECT status FROM payment_links`)).rows).toEqual([{ status: 'CANCELLED' }]);
    const c = await setup();
    const b = await invoiced(c);
    await c.call('meera', 'POST', `/invoices/${b.id}/payment-link`);
    await c.call('meera', 'POST', `/invoices/${b.id}/payments`, { creditPaise: 1_000_000, tdsPaise: 0, receivedOn: '2026-12-02' });
    expect(c.fake.cancelled).toEqual([]); // still owed: the link stays, marked out of date
    const d = await setup();
    const e = await invoiced(d);
    await d.call('meera', 'POST', `/invoices/${e.id}/payment-link`);
    expect((await d.call('meera', 'POST', `/invoices/${e.id}/credit-note`, { reason: 'Gig cancelled' })).statusCode).toBe(201);
    expect(d.fake.cancelled).toEqual(['plink_1']);
  });
  it('adds the live link to the email when a reminder is sent now', async () => {
    const t = await setup();
    const inv = await invoiced(t, { email: 'accounts@percept.example' });
    t.clock.t = day('2027-01-25');
    await t.call('meera', 'POST', `/invoices/${inv.id}/payment-link`);
    await t.call('meera', 'POST', `/invoices/${inv.id}/reminders/send-now`, { confirm: true });
    expect(t.mail.sent[0]!.body).toContain('You can also pay online: https://rzp.io/i/abc1');
  });
  it('gives the artist a UPI QR for what is still owed, within the UPI limit', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, { ...profile, upiVpa: 'kaveri@okhdfcbank' });
    const big = (await t.call('meera', 'GET', `/invoices/${inv.id}/upi`)).json();
    expect(big).toMatchObject({ available: false, reason: expect.stringMatching(/above the UPI limit/) }); // ₹1,47,500 is over ₹1 lakh
    await t.call('meera', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: 5_000_000, tdsPaise: 0, receivedOn: '2026-12-02' });
    const ok = (await t.call('meera', 'GET', `/invoices/${inv.id}/upi`)).json();
    expect(ok).toMatchObject({ available: true, amountPaise: 9_750_000, vpa: 'kaveri@okhdfcbank' });
    expect(ok.uri).toContain('upi://pay?');
    expect(ok.uri).toContain('am=97500.00');
    expect(ok.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect((await t.call('rohan', 'GET', `/invoices/${inv.id}/upi`)).statusCode).toBe(404);
  });
  it('asks for a UPI id when there is none', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    await t.call('meera', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: 5_000_000, tdsPaise: 0, receivedOn: '2026-12-02' });
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}/upi`)).json()).toMatchObject({ available: false, reason: 'Add your UPI ID in the tax profile', qrDataUrl: null });
  });
});
