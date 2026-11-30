import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { unzipSync } from 'fflate';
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
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const CERT = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('Udyam certificate '.repeat(10))]);
const profile = { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01' };
const day = (d: string) => Date.parse(`${d}T05:00:00Z`);

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const profiles = new TaxProfileRepo(db, new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const app = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    finance: { finance: new FinanceRepo(db, store), tokens, now: () => NOW },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices: new InvoiceService(db, store, profiles, () => new Date(clock.t)), tokens, now: () => clock.t },
  });
  // A fresh token is minted at the test clock on every call, so time travel does not expire the session.
  const call = async (as: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const token = (await tokens.issue(U[as as keyof typeof U], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}`, ...headers } });
  };
  return { pg, call, clock, store };
}
type T = Awaited<ReturnType<typeof setup>>;

/** ₹1,25,000 + 18% GST = ₹1,47,500, invoiced 30 Nov 2026, 45 days credit → due 14 Jan 2027. */
async function invoiced(t: T, opts: { tds?: boolean; profile?: object } = {}) {
  await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, { ...profile, ...opts.profile });
  const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Percept Live', address: 'Lower Parel, Mumbai', gstin: g('27', 'AAACB8921K'), ...(opts.tds ? { tan: 'MUMP12345A' } : {}) })).json().client.id as string;
  const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Pune Arena Afterparty', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 12_500_000 })).json().gig.id as string;
  await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
  const inv = (await t.call('meera', 'POST', `/gigs/${gig}/invoices`, { kind: 'FULL', invoiceDate: '2026-11-30', agreedCreditDays: 45, expenseIds: [] })).json().invoice;
  return { client: c, gig, inv };
}
const upload = (t: T) => t.call('meera', 'PUT', `/workspaces/${WB}/udyam-certificate`, CERT, { 'content-type': 'application/pdf' });

describe('Udyam certificate (US-08.05 AC-3)', () => {
  it('is stored as hashed evidence, as a PDF only, and the profile says it is on file', async () => {
    const t = await setup();
    await invoiced(t);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tax-profile`)).json().profile.udyamCertificate).toBe(false);
    expect((await t.call('meera', 'PUT', `/workspaces/${WB}/udyam-certificate`, Buffer.alloc(200, 7), { 'content-type': 'application/pdf' })).statusCode).toBe(400);
    const r = await upload(t);
    expect(r.statusCode).toBe(201);
    expect(r.json().sha256).toBe(sha256Hex(CERT));
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tax-profile`)).json().profile.udyamCertificate).toBe(true);
    expect((await t.pg.query(`SELECT 1 FROM evidence_artifacts WHERE sender_meta->>'kind' = 'UDYAM_CERTIFICATE' AND sha256_hex = '${sha256Hex(CERT)}'`)).rows).toHaveLength(1);
  });
  it('needs a Udyam number in the tax profile, and only managers can upload', async () => {
    const t = await setup();
    await invoiced(t, { profile: { udyamNumber: undefined, udyamRegDate: undefined } });
    expect((await upload(t)).json().message).toMatch(/Udyam number in the tax profile/);
    expect((await t.call('rohan', 'PUT', `/workspaces/${WB}/udyam-certificate`, CERT, { 'content-type': 'application/pdf' })).statusCode).toBe(403);
    expect((await t.call('ca', 'PUT', `/workspaces/${WB}/udyam-certificate`, CERT, { 'content-type': 'application/pdf' })).statusCode).toBe(403);
  });
});

describe('who can export (US-08.08 AC-4)', () => {
  it('not before the 45-day limit — and the preview says how long is left', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await upload(t);
    t.clock.t = day('2027-01-05');
    const p = (await t.call('meera', 'GET', `/invoices/${h.inv.id}/odr`)).json();
    expect(p.eligibility).toEqual({ ok: false, reason: 'Payment is not yet past the 45-day statutory limit — about 10 more days' });
    expect(p.figures).toBeNull();
    const r = await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {});
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/45-day statutory limit/);
  });
  it('past the limit but without the certificate: blocked until it is uploaded', async () => {
    const t = await setup();
    const h = await invoiced(t);
    t.clock.t = day('2027-03-13');
    expect((await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {})).json().message).toBe('Upload your Udyam certificate first — the portal needs it');
    await upload(t);
    expect((await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {})).statusCode).toBe(200);
  });
  it('blocked when Udyam registration post-dates the invoice', async () => {
    const t = await setup();
    const h = await invoiced(t, { profile: { udyamRegDate: '2026-12-15' } });
    await upload(t);
    t.clock.t = day('2027-03-13');
    const p = (await t.call('meera', 'GET', `/invoices/${h.inv.id}/odr`)).json();
    expect(p.eligibility.ok).toBe(false);
    expect(p.eligibility.reason).toMatch(/Udyam registration is dated after/);
  });
  it('blocked for a buyer outside India, once paid, and for a credit note', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await upload(t);
    t.clock.t = day('2027-03-13');
    await t.pg.exec(`UPDATE clients_promoters SET country_code = 'US'`);
    expect((await t.call('meera', 'GET', `/invoices/${h.inv.id}/odr`)).json().eligibility.reason).toMatch(/only to buyers in India/);
    await t.pg.exec(`UPDATE clients_promoters SET country_code = 'IN'`);
    const cn = (await t.call('meera', 'POST', `/invoices/${h.inv.id}/credit-note`, { reason: 'x', creditTaxablePaise: 100_000 })).json().invoice;
    expect((await t.call('meera', 'GET', `/invoices/${cn.id}/odr`)).json().eligibility.reason).toBe('A credit note cannot be taken to ODR');
    await t.call('meera', 'POST', `/invoices/${h.inv.id}/payments`, { creditPaise: 14_750_000 - 118_000, receivedOn: '2027-03-13' });
    expect((await t.call('meera', 'GET', `/invoices/${h.inv.id}/odr`)).json().eligibility.reason).toBe('Nothing is outstanding on this invoice');
  });
  it('managers only: crew cannot see it and the accountant cannot export', async () => {
    const t = await setup();
    const h = await invoiced(t);
    expect((await t.call('rohan', 'GET', `/invoices/${h.inv.id}/odr`)).statusCode).toBe(404);
    expect((await t.call('ca', 'GET', `/invoices/${h.inv.id}/odr`)).statusCode).toBe(403);
    expect((await t.call('ca', 'POST', `/invoices/${h.inv.id}/odr`, {})).statusCode).toBe(403);
  });
});

describe('preview (US-08.08 AC-2)', () => {
  it('shows the figures, the notice, the file list, and lets the cover text be edited', async () => {
    const t = await setup();
    const h = await invoiced(t);
    await upload(t);
    t.clock.t = day('2027-03-13');
    const p = (await t.call('meera', 'GET', `/invoices/${h.inv.id}/odr`)).json();
    expect(p.eligibility).toEqual({ ok: true });
    expect(p.figures).toMatchObject({ asOf: '2027-03-13', principalPaise: 14_750_000, daysOverdue: 58, annualRateBps: 1725 });
    expect(p.figures.interestPaise).toBeGreaterThan(300_000);
    expect(p.figures.totalPaise).toBe(p.figures.principalPaise + p.figures.interestPaise);
    expect(p.notice.to).toBe('Percept Live, Lower Parel, Mumbai');
    expect(p.notice.subject).toMatch(/sections 15 and 16 of the MSMED Act, 2006/);
    expect(p.files.map((f: { path: string }) => f.path)).toContain('05_Legal_Demand_Notice.pdf');
    const edited = (await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr/preview`, { coverText: 'Kindly clear this at the earliest.' })).json();
    expect(edited.notice.cover).toBe('Kindly clear this at the earliest.');
    expect(edited.notice.details).toEqual(p.notice.details); // the statutory statement and figures cannot be edited
  });
});

describe('export (US-08.08 AC-1, 5, 6)', () => {
  async function ready(t: T) {
    const h = await invoiced(t, { tds: true });
    await upload(t);
    // a part payment with TDS, and two reminders that were sent
    await t.call('meera', 'POST', `/invoices/${h.inv.id}/payments`, { creditPaise: 5_000_000, tdsPaise: 500_000, receivedOn: '2027-01-20', utr: 'UTR900001' });
    await t.pg.exec(`INSERT INTO payment_reminders (invoice_id, workspace_id, step, scheduled_for, status, channel, sent_at) VALUES
      ('${h.inv.id}', '${WB}', 'DUE', '2027-01-14', 'SENT', 'WHATSAPP', '2027-01-14T05:00:00Z'), ('${h.inv.id}', '${WB}', 'OVERDUE_7', '2027-01-21', 'SENT', 'EMAIL', '2027-01-21T05:00:00Z')`);
    t.clock.t = day('2027-03-13');
    return h;
  }

  it('builds the numbered ZIP, with a manifest whose hashes match every file', async () => {
    const t = await setup();
    const h = await ready(t);
    const r = await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {});
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toBe('attachment; filename="ODR_Pack_INV-2026-27_001.zip"');
    const files = unzipSync(new Uint8Array(r.rawPayload));
    expect(Object.keys(files).sort()).toEqual(['00_README.txt', '01_Udyam_Certificate.pdf', '02_Tax_Invoice_INV-2026-27_001.pdf', '03_Delivery_Proof.csv', '04_Sec16_Interest_Calc.csv', '05_Legal_Demand_Notice.pdf', '06_Ledger_Extract.csv', 'MANIFEST_SHA256.txt']);
    const manifest = new TextDecoder().decode(files['MANIFEST_SHA256.txt']).trim().split('\n');
    expect(manifest).toHaveLength(7);
    for (const line of manifest) {
      const [hash, path] = line.split('  ') as [string, string];
      expect(sha256Hex(files[path]!)).toBe(hash);
    }
    expect(Buffer.from(files['01_Udyam_Certificate.pdf']!).equals(CERT)).toBe(true);
    const live = await t.call('meera', 'GET', `/invoices/${h.inv.id}/pdf`);
    expect(Buffer.from(files['02_Tax_Invoice_INV-2026-27_001.pdf']!).equals(live.rawPayload)).toBe(true); // the invoice exactly as issued
  });

  it('the interest sheet, ledger and delivery proof carry the real figures', async () => {
    const t = await setup();
    const h = await ready(t);
    const files = unzipSync(new Uint8Array((await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {})).rawPayload));
    const txt = (n: string) => new TextDecoder().decode(files[n]);
    const outstanding = 14_750_000 - 5_500_000;
    const p = (await t.call('meera', 'GET', `/invoices/${h.inv.id}/odr`)).json();
    expect(p.figures.principalPaise).toBe(outstanding);
    const interest = txt('04_Sec16_Interest_Calc.csv').trim().split('\n');
    expect(interest.at(-1)).toBe(`Total,,,92500.00,${(p.figures.interestPaise / 100).toFixed(2)},${(p.figures.totalPaise / 100).toFixed(2)}`);
    expect(interest.length).toBeGreaterThanOrEqual(3);
    expect(txt('06_Ledger_Extract.csv').trim().split('\n').slice(1)).toEqual([
      '2026-11-30,Invoice,INV-2026-27/001,147500.00,0.00,147500.00',
      '2027-01-20,Payment received,UTR900001,0.00,50000.00,97500.00',
      '2027-01-20,TDS deducted by buyer,UTR900001,0.00,5000.00,92500.00',
    ]);
    const proof = txt('03_Delivery_Proof.csv');
    expect(proof).toContain('Invoice issued,Invoice INV-2026-27/001 issued to Percept Live');
    expect(proof).toMatch(/14 Jan 2027 .*,WhatsApp,Payment reminder: On the due date/);
    expect(proof).toMatch(/21 Jan 2027 .*,Email,Payment reminder: 7 days overdue/);
    expect(txt('00_README.txt')).toMatch(/does not file anything for you/);
  });

  it('the notice is a one-page PDF with the edited cover text', async () => {
    const t = await setup();
    const h = await ready(t);
    const a = unzipSync(new Uint8Array((await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {})).rawPayload));
    const b = unzipSync(new Uint8Array((await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, { coverText: 'Kindly clear this at the earliest.' })).rawPayload));
    const doc = await PDFDocument.load(b['05_Legal_Demand_Notice.pdf']!);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe('Payment notice INV-2026-27/001');
    expect(sha256Hex(a['05_Legal_Demand_Notice.pdf']!)).not.toBe(sha256Hex(b['05_Legal_Demand_Notice.pdf']!));
  });

  it('logs every export with the ZIP’s SHA-256 and stores the ZIP as evidence; the same day gives the same ZIP', async () => {
    const t = await setup();
    const h = await ready(t);
    const one = await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {});
    const two = await t.call('meera', 'POST', `/invoices/${h.inv.id}/odr`, {});
    expect(one.headers['x-pack-sha256']).toBe(sha256Hex(new Uint8Array(one.rawPayload)));
    expect(two.headers['x-pack-sha256']).toBe(one.headers['x-pack-sha256']);
    const log = await t.pg.query<{ zip_sha256: string; principal_paise: string; as_of: string }>(`SELECT zip_sha256, principal_paise::text, as_of::text FROM odr_exports ORDER BY created_at`);
    expect(log.rows).toHaveLength(2);
    expect(log.rows[0]).toMatchObject({ zip_sha256: one.headers['x-pack-sha256'], principal_paise: '9250000' });
    expect((await t.pg.query(`SELECT 1 FROM evidence_artifacts WHERE sender_meta->>'kind' = 'ODR_PACK' AND sha256_hex = '${one.headers['x-pack-sha256']}'`)).rows.length).toBeGreaterThanOrEqual(1);
    await expect(t.pg.exec(`UPDATE odr_exports SET principal_paise = 1`)).rejects.toThrow(/APPEND_ONLY/);
    const p = (await t.call('meera', 'GET', `/invoices/${h.inv.id}/odr`)).json();
    expect(p.exports).toHaveLength(2);
    expect(p.exports[0]).toMatchObject({ sha256: one.headers['x-pack-sha256'], asOf: '2027-03-13' });
  });
});
