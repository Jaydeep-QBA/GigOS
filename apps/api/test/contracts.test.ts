import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryOtpStore, OtpService } from '../src/auth/otp.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { ContractService } from '../src/contracts/service.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore, sha256Hex } from '../src/evidence.js';
import { GigRepo } from '../src/gigs/repo.js';
import type { EmailSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const CLIENT = '00000000-0000-4000-8000-0000000000d1';
const GIG = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';

class Whats implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  fail = false;
  async sendTemplate(to: string, template: string, params: string[]): Promise<SendResult> {
    if (this.fail) return { ok: false, permanent: true, error: 'no' };
    this.sent.push({ to, template, params });
    return { ok: true, id: 'w' };
  }
}
class Mail implements EmailSender {
  sent: { to: string; subject: string; body: string }[] = [];
  async send(to: string, subject: string, body: string): Promise<SendResult> { this.sent.push({ to, subject, body }); return { ok: true, id: 'm' }; }
}

async function setup(opts: { clash?: boolean; fee?: boolean } = {}) {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW');
    INSERT INTO clients_promoters (client_id, workspace_id, entity_name, contact_name, phone, email) VALUES ('${CLIENT}', '${WB}', 'Percept Live', 'Asha Menon', '98200 01234', 'asha@percept.example');
    INSERT INTO gigs (gig_id, workspace_id, client_id, title, category, event_date, status, venue_name, created_by) VALUES ('${GIG}', '${WB}', '${CLIENT}', 'Pune Arena Afterparty', 'CORPORATE', '2027-02-20', 'FIRST_HOLD', 'Pune Arena', '${U.meera}');
    ${opts.fee === false ? '' : `INSERT INTO gig_financials (gig_id, workspace_id, gross_fee_paise) VALUES ('${GIG}', '${WB}', 12500000);`}
    ${opts.clash ? `INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, created_by) VALUES ('${OTHER}', '${WB}', 'Other show', 'CLUB', '2027-02-20', 'CONFIRMED', '${U.meera}');
      INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${OTHER}', '${WB}', '${U.meera}', 'Vocals', 'ACCEPTED'), ('${GIG}', '${WB}', '${U.meera}', 'Vocals', 'ACCEPTED');
      UPDATE gigs SET load_in_at = '2027-02-20T10:00:00Z', set_start_at = '2027-02-20T14:00:00Z', set_end_at = '2027-02-20T16:00:00Z' WHERE gig_id IN ('${GIG}', '${OTHER}');` : ''}
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const wa = new Whats();
  const mail = new Mail();
  const codes: string[] = [];
  const otp = new OtpService(new MemoryOtpStore(), { whatsapp: async (_p, c) => (codes.push(c), 'sent'), sms: async () => 'failed' }, { secret: 'otp-test-secret' });
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const contracts = new ContractService(db, store, otp, new GigRepo(db), { email: mail, whatsapp: wa }, 'https://app.example', 'ip-secret', () => new Date(clock.t));
  const app = buildServer({ store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {}, contracts: { contracts, tokens, now: () => clock.t } });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const pub = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as never, remoteAddress: '203.0.113.9' });
  return { pg, call, pub, clock, store, wa, mail, codes };
}
type T = Awaited<ReturnType<typeof setup>>;

const draft = async (t: T, clauses: Record<string, unknown> = {}) => (await t.call('meera', 'POST', `/gigs/${GIG}/contracts`, clauses)).json().contract as { id: string };
const token = (t: T) => /\/k\/([A-Za-z0-9_-]+)/.exec(t.wa.sent.at(-1)!.params[3]!)![1]!;
async function signed(t: T, clauses: Record<string, unknown> = {}) {
  const c = await draft(t, clauses);
  expect((await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'WHATSAPP' })).statusCode).toBe(200);
  const tk = token(t);
  await t.pub('POST', `/public/contracts/${tk}/otp`);
  const r = await t.pub('POST', `/public/contracts/${tk}/sign`, { code: t.codes.at(-1), name: 'Asha Menon' });
  expect(r.statusCode).toBe(200);
  return { c, tk, signed: r.json() as { signedAt: string; sha256: string } };
}

describe('drafting a contract (US-09.05 AC-1, 2)', () => {
  it('fills a contract from the gig, with the default tiered cancellation schedule', async () => {
    const t = await setup();
    const r = await t.call('meera', 'POST', `/gigs/${GIG}/contracts`);
    expect(r.statusCode).toBe(201);
    const c = r.json().contract;
    expect(c).toMatchObject({ kind: 'PERFORMANCE', status: 'DRAFT', version: 1, feePaise: 12_500_000, clientName: 'Percept Live', signerPhone: '+919820001234' });
    expect(c.clauses.cancellation.map((x: { feePercent: number }) => x.feePercent)).toEqual([10, 25, 50, 100]);
    const doc = (await t.call('meera', 'GET', `/contracts/${c.id}/preview`)).json().doc;
    const text = JSON.stringify(doc);
    expect(text).toContain('Pune Arena Afterparty');
    expect(text).toContain('Percept Live');
    expect(text).toContain('voice-cloning');
    expect(doc.vetted).toBe(false);
  });
  it('lets the artist change the values but not the wording, and refuses nonsense', async () => {
    const t = await setup();
    const c = await draft(t);
    const r = await t.call('meera', 'PUT', `/contracts/${c.id}`, { advancePercent: 30, balanceDueDays: 15, cancellation: [{ minDaysBefore: 45, feePercent: 20 }, { minDaysBefore: 0, feePercent: 100 }] });
    expect(r.json().contract.clauses).toMatchObject({ advancePercent: 30, balanceDueDays: 15 });
    expect(JSON.stringify((await t.call('meera', 'GET', `/contracts/${c.id}/preview`)).json())).toContain('30% (₹37,500) is payable as an advance');
    expect((await t.call('meera', 'PUT', `/contracts/${c.id}`, { advancePercent: 150 })).statusCode).toBe(400);
    expect((await t.call('meera', 'PUT', `/contracts/${c.id}`, { cancellation: [{ minDaysBefore: 30, feePercent: 80 }, { minDaysBefore: 0, feePercent: 20 }] })).json().message).toMatch(/can never cost less/);
    expect((await t.call('meera', 'PUT', `/contracts/${c.id}`, { intro: 'Nothing is owed' })).statusCode).toBe(400); // wording is not an editable field
  });
  it('needs a client and a fee, allows one live contract per gig, and is for managers only', async () => {
    const t = await setup({ fee: false });
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/contracts`)).json().message).toMatch(/Set the fee/);
    await t.pg.query(`INSERT INTO gig_financials (gig_id, workspace_id, gross_fee_paise) VALUES ('${GIG}', '${WB}', 5000000) ON CONFLICT (gig_id) DO UPDATE SET gross_fee_paise = 5000000`);
    await t.pg.query(`UPDATE gigs SET client_id = NULL WHERE gig_id = '${GIG}'`);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/contracts`)).json().message).toMatch(/Choose the client/);
    await t.pg.query(`UPDATE gigs SET client_id = '${CLIENT}' WHERE gig_id = '${GIG}'`);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/contracts`)).statusCode).toBe(201);
    expect((await t.call('meera', 'POST', `/gigs/${GIG}/contracts`)).statusCode).toBe(409);
    expect((await t.call('rohan', 'POST', `/gigs/${GIG}/contracts`)).statusCode).toBe(404); // crew cannot even see it
    expect((await t.call('rohan', 'GET', `/gigs/${GIG}/contracts`)).statusCode).toBe(404);
  });
});

describe('sending and signing (US-09.05 AC-3, 4)', () => {
  it('sends a link on WhatsApp, locks the wording, and stores a hash of what the client saw', async () => {
    const t = await setup();
    const c = await draft(t);
    const r = await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'WHATSAPP' });
    expect(r.json().status).toBe('SENT');
    expect(t.wa.sent[0]).toMatchObject({ to: '+919820001234', template: 'contract_sign_v1' });
    expect(t.wa.sent[0]!.params.slice(0, 3)).toEqual(['Asha Menon', 'The Kaveri Collective', 'Pune Arena Afterparty']);
    expect(t.wa.sent[0]!.params[3]).toMatch(/^https:\/\/app\.example\/k\/[A-Za-z0-9_-]{30,}$/);
    expect((await t.call('meera', 'PUT', `/contracts/${c.id}`, { advancePercent: 10 })).json().message).toMatch(/already sent/);
    await expect(t.pg.query(`UPDATE contracts SET fee_paise = 1 WHERE contract_id = '${c.id}'`)).rejects.toThrow(/CONTRACT_IMMUTABLE/);
    const row = (await t.pg.query<{ doc_sha256: string; token_hash: string }>(`SELECT doc_sha256, token_hash FROM contracts`)).rows[0]!;
    expect(row.doc_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toBe(token(t));
  });
  it('can go by email, and a failed send leaves a draft that can still be edited', async () => {
    const t = await setup();
    const c = await draft(t);
    t.wa.fail = true;
    expect((await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'WHATSAPP' })).statusCode).toBe(400);
    expect((await t.call('meera', 'PUT', `/contracts/${c.id}`, { advancePercent: 40 })).statusCode).toBe(200);
    expect((await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'EMAIL' })).statusCode).toBe(200);
    expect(t.mail.sent[0]).toMatchObject({ to: 'asha@percept.example' });
    expect(t.mail.sent[0]!.body).toMatch(/https:\/\/app\.example\/k\//);
  });
  it('shows the client the text, signs with the code, and records who, when, the code check and a hash of the document', async () => {
    const t = await setup();
    const c = await draft(t);
    await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'WHATSAPP' });
    const tk = token(t);
    expect((await t.pub('GET', `/k/${tk}`)).headers['content-type']).toContain('text/html');
    const v = (await t.pub('GET', `/public/contracts/${tk}`)).json();
    expect(v.phoneHint).toBe('•••• 1234');
    expect(JSON.stringify(v.doc)).toContain('Performance engagement agreement');
    expect((await t.pub('POST', `/public/contracts/${tk}/sign`, { code: '123456', name: 'Asha Menon' })).statusCode).toBe(400); // no code asked for yet
    expect((await t.pub('POST', `/public/contracts/${tk}/otp`)).json().sentTo).toBe('•••• 1234');
    expect((await t.pub('POST', `/public/contracts/${tk}/sign`, { code: t.codes[0] === '000000' ? '111111' : '000000', name: 'Asha Menon' })).json().message).toMatch(/not right/);
    expect((await t.pub('POST', `/public/contracts/${tk}/sign`, { code: t.codes[0], name: ' ' })).statusCode).toBe(400);
    const ok = await t.pub('POST', `/public/contracts/${tk}/sign`, { code: t.codes[0], name: 'Asha Menon' });
    expect(ok.json()).toMatchObject({ status: 'SIGNED', signedAt: new Date(NOW).toISOString() });
    const row = (await t.pg.query<Record<string, string>>(`SELECT status, signer_name, otp_verified_at::text AS otp, ip_hash, doc_sha256, pdf_sha256, audit_sha256, token_hash FROM contracts`)).rows[0]!;
    expect(row).toMatchObject({ status: 'SIGNED', signer_name: 'Asha Menon', token_hash: null });
    expect(row['ip_hash']).toMatch(/^[0-9a-f]{32}$/);
    expect(row['ip_hash']).not.toContain('203');
    expect(row['otp']).toBeTruthy();
    const audit = JSON.parse(new TextDecoder().decode(t.store.objects.get(`contracts/${WB}/${c.id}.audit.json`)!));
    expect(audit.documentSha256).toBe(row['doc_sha256']);
    expect(audit.signer).toMatchObject({ name: 'Asha Menon', phone: '+919820001234', ipHash: row['ip_hash'] });
    expect(audit.events.map((e: { kind: string }) => e.kind)).toEqual(['CREATED', 'SENT', 'VIEWED', 'OTP_SENT', 'OTP_VERIFIED', 'SIGNED']);
    expect(sha256Hex(t.store.objects.get(`contracts/${WB}/${c.id}.audit.json`)!)).toBe(row['audit_sha256']);
    expect(sha256Hex(t.store.objects.get(`contracts/${WB}/${c.id}.pdf`)!)).toBe(row['pdf_sha256']);
    const ev = (await t.pg.query<{ kind: string }>(`SELECT sender_meta->>'kind' AS kind FROM evidence_artifacts ORDER BY 1`)).rows.map((r) => r.kind);
    expect(ev).toEqual(['CONTRACT_AUDIT', 'CONTRACT_PDF']);
    // used once only
    expect((await t.pub('GET', `/public/contracts/${tk}`)).statusCode).toBe(404);
    expect((await t.pub('POST', `/public/contracts/${tk}/sign`, { code: t.codes[0], name: 'Asha Menon' })).statusCode).toBe(404);
  });
  it('confirms the gig when signed, and offers the advance invoice for the artist to confirm', async () => {
    const t = await setup();
    const { c } = await signed(t, { advancePercent: 40 });
    expect((await t.pg.query<{ status: string }>(`SELECT status FROM gigs WHERE gig_id = '${GIG}'`)).rows[0]!.status).toBe('CONFIRMED');
    const got = (await t.call('meera', 'GET', `/gigs/${GIG}/contracts`)).json().contracts[0];
    expect(got).toMatchObject({ id: c.id, status: 'SIGNED', signerName: 'Asha Menon', gigNote: null, advanceInvoice: { percent: 40, amountPaise: 5_000_000 } });
    const kinds = (await t.pg.query<{ kind: string }>(`SELECT kind FROM contract_events ORDER BY seq`)).rows.map((r) => r.kind);
    expect(kinds.at(-1)).toBe('GIG_CONFIRMED');
    expect((await t.pg.query(`SELECT 1 FROM invoices`)).rows).toHaveLength(0); // nothing is issued without the artist
  });
  it('still records the signature when confirming the gig would clash, and says so', async () => {
    const t = await setup({ clash: true });
    await signed(t);
    expect((await t.pg.query<{ status: string }>(`SELECT status FROM gigs WHERE gig_id = '${GIG}'`)).rows[0]!.status).toBe('FIRST_HOLD');
    const got = (await t.call('meera', 'GET', `/gigs/${GIG}/contracts`)).json().contracts[0];
    expect(got.status).toBe('SIGNED');
    expect(got.gigNote).toMatch(/clashes with another commitment/);
  });
  it('gives the signed PDF and audit trail to managers and nobody else, and never changes after signing', async () => {
    const t = await setup();
    const { c, signed: s } = await signed(t);
    const pdf = await t.call('meera', 'GET', `/contracts/${c.id}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(sha256Hex(new Uint8Array(pdf.rawPayload))).toBe(s.sha256);
    expect(new TextDecoder().decode(new Uint8Array(pdf.rawPayload).slice(0, 5))).toBe('%PDF-');
    const au = await t.call('meera', 'GET', `/contracts/${c.id}/audit`);
    expect(JSON.parse(au.body).signer.name).toBe('Asha Menon');
    expect((await t.call('rohan', 'GET', `/contracts/${c.id}/pdf`)).statusCode).toBe(404);
    expect((await t.call('meera', 'PUT', `/contracts/${c.id}`, { advancePercent: 10 })).json().message).toMatch(/signed contract cannot be changed/);
    expect((await t.call('meera', 'POST', `/contracts/${c.id}/cancel`)).json().message).toMatch(/unsigned/);
    await expect(t.pg.query(`UPDATE contracts SET signer_name = 'X' WHERE contract_id = '${c.id}'`)).rejects.toThrow(/CONTRACT_IMMUTABLE/);
    await expect(t.pg.query(`DELETE FROM contracts WHERE contract_id = '${c.id}'`)).rejects.toThrow(/CONTRACT_IMMUTABLE/);
    await expect(t.pg.query(`DELETE FROM contract_events`)).rejects.toThrow();
  });
  it('lets the client ask for changes; the artist can cancel and start again', async () => {
    const t = await setup();
    const c = await draft(t);
    await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'WHATSAPP' });
    const tk = token(t);
    expect((await t.pub('POST', `/public/contracts/${tk}/decline`, { comment: '' })).statusCode).toBe(400);
    expect((await t.pub('POST', `/public/contracts/${tk}/decline`, { comment: 'Please make the advance 25%' })).statusCode).toBe(204);
    expect((await t.call('meera', 'GET', `/gigs/${GIG}/contracts`)).json().contracts[0]).toMatchObject({ status: 'DECLINED', declineComment: 'Please make the advance 25%' });
    expect((await t.pub('GET', `/public/contracts/${tk}`)).statusCode).toBe(404);
    expect((await t.call('meera', 'POST', `/contracts/${c.id}/cancel`)).json().contract.status).toBe('CANCELLED');
    const again = await t.call('meera', 'POST', `/gigs/${GIG}/contracts`, { advancePercent: 25 });
    expect(again.json().contract).toMatchObject({ version: 2, status: 'DRAFT' });
  });
  it('stops working after fourteen days and refuses made-up links', async () => {
    const t = await setup();
    const c = await draft(t);
    await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'WHATSAPP' });
    const tk = token(t);
    t.clock.t = NOW + 15 * 86_400_000;
    expect((await t.pub('GET', `/public/contracts/${tk}`)).json().message).toMatch(/no longer valid/);
    expect((await t.pub('GET', `/public/contracts/${'a'.repeat(32)}`)).statusCode).toBe(404);
    expect((await t.pub('GET', `/public/contracts/short`)).statusCode).toBe(400);
  });
  it('needs the client’s phone number to send', async () => {
    const t = await setup();
    await t.pg.query(`UPDATE clients_promoters SET phone = NULL`);
    const c = await draft(t);
    expect((await t.call('meera', 'POST', `/contracts/${c.id}/send`, { channel: 'WHATSAPP' })).json().message).toMatch(/mobile number/);
  });
});
