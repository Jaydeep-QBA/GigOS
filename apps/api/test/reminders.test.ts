import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { SecretBox } from '../src/crypto/secretbox.js';
import { FinanceRepo } from '../src/finance/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { ClientRepo, TaxProfileRepo } from '../src/invoicing/profile.js';
import { InvoiceService } from '../src/invoicing/service.js';
import { ReminderWorker } from '../src/notify/reminders.js';
import type { EmailSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5', omar: '00000000-0000-4000-8000-0000000000a6' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const profile = { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01' };
const at = (d: string) => new Date(`${d}T05:00:00Z`); // 10:30 IST on that day

class Whats implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  next: SendResult[] = [];
  async sendTemplate(to: string, template: string, params: string[]) {
    const r = this.next.shift();
    if (r && !r.ok) return r;
    this.sent.push({ to, template, params });
    return { ok: true as const, id: 'w' };
  }
}
class Mail implements EmailSender {
  sent: { to: string; subject: string; body: string }[] = [];
  next: SendResult[] = [];
  async send(to: string, subject: string, body: string) {
    const r = this.next.shift();
    if (r && !r.ok) return r;
    this.sent.push({ to, subject, body });
    return { ok: true as const, id: 'm' };
  }
}

async function setup(opts: { consent?: boolean } = {}) {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01'), ('${U.omar}', '+919820000006', 'Omar', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY'), ('${WB}', '${U.omar}', 'ROLE_CREW');
    ${opts.consent === false ? '' : `INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${U.meera}', 'CLIENT_PAYMENT_REMINDERS', 'v1', 'en', 'GRANTED');`}
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const profiles = new TaxProfileRepo(db, new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const tok: Record<string, string> = {};
  for (const [k, id] of Object.entries(U)) tok[k] = (await tokens.issue(id, NOW)).accessToken;
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    finance: { finance: new FinanceRepo(db, store), tokens, now: () => NOW },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, store, profiles, () => new Date(NOW)), tokens, now: () => NOW },
  });
  const call = (as: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${tok[as]}` } });
  const wa = new Whats();
  const mail = new Mail();
  const worker = new ReminderWorker(db, wa, mail, { baseDelayMs: 60_000 });
  return { pg, call, wa, mail, worker };
}
type T = Awaited<ReturnType<typeof setup>>;

/** A ₹1,25,000 + 18% GST invoice (₹1,47,500, due 14 Jan 2027, MSME) to a client reachable on WhatsApp and email. */
async function invoiced(t: T, client: Record<string, unknown> = { phone: '98200 01234', email: 'accounts@percept.example' }) {
  await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
  const cr = await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Percept Live', gstin: g('27', 'AAACB8921K'), ...client });
  if (cr.statusCode !== 201) throw new Error(cr.body);
  const c = cr.json().client.id as string;
  const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 12_500_000 })).json().gig.id as string;
  await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
  const inv = (await t.call('meera', 'POST', `/gigs/${gig}/invoices`, { kind: 'FULL', invoiceDate: '2026-11-30', agreedCreditDays: 45, expenseIds: [] })).json().invoice;
  return { client: c, gig, inv };
}
const statuses = async (t: T) => (await t.pg.query<{ step: string; status: string; skip_reason: string | null }>(`SELECT step, status, skip_reason FROM payment_reminders ORDER BY scheduled_for`)).rows;

describe('planning and sending (US-07.13 AC-1)', () => {
  it('plans four reminders once, and sends nothing before the first is due', async () => {
    const t = await setup();
    await invoiced(t);
    expect((await t.worker.runOnce(at('2026-12-01'))).planned).toBe(1);
    expect((await t.worker.runOnce(at('2026-12-02'))).planned).toBe(0);
    expect((await t.pg.query(`SELECT scheduled_for::text AS d FROM payment_reminders ORDER BY scheduled_for`)).rows.map((r: any) => r.d)).toEqual(['2027-01-12', '2027-01-14', '2027-01-21', '2027-02-13']);
    expect(t.wa.sent).toEqual([]);
  });
  it('two days before the due date it sends the WhatsApp Utility template to the client, once', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    expect((await t.worker.runOnce(at('2027-01-12'))).sent).toBe(1);
    expect(t.wa.sent).toEqual([{ to: '+919820001234', template: 'payment_due_v1', params: ['Percept Live', 'INV-2026-27/001', '₹1,47,500', '14 Jan 2027', 'The Kaveri Collective LLP'] }]);
    expect((await t.worker.runOnce(at('2027-01-12'))).sent).toBe(0); // not again the same day
    expect((await statuses(t)).map((s) => s.status)).toEqual(['SENT', 'PENDING', 'PENDING', 'PENDING']);
    expect(t.mail.sent).toEqual([]);
  });
  it('overdue reminders for an MSME supplier use the statutory template, with the days overdue', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    await t.worker.runOnce(at('2027-01-12'));
    await t.worker.runOnce(at('2027-01-14'));
    await t.worker.runOnce(at('2027-01-21'));
    expect(t.wa.sent.map((s) => s.template)).toEqual(['payment_due_v1', 'payment_due_v1', 'payment_overdue_msme_v1']);
    expect(t.wa.sent[2]!.params[3]).toBe('7');
  });
  it('after a long outage only the newest due reminder is sent, not a burst', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    const r = await t.worker.runOnce(at('2027-01-21'));
    expect(r).toMatchObject({ sent: 1, skipped: 2 });
    expect(t.wa.sent.map((s) => s.template)).toEqual(['payment_overdue_msme_v1']);
    expect((await statuses(t)).map((s) => s.skip_reason)).toEqual(['MISSED', 'MISSED', null, null]);
  });
  it('a part payment lowers the amount quoted in the next reminder', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await t.call('meera', 'POST', `/invoices/${h.inv.id}/payments`, { creditPaise: 5_000_000, receivedOn: '2026-12-20' });
    await t.worker.runOnce(at('2026-12-21'));
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent[0]!.params[2]).toBe('₹97,500');
  });
  it('an invoice issued after some dates have passed skips them and says why', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2027-01-14'));
    expect((await statuses(t)).map((s) => `${s.step}:${s.status}:${s.skip_reason}`)).toEqual(['DUE_MINUS_2:SKIPPED:BEFORE_PLANNING', 'DUE:SENT:null', 'OVERDUE_7:PENDING:null', 'OVERDUE_30:PENDING:null']);
  });
});

describe('stopping on payment (US-07.13 AC-3)', () => {
  it('paying the invoice cancels everything queued, in the database itself', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    await t.call('meera', 'POST', `/invoices/${h.inv.id}/payments`, { creditPaise: 14_750_000, receivedOn: '2027-01-05' });
    expect((await statuses(t)).map((s) => s.status)).toEqual(['CANCELLED', 'CANCELLED', 'CANCELLED', 'CANCELLED']);
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
  });
  it('a full credit note (invoice cancelled) stops them too', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    await t.call('meera', 'POST', `/invoices/${h.inv.id}/credit-note`, { reason: 'Gig cancelled' });
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
    expect((await statuses(t)).every((s) => s.status === 'CANCELLED')).toBe(true);
  });
  it('even if the status change is made behind the app’s back, a stale pending row is not sent', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    await t.pg.exec(`ALTER TABLE payment_reminders DISABLE TRIGGER USER`);
    await t.pg.exec(`UPDATE invoices SET status = 'PAID'`);
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
  });
});

describe('pausing and consent (US-07.13 AC-5, DPDP)', () => {
  it('a paused invoice sends nothing; resumed in time it sends; resumed late it does not release old reminders', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    expect((await t.call('meera', 'PUT', `/invoices/${h.inv.id}/reminders`, { enabled: false })).statusCode).toBe(204);
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
    expect((await t.call('meera', 'PUT', `/invoices/${h.inv.id}/reminders`, { enabled: true })).statusCode).toBe(204);
    await t.worker.runOnce(at('2027-01-13')); // still within 2 days of the due −2 date
    expect(t.wa.sent).toHaveLength(1);
    // pause again over the due date and the +7 date, resume 6 days late
    await t.call('meera', 'PUT', `/invoices/${h.inv.id}/reminders`, { enabled: false });
    await t.worker.runOnce(at('2027-01-14'));
    await t.worker.runOnce(at('2027-01-21'));
    await t.call('meera', 'PUT', `/invoices/${h.inv.id}/reminders`, { enabled: true });
    await t.worker.runOnce(at('2027-01-27'));
    expect(t.wa.sent).toHaveLength(1);
    expect((await statuses(t)).map((s) => s.skip_reason)).toEqual([null, 'MISSED', 'MISSED', null]);
  });
  it('pausing a client pauses every invoice to them, and resuming restores it', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    expect((await t.call('meera', 'PUT', `/workspaces/${WB}/clients/${h.client}/reminders`, { paused: true })).statusCode).toBe(204);
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
    expect((await t.call('meera', 'GET', `/invoices/${h.inv.id}/reminders`)).json()).toMatchObject({ enabled: true, clientPaused: true });
    await t.call('meera', 'PUT', `/workspaces/${WB}/clients/${h.client}/reminders`, { paused: false });
    await t.worker.runOnce(at('2027-01-13'));
    expect(t.wa.sent).toHaveLength(1);
  });
  it('without the artist’s consent to message clients, nothing is sent', async () => {
    const t = await setup({ consent: false });
    const h = await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
    expect((await t.call('meera', 'GET', `/invoices/${h.inv.id}/reminders`)).json().consented).toBe(false);
    await t.pg.exec(`INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${U.meera}', 'CLIENT_PAYMENT_REMINDERS', 'v1', 'en', 'GRANTED')`);
    await t.worker.runOnce(at('2027-01-13'));
    expect(t.wa.sent).toHaveLength(1);
  });
  it('withdrawing consent stops further reminders at once', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    await t.pg.exec(`INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${U.meera}', 'CLIENT_PAYMENT_REMINDERS', 'v1', 'en', 'WITHDRAWN')`);
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
  });
  it('only managers can switch reminders; crew and the accountant cannot', async () => {
    const t = await setup();
    const h = await invoiced(t);
    expect((await t.call('ca', 'PUT', `/invoices/${h.inv.id}/reminders`, { enabled: false })).statusCode).toBe(403);
    expect((await t.call('rohan', 'PUT', `/invoices/${h.inv.id}/reminders`, { enabled: false })).statusCode).toBe(404);
    expect((await t.call('ca', 'PUT', `/workspaces/${WB}/clients/${h.client}/reminders`, { paused: true })).statusCode).toBe(403);
    expect((await t.call('rohan', 'PUT', `/workspaces/${WB}/clients/${h.client}/reminders`, { paused: true })).statusCode).toBe(403);
  });
});

describe('delivery, retries and channels', () => {
  it('a client with only an email gets an email, with the statutory paragraph when overdue', async () => {
    const t = await setup();
    await invoiced(t, { email: 'accounts@percept.example' });
    await t.worker.runOnce(at('2026-12-01'));
    await t.worker.runOnce(at('2027-01-21'));
    expect(t.wa.sent).toEqual([]);
    expect(t.mail.sent).toHaveLength(1);
    expect(t.mail.sent[0]).toMatchObject({ to: 'accounts@percept.example', subject: 'Invoice INV-2026-27/001 is 7 days past its due date' });
    expect(t.mail.sent[0]!.body).toMatch(/section 43B\(h\)/);
  });
  it('a temporary WhatsApp failure is retried with a growing delay, then succeeds', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    t.wa.next = [{ ok: false, permanent: false, error: 'HTTP 503' }];
    expect((await t.worker.runOnce(at('2027-01-12'))).retrying).toBe(1);
    expect((await t.worker.runOnce(at('2027-01-12'))).sent).toBe(0); // backing off
    const later = new Date(at('2027-01-12').getTime() + 61_000);
    expect((await t.worker.runOnce(later)).sent).toBe(1);
    expect(t.wa.sent).toHaveLength(1);
  });
  it('a number WhatsApp rejects falls back to email', async () => {
    const t = await setup();
    await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    t.wa.next = [{ ok: false, permanent: true, error: 'not on WhatsApp' }];
    await t.worker.runOnce(at('2027-01-12'));
    await t.worker.runOnce(at('2027-01-12'));
    expect(t.wa.sent).toEqual([]);
    expect(t.mail.sent).toHaveLength(1);
    expect((await t.pg.query<{ channel: string; status: string }>(`SELECT channel, status FROM payment_reminders WHERE status = 'SENT'`)).rows).toEqual([{ channel: 'EMAIL', status: 'SENT' }]);
  });
  it('when every channel fails, it is recorded as failed with the reason, and shown on the timeline', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    t.wa.next = [{ ok: false, permanent: true, error: 'not on WhatsApp' }];
    t.mail.next = [{ ok: false, permanent: true, error: 'mailbox full' }];
    await t.worker.runOnce(at('2027-01-12'));
    await t.worker.runOnce(at('2027-01-12'));
    const tl = (await t.call('meera', 'GET', `/invoices/${h.inv.id}/reminders`)).json().timeline;
    expect(tl[0]).toMatchObject({ step: 'DUE_MINUS_2', status: 'FAILED', note: 'Could not be delivered: mailbox full' });
  });
  it('a client with no contact details is skipped, and the app can tell the artist why', async () => {
    const t = await setup();
    const h = await invoiced(t, {});
    await t.worker.runOnce(at('2026-12-01'));
    await t.worker.runOnce(at('2027-01-12'));
    const s = (await t.call('meera', 'GET', `/invoices/${h.inv.id}/reminders`)).json();
    expect(s.reachable).toBe(false);
    expect(s.timeline[0]).toMatchObject({ status: 'SKIPPED', note: 'Not sent — the client has no mobile number or email' });
  });
});

describe('timeline (US-07.13 AC-4)', () => {
  it('lists each step with its date, channel, status and when it was sent; the accountant may read it, crew may not', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await t.worker.runOnce(at('2026-12-01'));
    await t.worker.runOnce(at('2027-01-12'));
    const s = (await t.call('ca', 'GET', `/invoices/${h.inv.id}/reminders`)).json();
    expect(s).toMatchObject({ enabled: true, clientPaused: false, consented: true, reachable: true });
    expect(s.timeline.map((x: any) => [x.label, x.scheduledFor, x.status, x.channel])).toEqual([
      ['2 days before the due date', '2027-01-12', 'SENT', 'WHATSAPP'],
      ['On the due date', '2027-01-14', 'PENDING', null],
      ['7 days overdue', '2027-01-21', 'PENDING', null],
      ['30 days overdue', '2027-02-13', 'PENDING', null],
    ]);
    expect(s.timeline[0].sentAt).not.toBeNull();
    expect((await t.call('rohan', 'GET', `/invoices/${h.inv.id}/reminders`)).statusCode).toBe(404);
  });
});

describe('client contact details', () => {
  it('a mobile number is stored in E.164 and an email must look like one', async () => {
    const t = await setup();
    const ok = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'A', phone: '098200 01234', email: ' a@b.example ' })).json().client;
    expect(ok).toMatchObject({ phone: '+919820001234', email: 'a@b.example', remindersPaused: false });
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'B', phone: '12345' })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'C', email: 'nope' })).statusCode).toBe(400);
  });
});
