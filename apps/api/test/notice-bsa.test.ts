import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { unzipSync, strFromU8 } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { MemoryEvidenceRepo, MemoryEvidenceStore, sha256Hex } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { SecretBox } from '../src/crypto/secretbox.js';
import { FinanceRepo } from '../src/finance/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { ClientRepo, TaxProfileRepo } from '../src/invoicing/profile.js';
import { InvoiceService } from '../src/invoicing/service.js';
import type { EmailAttachment, EmailSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const WOTHER = '00000000-0000-4000-8000-0000000000b9';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const CERT = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('Udyam certificate '.repeat(10))]);
const profile = { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01', upiVpa: 'kaveri@okhdfcbank' };
const day = (d: string) => Date.parse(`${d}T05:00:00Z`);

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
class Whats implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  async sendTemplate(to: string, template: string, params: string[]) { this.sent.push({ to, template, params }); return { ok: true as const, id: 'w' }; }
}

async function setup(opts: { consent?: boolean; senders?: boolean } = {}) {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}'), ('${WOTHER}', 'SOLO', 'Someone Else', '${U.rohan}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY'), ('${WOTHER}', '${U.rohan}', 'ROLE_SOLO');
    INSERT INTO evidence_artifacts (artifact_id, workspace_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes) VALUES ('00000000-0000-4000-8000-0000000000e1', '${WOTHER}', 'APP', 'other/x', '${'b'.repeat(64)}', 'image/png', 1);
    ${opts.consent === false ? '' : `INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${U.meera}', 'CLIENT_PAYMENT_REMINDERS', 'v1', 'en', 'GRANTED');`}
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const mail = new Mail();
  const wa = new Whats();
  const profiles = new TaxProfileRepo(db, new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    finance: { finance: new FinanceRepo(db, store), tokens, now: () => NOW },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, store, profiles, () => new Date(clock.t)), tokens, now: () => clock.t, ...(opts.senders === false ? {} : { notify: { email: mail, whatsapp: wa } }) },
  });
  const call = async (as: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const token = (await tokens.issue(U[as as keyof typeof U], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}`, ...headers } });
  };
  return { pg, call, clock, store, mail, wa };
}
type T = Awaited<ReturnType<typeof setup>>;

/** ₹1,47,500 invoice of 30 Nov 2026, 45 days credit, due 14 Jan 2027. */
async function invoiced(t: T, client: Record<string, unknown> = { email: 'accounts@percept.example', phone: '98200 01234' }) {
  await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
  const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Percept Live', address: 'Lower Parel, Mumbai', gstin: g('27', 'AAACB8921K'), ...client })).json().client.id as string;
  const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 12_500_000 })).json().gig.id as string;
  await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
  return (await t.call('meera', 'POST', `/gigs/${gig}/invoices`, { kind: 'FULL', invoiceDate: '2026-11-30', agreedCreditDays: 45, expenseIds: [] })).json().invoice as { id: string; number: string };
}
const confirmed = { channel: 'EMAIL', confirm: true };

describe('gentle s.43B(h) notice (US-08.09)', () => {
  it('is offered only once the invoice has passed the MSME limit', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-01-10');
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}/notice`)).json()).toMatchObject({ eligible: { ok: false, reason: 'The invoice is not yet due' }, draft: null });
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed)).json().message).toMatch(/not yet due/);
    t.clock.t = day('2027-02-20');
    const s = (await t.call('meera', 'GET', `/invoices/${inv.id}/notice`)).json();
    expect(s.eligible).toEqual({ ok: true });
    expect(s.draft.subject).toBe('Gentle reminder: invoice INV-2026-27/001 (₹1,47,500) is overdue');
    expect(s.draft.body).toContain('section 43B(h)');
    expect(s.draft.body).toContain('37 days overdue');
    expect(s.draft.body).toContain('Payment details are on the attached invoice.'); // over the ₹1 lakh UPI cap, so bank transfer details, no UPI link
    expect(s.channels).toEqual({ email: 'accounts@percept.example', whatsapp: '+919820001234' });
    expect(s.consented).toBe(true);
  });
  it('sends only after confirmation, attaches the invoice, and logs and hashes exactly what went out', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-02-20');
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, { channel: 'EMAIL' })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, { channel: 'EMAIL', confirm: false })).statusCode).toBe(400);
    expect(t.mail.sent).toEqual([]);
    const edited = 'Dear Percept team,\n\nCould you please look at invoice INV-2026-27/001? Thank you.';
    const r = await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, { ...confirmed, subject: 'A quick nudge', body: edited });
    expect(r.statusCode).toBe(201);
    expect(t.mail.sent).toHaveLength(1);
    expect(t.mail.sent[0]).toMatchObject({ to: 'accounts@percept.example', subject: 'A quick nudge', body: edited });
    expect(t.mail.sent[0]!.attachments[0]).toMatchObject({ name: 'INV-2026-27_001.pdf', contentType: 'application/pdf' });
    const stored = `Subject: A quick nudge\n\n${edited}\n`;
    expect(r.json().sha256).toBe(sha256Hex(new TextEncoder().encode(stored)));
    const key = `notices/${WB}/${inv.id}/${r.json().sha256}.txt`;
    expect(strFromU8(await t.store.get(key))).toBe(stored);
    const row = (await t.pg.query<{ status: string; recipient: string; artifact_id: string }>(`SELECT status, recipient, artifact_id FROM invoice_notices`)).rows;
    expect(row).toMatchObject([{ status: 'SENT', recipient: 'accounts@percept.example' }]);
    expect((await t.pg.query(`SELECT 1 FROM evidence_artifacts WHERE artifact_id = '${row[0]!.artifact_id}' AND sender_meta->>'kind' = 'NOTICE_43BH' AND sha256_hex = '${r.json().sha256}'`)).rows).toHaveLength(1);
    expect((await t.call('ca', 'GET', `/invoices/${inv.id}/notice`)).statusCode).toBe(403);
    const s = (await t.call('meera', 'GET', `/invoices/${inv.id}/notice`)).json();
    expect(s.history).toHaveLength(1);
    expect(s.history[0]).toMatchObject({ channel: 'EMAIL', status: 'SENT', sha256: r.json().sha256 });
    expect(s.nextAllowedOn).toBe('2027-02-27');
  });
  it('waits a week before the next one', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-02-20');
    await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed);
    const again = await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed);
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toMatch(/can send another on 27 Feb 2027/);
    t.clock.t = day('2027-02-28');
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed)).statusCode).toBe(201);
    expect(t.mail.sent).toHaveLength(2);
  });
  it('WhatsApp goes as the approved template with fixed wording', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-02-20');
    const r = await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, { channel: 'WHATSAPP', confirm: true, body: 'ignored edit' });
    expect(r.statusCode).toBe(201);
    expect(t.wa.sent).toEqual([{ to: '+919820001234', template: 'msme_gentle_notice_v1', params: ['Percept Live', 'INV-2026-27/001', '₹1,47,500', '37', 'The Kaveri Collective LLP'] }]);
    const logged = (await t.pg.query<{ body: string; subject: string | null }>(`SELECT body, subject FROM invoice_notices`)).rows[0]!;
    expect(logged.subject).toBeNull();
    expect(logged.body).toContain('section 43B(h)');
    expect(logged.body).not.toContain('ignored edit');
  });
  it('a failed delivery is logged as failed, says so, and can be retried at once', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-02-20');
    t.mail.next.push({ ok: false, permanent: false, error: 'mailbox full' });
    const r = await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed);
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/could not be delivered/);
    expect((await t.pg.query(`SELECT status, error FROM invoice_notices`)).rows).toEqual([{ status: 'FAILED', error: 'mailbox full' }]);
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed)).statusCode).toBe(201);
  });
  it('needs the consent, a way to reach the client, and a manager', async () => {
    const noConsent = await setup({ consent: false });
    const a = await invoiced(noConsent);
    noConsent.clock.t = day('2027-02-20');
    expect((await noConsent.call('meera', 'POST', `/invoices/${a.id}/notice`, confirmed)).json().message).toMatch(/Allow messages to your clients/);
    const t = await setup();
    const inv = await invoiced(t, {});
    t.clock.t = day('2027-02-20');
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed)).json().message).toMatch(/no email address/);
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, { channel: 'WHATSAPP', confirm: true })).json().message).toMatch(/no WhatsApp number/);
    expect((await t.call('rohan', 'POST', `/invoices/${inv.id}/notice`, confirmed)).statusCode).toBe(404); // crew cannot see invoices at all
    expect((await t.call('rohan', 'GET', `/invoices/${inv.id}/notice`)).statusCode).toBe(404);
    const off = await setup({ senders: false });
    const b = await invoiced(off);
    off.clock.t = day('2027-02-20');
    expect((await off.call('meera', 'POST', `/invoices/${b.id}/notice`, confirmed)).json().message).toMatch(/not set up/);
  });
  it('the log can never be changed, and the sent notice shows up in the ODR delivery proof', async () => {
    const t = await setup();
    const inv = await invoiced(t);
    t.clock.t = day('2027-02-20');
    await t.call('meera', 'POST', `/invoices/${inv.id}/notice`, confirmed);
    await expect(t.pg.query(`DELETE FROM invoice_notices`)).rejects.toThrow();
    await t.call('meera', 'PUT', `/workspaces/${WB}/udyam-certificate`, CERT, { 'content-type': 'application/pdf' });
    const zip = await t.call('meera', 'POST', `/invoices/${inv.id}/odr`, {});
    expect(zip.statusCode).toBe(200);
    const files = unzipSync(new Uint8Array(zip.rawPayload));
    expect(strFromU8(files['03_Delivery_Proof.csv']!)).toContain('Gentle s.43B(h) payment notice with the invoice');
  });
});

/** Issue an invoice and attach the Udyam certificate: two real artifacts in the vault. */
async function vault(t: T) {
  const inv = await invoiced(t);
  await t.call('meera', 'PUT', `/workspaces/${WB}/udyam-certificate`, CERT, { 'content-type': 'application/pdf' });
  const list = (await t.call('meera', 'GET', `/workspaces/${WB}/evidence`)).json().items as { id: string; kind: string; sha256: string }[];
  return { inv, list };
}

describe('BSA s.63(4)(c) bundle (US-09.04)', () => {
  it('lists the vault for managers only', async () => {
    const t = await setup();
    const { list } = await vault(t);
    expect(list.map((x) => x.kind).sort()).toEqual(['INVOICE_PDF', 'UDYAM_CERTIFICATE']);
    expect(list.every((x) => /^[0-9a-f]{64}$/.test(x.sha256))).toBe(true);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/evidence`)).statusCode).toBe(403);
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/evidence`)).statusCode).toBe(403);
  });
  it('filters the ledger and shows India time, write-once status and the last check', async () => {
    const t = await setup();
    const { list } = await vault(t);
    const all = (await t.call('meera', 'GET', `/workspaces/${WB}/evidence`)).json().items as { receivedAtIst: string; worm: boolean; lastCheck: string | null }[];
    expect(all[0]!.receivedAtIst).toMatch(/IST$/);
    expect(all.every((x) => x.worm && x.lastCheck === null)).toBe(true);
    const one = (await t.call('meera', 'GET', `/workspaces/${WB}/evidence?channel=APP`)).json().items as unknown[];
    expect(one.length).toBeGreaterThan(0);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/evidence?channel=EMAIL`)).json().items).toEqual([]);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/evidence?from=2030-01-01`)).json().items).toEqual([]);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/evidence?to=2020-01-01`)).json().items).toEqual([]);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/evidence?gigId=00000000-0000-4000-8000-000000000999`)).json().items).toEqual([]);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/evidence?from=yesterday`)).statusCode).toBe(400);
    expect(list.length).toBe(all.length);
  });
  it('verifies a stored file by re-hashing it, and records a P1 incident when it no longer matches', async () => {
    const t = await setup();
    const { list } = await vault(t);
    const cert = list.find((x) => x.kind === 'UDYAM_CERTIFICATE')!;
    const ok = await t.call('meera', 'POST', `/workspaces/${WB}/evidence/${cert.id}/verify`, {});
    expect(ok.json()).toMatchObject({ result: 'MATCH', expected: cert.sha256, actual: cert.sha256, incident: false });
    t.store.objects.set(`udyam/${WB}/${cert.sha256}.pdf`, Buffer.from('%PDF-1.4\ntampered'));
    const bad = await t.call('meera', 'POST', `/workspaces/${WB}/evidence/${cert.id}/verify`, {});
    expect(bad.json()).toMatchObject({ result: 'MISMATCH', incident: true });
    t.store.objects.delete(`udyam/${WB}/${cert.sha256}.pdf`);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/evidence/${cert.id}/verify`, {})).json().result).toBe('UNREADABLE');
    const rows = (await t.pg.query<{ result: string; severity: string | null }>(`SELECT result, severity FROM evidence_checks ORDER BY seq`)).rows;
    expect(rows.map((r) => r.result)).toEqual(['MATCH', 'MISMATCH', 'UNREADABLE']);
    expect(rows.map((r) => r.severity)).toEqual([null, 'P1', 'P1']);
    const shown = (await t.call('meera', 'GET', `/workspaces/${WB}/evidence`)).json().items as { id: string; lastCheck: string }[];
    expect(shown.find((x) => x.id === cert.id)!.lastCheck).toBe('UNREADABLE');
    expect((await t.call('rohan', 'POST', `/workspaces/${WB}/evidence/${cert.id}/verify`, {})).statusCode).toBe(403);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/evidence/00000000-0000-4000-8000-000000000999/verify`, {})).statusCode).toBe(404);
  });
  it('builds a ZIP of raw files, a manifest and a certificate with Part A filled and Part B blank, then logs its hash', async () => {
    const t = await setup();
    const { list } = await vault(t);
    const r = await t.call('meera', 'POST', `/workspaces/${WB}/bsa-bundle`, { artifactIds: list.map((x) => x.id) });
    expect(r.statusCode).toBe(200);
    const zip = new Uint8Array(r.rawPayload);
    expect(r.headers['x-bundle-sha256']).toBe(sha256Hex(zip));
    expect(r.headers['content-disposition']).toContain('BSA_63-4-c_Bundle_2026-12-01.zip');
    const files = unzipSync(zip);
    const payloads = Object.keys(files).filter((k) => k.startsWith('payloads/'));
    expect(payloads).toHaveLength(2);
    expect(Object.keys(files).filter((k) => !k.startsWith('payloads/')).sort()).toEqual(['00_README.txt', 'Certificate_s63_4_c.pdf', 'MANIFEST.csv', 'MANIFEST.json', 'MANIFEST_SHA256.txt']);
    const man = JSON.parse(strFromU8(files['MANIFEST.json']!));
    expect(man.algorithm).toBe('SHA-256');
    for (const a of man.artifacts) {
      expect(sha256Hex(files[a.file]!)).toBe(a.sha256); // every payload is byte-for-byte what was stored
      expect(list.find((x) => x.id === a.id)!.sha256).toBe(a.sha256);
    }
    expect(strFromU8(files['MANIFEST.csv']!).trim().split('\n')).toHaveLength(3);
    expect(strFromU8(files['MANIFEST_SHA256.txt']!)).toContain(`${sha256Hex(files['MANIFEST.csv']!)}  MANIFEST.csv`);
    const cert = await PDFDocument.load(files['Certificate_s63_4_c.pdf']!);
    expect(cert.getPageCount()).toBeGreaterThanOrEqual(2);
    expect(strFromU8(files['00_README.txt']!)).toMatch(/Part B must be reviewed and signed by a practising advocate/);
    const logged = (await t.pg.query<{ zip_sha256: string; ids: string[] }>(`SELECT zip_sha256, artifact_ids AS ids FROM bsa_bundles`)).rows;
    expect(logged).toHaveLength(1);
    expect(logged[0]!.zip_sha256).toBe(sha256Hex(zip));
    expect([...logged[0]!.ids].sort()).toEqual(list.map((x) => x.id).sort());
    expect((await t.pg.query(`SELECT 1 FROM evidence_artifacts WHERE sender_meta->>'kind' = 'BSA_BUNDLE' AND sha256_hex = '${sha256Hex(zip)}'`)).rows).toHaveLength(1);
    await expect(t.pg.query(`DELETE FROM bsa_bundles`)).rejects.toThrow();
  });
  it('gives the same bundle again for the same selection on the same day', async () => {
    const t = await setup();
    const { list } = await vault(t);
    const ids = list.map((x) => x.id);
    const a = await t.call('meera', 'POST', `/workspaces/${WB}/bsa-bundle`, { artifactIds: ids });
    const b = await t.call('meera', 'POST', `/workspaces/${WB}/bsa-bundle`, { artifactIds: ids });
    expect(b.headers['x-bundle-sha256']).toBe(a.headers['x-bundle-sha256']);
    expect((await t.pg.query(`SELECT 1 FROM bsa_bundles`)).rows).toHaveLength(2);
    expect((await t.pg.query(`SELECT 1 FROM evidence_artifacts WHERE sender_meta->>'kind' = 'BSA_BUNDLE'`)).rows).toHaveLength(1);
  });
  it('refuses to bundle a file that no longer matches its recorded hash', async () => {
    const t = await setup();
    const { list } = await vault(t);
    const cert = list.find((x) => x.kind === 'UDYAM_CERTIFICATE')!;
    t.store.objects.set(`udyam/${WB}/${cert.sha256}.pdf`, Buffer.from('%PDF-1.4\ntampered'));
    const r = await t.call('meera', 'POST', `/workspaces/${WB}/bsa-bundle`, { artifactIds: list.map((x) => x.id) });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/no longer matches its recorded SHA-256/);
    expect((await t.pg.query(`SELECT 1 FROM bsa_bundles`)).rows).toHaveLength(0);
  });
  it('checks the selection and who is asking', async () => {
    const t = await setup();
    const { list } = await vault(t);
    const post = (as: string, ids: unknown) => t.call(as, 'POST', `/workspaces/${WB}/bsa-bundle`, { artifactIds: ids });
    expect((await post('meera', [])).statusCode).toBe(400);
    expect((await post('meera', ['not-a-uuid'])).statusCode).toBe(400);
    expect((await post('meera', Array.from({ length: 51 }, () => list[0]!.id))).statusCode).toBe(400);
    expect((await post('meera', ['00000000-0000-4000-8000-0000000000e1'])).statusCode).toBe(404); // someone else's artifact
    expect((await post('meera', ['00000000-0000-4000-8000-0000000000ff'])).statusCode).toBe(404);
    expect((await post('rohan', [list[0]!.id])).statusCode).toBe(403);
    expect((await post('ca', [list[0]!.id])).statusCode).toBe(403);
  });
});
