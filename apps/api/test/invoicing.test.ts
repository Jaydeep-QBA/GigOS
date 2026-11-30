import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PDFDocument } from 'pdf-lib';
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
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5', outsider: '00000000-0000-4000-8000-0000000000a9' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const MY_GSTIN = g('29', 'AABCM4120F');
const CLIENT_GSTIN = g('27', 'AAACB8921K');
const PDF_BYTES = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(80, 3)]);

const profile = {
  legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru, Karnataka', stateCode: '29', gstStatus: 'REGULAR', gstin: MY_GSTIN, pan: 'AABCM4120F',
  udyamNumber: 'UDYAM-KR-03-0148920', udyamRegDate: '2025-06-01', upiVpa: 'kaveri.collective@okicici', bank: { accountName: 'The Kaveri Collective LLP', accountNumber: '50200048192011', ifsc: 'HDFC0001204' },
};
const clientBody = { entityName: 'Percept Live / Arena Events Pvt Ltd', address: 'Lower Parel, Mumbai', gstin: CLIENT_GSTIN, tan: 'MUMP12345A' };

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'),
      ('${U.ca}', '+919820000005', 'CA', '1980-01-01'), ('${U.outsider}', '+919820000009', 'Outsider', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const box = new SecretBox('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
  const profiles = new TaxProfileRepo(db, box);
  const invoices = new InvoiceService(db, store, profiles, () => new Date(clock.t));
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const tok: Record<string, string> = {};
  for (const [k, id] of Object.entries(U)) tok[k] = (await tokens.issue(id, NOW)).accessToken;
  const app: FastifyInstance = buildServer({
    store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {},
    gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => NOW },
    finance: { finance: new FinanceRepo(db, store), tokens, now: () => NOW },
    invoicing: { db, store, profiles, clients: new ClientRepo(db), invoices, tokens, now: () => NOW },
  });
  const call = (as: string | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, payload: payload as never, headers: { ...(as ? { authorization: `Bearer ${tok[as]}` } : {}), ...headers } });
  return { pg, db, store, app, call, clock, box };
}
type T = Awaited<ReturnType<typeof setup>>;

/** The prototype's Pune deal, ready to invoice: profile, client, gig, and an approved ₹18,400 pure-agent expense. */
async function ready(t: T, opts: { authorize?: boolean; fee?: number; title?: string; date?: string } = {}) {
  expect((await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile)).statusCode).toBe(204);
  const client = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, clientBody)).json().client.id as string;
  const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: opts.title ?? 'Pune Arena Afterparty', eventDate: opts.date ?? '2026-12-14', cityIata: 'PNQ', stateCode: '27', status: 'CONFIRMED', grossFeePaise: opts.fee ?? 12_500_000 })).json().gig.id as string;
  await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: client });
  const exp = (await t.call('meera', 'POST', `/gigs/${gig}/expenses`, { category: 'FLIGHT', merchant: 'IndiGo', amountPaise: 1_840_000, classification: 'PURE_AGENT_RULE33', clientGstinOnBill: CLIENT_GSTIN })).json().expense.id as string;
  if (opts.authorize !== false) expect((await t.call('meera', 'PUT', `/expenses/${exp}/authorization`, PDF_BYTES, { 'content-type': 'application/pdf' })).statusCode).toBe(201);
  return { client, gig, exp };
}
const full = { kind: 'FULL', invoiceDate: '2026-11-30', agreedCreditDays: 45 };

describe('tax profile (EP-07, NFR-03)', () => {
  it('saves, validates and masks PAN and bank details', async () => {
    const t = await setup();
    const bad = (patch: object) => t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, { ...profile, ...patch });
    expect((await bad({ pan: 'AAAA' })).statusCode).toBe(400);
    expect((await bad({ pan: 'ABCDE1234F' })).json().message).toMatch(/GSTIN does not contain this PAN/);
    expect((await bad({ stateCode: '27' })).json().message).toMatch(/state/);
    expect((await bad({ gstStatus: 'UNREGISTERED' })).json().message).toMatch(/Remove the GSTIN/);
    expect((await bad({ gstin: undefined })).json().message).toMatch(/needs a GSTIN/);
    expect((await bad({ upiVpa: 'not a vpa' })).json().message).toMatch(/UPI/);
    expect((await bad({ udyamNumber: 'KR-03-1' })).json().message).toMatch(/Udyam/);
    expect((await bad({ udyamRegDate: undefined })).json().message).toMatch(/both/);
    expect((await bad({ bank: { ...profile.bank, ifsc: 'HDFC123' } })).json().message).toMatch(/IFSC/);
    expect((await bad({})).statusCode).toBe(204);
    const p = (await t.call('meera', 'GET', `/workspaces/${WB}/tax-profile`)).json().profile;
    expect(p).toMatchObject({ legalName: 'The Kaveri Collective LLP', gstin: MY_GSTIN, panMasked: '••••••120F', bank: { last4: '2011', ifsc: 'HDFC0001204' } });
    expect(p.pan).toBeUndefined();
    expect(JSON.stringify(p)).not.toContain('"pan"');
    expect(JSON.stringify(p)).not.toContain('50200048192011');
  });
  it('PAN and bank number are stored encrypted, never in clear', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
    const row = (await t.pg.query<{ pan: Uint8Array; bank: Uint8Array }>(`SELECT pan_encrypted AS pan, bank_encrypted AS bank FROM workspace_tax_profiles`)).rows[0]!;
    expect(Buffer.from(row.pan).toString('latin1')).not.toContain('AABCM4120F');
    expect(Buffer.from(row.bank).toString('latin1')).not.toContain('50200048192011');
    expect(t.box.decrypt(row.pan)).toBe('AABCM4120F');
    // a tampered ciphertext is refused, not decrypted to garbage
    const bad = Buffer.from(row.pan); bad[bad.length - 1]! ^= 1;
    expect(() => t.box.decrypt(bad)).toThrow();
  });
  it('managers edit it; the accountant reads it; crew and outsiders see nothing', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/tax-profile`)).json().profile.gstin).toBe(MY_GSTIN);
    expect((await t.call('ca', 'PUT', `/workspaces/${WB}/tax-profile`, profile)).statusCode).toBe(403);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/tax-profile`)).json().profile).toBeNull(); // RLS hides the row
    expect((await t.call('rohan', 'PUT', `/workspaces/${WB}/tax-profile`, profile)).statusCode).toBe(403);
    expect((await t.call('outsider', 'GET', `/workspaces/${WB}/tax-profile`)).statusCode).toBe(404);
  });
});

describe('clients', () => {
  it('validates the GSTIN and TAN, and derives the state from the GSTIN', async () => {
    const t = await setup();
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { ...clientBody, gstin: '27AAACB8921K1Z0' })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { ...clientBody, tan: 'XYZ' })).statusCode).toBe(400);
    const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { ...clientBody, gstin: CLIENT_GSTIN.toLowerCase() })).json().client;
    expect(c).toMatchObject({ gstin: CLIENT_GSTIN, registeredStateCode: '27', isRegisteredB2b: true, tan: 'MUMP12345A' });
    const wedding = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Rohan & Rhea Wedding' })).json().client;
    expect(wedding).toMatchObject({ gstin: null, isRegisteredB2b: false });
  });
  it('crew cannot add or read clients, and a gig can only be billed to a client in its own workspace', async () => {
    const t = await setup();
    expect((await t.call('rohan', 'POST', `/workspaces/${WB}/clients`, clientBody)).statusCode).toBe(403);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/clients`)).json().clients).toEqual([]);
    const h = await ready(t);
    expect((await t.call('meera', 'PUT', `/gigs/${h.gig}/client`, { clientId: '99999999-9999-4999-8999-999999999999' })).statusCode).toBe(400);
  });
});

describe('previewing an invoice (US-07.05, 07.06)', () => {
  it('explains what is missing before invoicing is possible', async () => {
    const t = await setup();
    const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'G', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 12_500_000 })).json().gig.id;
    expect((await t.call('meera', 'POST', `/gigs/${gig}/invoices/preview`, full)).json().message).toMatch(/who this gig is billed to/);
    const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, clientBody)).json().client.id;
    await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
    expect((await t.call('meera', 'POST', `/gigs/${gig}/invoices/preview`, full)).json().message).toMatch(/tax profile/);
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
    const noFee = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Free', eventDate: '2026-12-15', status: 'CONFIRMED' })).json().gig.id;
    await t.call('meera', 'PUT', `/gigs/${noFee}/client`, { clientId: c });
    expect((await t.call('meera', 'POST', `/gigs/${noFee}/invoices/preview`, full)).json().message).toMatch(/Set the gig fee/);
  });
  it('the reference invoice: pure agent with written authorisation → gross ₹1,65,900, TDS ₹12,500, net ₹1,53,400', async () => {
    const t = await setup();
    const h = await ready(t);
    const p = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices/preview`, full)).json();
    expect(p.invoice).toMatchObject({ documentTitle: 'TAX_INVOICE', supplyType: 'INTER_STATE', taxableValue: 12_500_000, igst: 2_250_000, pureAgentTotal: 1_840_000, grossTotal: 16_590_000, netReceivable: 15_340_000, dueDate: '2027-01-14' });
    expect(p.invoice.placeOfSupply).toEqual({ stateCode: '27', basis: 'B2B_RECIPIENT_STATE' });
    expect(p.invoice.tds).toMatchObject({ amount: 1_250_000 });
    expect(p.expenses[0]).toMatchObject({ claimed: 'PURE_AGENT_RULE33', treatment: 'PURE_AGENT_RULE33', problems: [], hasAuthorization: true });
    expect(p.invoice.payment).toMatchObject({ primary: 'NEFT_RTGS', showQr: false }); // net is above ₹1,00,000
    expect(p.client).toMatchObject({ name: 'Percept Live / Arena Events Pvt Ltd' });
  });
  it('without the client’s written authorisation the pure-agent claim is refused and GST applies: ₹1,69,212', async () => {
    const t = await setup();
    const h = await ready(t, { authorize: false });
    const p = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices/preview`, full)).json();
    expect(p.expenses[0]).toMatchObject({ treatment: 'INCIDENTAL_TAXABLE', problems: ['No written authorisation from the client on file'], hasAuthorization: false });
    expect(p.invoice).toMatchObject({ taxableValue: 14_340_000, igst: 2_581_200, pureAgentTotal: 0, grossTotal: 16_921_200, netReceivable: 15_671_200 });
    // uploading the authorisation fixes it
    await t.call('meera', 'PUT', `/expenses/${h.exp}/authorization`, PDF_BYTES, { 'content-type': 'application/pdf' });
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices/preview`, full)).json().invoice.grossTotal).toBe(16_590_000);
  });
  it('the client’s authorisation is stored as hashed evidence and cannot be added by crew', async () => {
    const t = await setup();
    const h = await ready(t);
    const ev = await t.pg.query<{ sha256_hex: string }>(`SELECT sha256_hex FROM evidence_artifacts WHERE sender_meta->>'kind' = 'CLIENT_AUTHORIZATION'`);
    expect(ev.rows).toEqual([{ sha256_hex: sha256Hex(PDF_BYTES) }]);
    expect((await t.call('rohan', 'PUT', `/expenses/${h.exp}/authorization`, PDF_BYTES, { 'content-type': 'application/pdf' })).statusCode).toBe(404); // crew cannot see the expense
    expect((await t.call('meera', 'PUT', `/expenses/${h.exp}/authorization`, Buffer.from('not a file at all'), { 'content-type': 'application/pdf' })).statusCode).toBe(400);
  });
  it('an expense can be left off the invoice, and is reported as still unbilled', async () => {
    const t = await setup();
    const h = await ready(t);
    const p = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices/preview`, { ...full, expenseIds: [] })).json();
    expect(p.invoice.pureAgentTotal).toBe(0);
    expect(p.unbilledNotIncluded).toBe(1);
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices/preview`, { ...full, expenseIds: ['99999999-9999-4999-8999-999999999999'] })).statusCode).toBe(400);
  });
  it('a same-state client splits into CGST + SGST; an unregistered client is taxed at the event’s state', async () => {
    const t = await setup();
    const h = await ready(t, { authorize: false });
    const ka = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'CounterCulture', gstin: g('29', 'AAACK1102M') })).json().client.id;
    await t.call('meera', 'PUT', `/gigs/${h.gig}/client`, { clientId: ka });
    const p = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices/preview`, { ...full, expenseIds: [] })).json().invoice;
    expect([p.cgst, p.sgst, p.igst]).toEqual([1_125_000, 1_125_000, 0]);
    const wed = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: 'Wedding' })).json().client.id;
    await t.call('meera', 'PUT', `/gigs/${h.gig}/client`, { clientId: wed });
    const w = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices/preview`, { ...full, expenseIds: [] })).json().invoice;
    expect(w.placeOfSupply).toEqual({ stateCode: '27', basis: 'B2C_VENUE_STATE' }); // event in Maharashtra
    expect(w.tds.applies).toBe(false); // no TAN
  });
  it('crew and outsiders cannot preview', async () => {
    const t = await setup();
    const h = await ready(t);
    expect((await t.call('rohan', 'POST', `/gigs/${h.gig}/invoices/preview`, full)).statusCode).toBe(404);
    expect((await t.call('outsider', 'POST', `/gigs/${h.gig}/invoices/preview`, full)).statusCode).toBe(404);
    expect((await t.call(null, 'POST', `/gigs/${h.gig}/invoices/preview`, full)).statusCode).toBe(401);
  });
});

describe('issuing (US-07.07, 07.08, 07.11)', () => {
  it('issues a numbered invoice with a hashed PDF under 500 KB, bills the expense, and opens a TDS ledger row', async () => {
    const t = await setup();
    const h = await ready(t);
    const r = await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, full);
    expect(r.statusCode).toBe(201);
    const inv = r.json().invoice;
    expect(inv).toMatchObject({ number: 'INV-2026-27/001', kind: 'FULL', status: 'ISSUED', grossPaise: 16_590_000, expectedTdsPaise: 1_250_000, netReceivablePaise: 15_340_000, outstandingPaise: 16_590_000, msmeEligible: true, dueDate: '2027-01-14', gigTitle: 'Pune Arena Afterparty' });

    const pdf = await t.call('meera', 'GET', `/invoices/${inv.id}/pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.length).toBeLessThan(500 * 1024);
    expect((await PDFDocument.load(pdf.rawPayload)).getTitle()).toBe('TAX INVOICE INV-2026-27/001');
    const row = (await t.pg.query<{ pdf_sha256: string }>(`SELECT pdf_sha256 FROM invoices`)).rows[0]!;
    expect(sha256Hex(pdf.rawPayload)).toBe(row.pdf_sha256); // the stored PDF matches the recorded hash
    expect((await t.pg.query(`SELECT 1 FROM evidence_artifacts WHERE sender_meta->>'kind' = 'INVOICE_PDF' AND sha256_hex = '${row.pdf_sha256}'`)).rows).toHaveLength(1);

    expect((await t.pg.query<{ billed_invoice_id: string }>(`SELECT billed_invoice_id FROM expenses`)).rows[0]!.billed_invoice_id).toBe(inv.id);
    expect((await t.pg.query<{ tds_expected_paise: string; section_code: string; deductor_tan: string }>(`SELECT tds_expected_paise::text, section_code, deductor_tan FROM tds_ledger`)).rows[0]).toEqual({ tds_expected_paise: '1250000', section_code: '393_1', deductor_tan: 'MUMP12345A' });
  });
  it('an issued invoice can never be edited, and the gig cannot be invoiced twice', async () => {
    const t = await setup();
    const h = await ready(t);
    await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, full);
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, full)).json().message).toMatch(/already has an invoice/);
    await expect(t.pg.exec(`UPDATE invoices SET gross_total_paise = 1`)).rejects.toThrow(/ISSUED_INVOICE_IMMUTABLE/);
    const billed = (await t.call('meera', 'GET', `/gigs/${h.gig}/expenses`)).json().expenses[0];
    expect(billed.billed).toBe(true);
    expect((await t.call('meera', 'POST', `/expenses/${h.exp}/review`, { decision: 'REJECTED' })).statusCode).toBe(400); // already on an invoice
  });
  it('numbers run 001, 002, 003 with no gaps — even when two invoices are issued at the same moment', async () => {
    const t = await setup();
    const a = await ready(t, { title: 'Gig A', authorize: false });
    const gigs = [a.gig];
    for (const n of ['B', 'C']) {
      const x = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: `Gig ${n}`, eventDate: '2026-12-20', stateCode: '27', status: 'INQUIRY', grossFeePaise: 5_000_000 })).json().gig.id;
      await t.call('meera', 'PUT', `/gigs/${x}/client`, { clientId: a.client });
      gigs.push(x);
    }
    const results = await Promise.all(gigs.map((id) => t.call('meera', 'POST', `/gigs/${id}/invoices`, { ...full, expenseIds: [] })));
    expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(results.map((r) => r.json().invoice.number).sort()).toEqual(['INV-2026-27/001', 'INV-2026-27/002', 'INV-2026-27/003']);
  });
  it('a failed issue does not burn a number', async () => {
    const t = await setup();
    const h = await ready(t);
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, expenseIds: ['99999999-9999-4999-8999-999999999999'] })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, full)).json().invoice.number).toBe('INV-2026-27/001');
  });
  it('a 50% advance and then the balance together equal the full invoice; no second advance, no balance without an advance', async () => {
    const t = await setup();
    const h = await ready(t);
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, kind: 'BALANCE' })).json().message).toMatch(/follows an advance/);
    const adv = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, kind: 'ADVANCE', advancePercent: 50 })).json().invoice;
    expect(adv).toMatchObject({ kind: 'ADVANCE', taxablePaise: 6_250_000, igstPaise: 1_125_000, grossPaise: 7_375_000, pureAgentPaise: 0 });
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, kind: 'ADVANCE', advancePercent: 50 })).statusCode).toBe(400);
    const bal = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, kind: 'BALANCE' })).json().invoice;
    expect(bal).toMatchObject({ kind: 'BALANCE', taxablePaise: 6_250_000, pureAgentPaise: 1_840_000, grossPaise: 9_215_000 });
    expect(adv.grossPaise + bal.grossPaise).toBe(16_590_000);
    expect((await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, kind: 'BALANCE' })).statusCode).toBe(400);
  });
  it('an unregistered artist issues a plain invoice with no GST; folk/classical up to ₹1.5 lakh is Nil', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, { ...profile, gstStatus: 'UNREGISTERED', gstin: undefined });
    const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, clientBody)).json().client.id;
    const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Classical recital', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 14_000_000 })).json().gig.id;
    await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
    const inv = (await t.call('meera', 'POST', `/gigs/${gig}/invoices`, full)).json().invoice;
    expect(inv).toMatchObject({ title: 'INVOICE', igstPaise: 0, grossPaise: 14_000_000 });
    // registered + folk/classical ≤ ₹1.5 lakh
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
    const g2 = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'Folk night', eventDate: '2026-12-15', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 14_000_000 })).json().gig.id;
    await t.call('meera', 'PUT', `/gigs/${g2}/client`, { clientId: c });
    await t.pg.exec(`UPDATE gig_financials SET is_folk_classical_exempt = true, not_brand_ambassador = true WHERE gig_id = '${g2}'`);
    expect((await t.call('meera', 'POST', `/gigs/${g2}/invoices`, full)).json().invoice).toMatchObject({ title: 'TAX_INVOICE', igstPaise: 0, grossPaise: 14_000_000 });
  });
  it('only a manager can issue', async () => {
    const t = await setup();
    const h = await ready(t);
    expect((await t.call('ca', 'POST', `/gigs/${h.gig}/invoices`, full)).statusCode).toBe(404); // the accountant cannot even see the gig
    expect((await t.call('rohan', 'POST', `/gigs/${h.gig}/invoices`, full)).statusCode).toBe(404);
  });
});

describe('payments and the TDS check (US-07.10, 08.02)', () => {
  async function issued(t: T) {
    const h = await ready(t);
    const inv = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, full)).json().invoice;
    return { ...h, inv };
  }
  const pay = (t: T, id: string, body: object) => t.call('meera', 'POST', `/invoices/${id}/payments`, { receivedOn: '2026-12-20', ...body });

  it('full payment net of the expected TDS: PAID, TDS inferred as ₹12,500, verdict MATCH', async () => {
    const t = await setup();
    const { inv } = await issued(t);
    const r = (await pay(t, inv.id, { creditPaise: 15_340_000, utr: 'UTR100001' })).json();
    expect(r).toMatchObject({ status: 'PAID', settledPaise: 16_590_000, outstandingPaise: 0, tdsPaise: 1_250_000, tdsCheck: { status: 'MATCH' } });
    expect((await t.pg.query<{ d: string }>(`SELECT tds_deducted_paise::text AS d FROM tds_ledger`)).rows[0]!.d).toBe('1250000');
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}`)).json().invoice).toMatchObject({ status: 'PAID', outstandingPaise: 0 });
  });
  it('flags TDS deducted on the GST component, a possible no-PAN deduction, and a short payment', async () => {
    const t = await setup();
    // TDS on GST: client also deducted 10% of the ₹22,500 GST (₹2,250) → credit ₹1,51,150
    let { inv } = await issued(t);
    expect((await pay(t, inv.id, { creditPaise: 15_115_000 })).json().tdsCheck).toMatchObject({ status: 'TDS_ON_GST', differencePaise: 225_000 });
    // 20% no-PAN rate on the ₹1,25,000 fee = ₹25,000 → credit ₹1,40,900
    const t2 = await setup();
    inv = (await issued(t2)).inv;
    expect((await pay(t2, inv.id, { creditPaise: 14_090_000 })).json().tdsCheck.status).toBe('NO_PAN_206AA');
    // short-paid: client deducted far more than TDS and the pure-agent line is missing
    const t3 = await setup();
    inv = (await issued(t3)).inv;
    expect((await pay(t3, inv.id, { creditPaise: 12_000_000 })).json().status).toBe('PARTIALLY_PAID');
  });
  it('part payments accumulate until the invoice is settled, and an overpayment is refused', async () => {
    const t = await setup();
    const { inv } = await issued(t);
    const a = (await pay(t, inv.id, { creditPaise: 5_000_000, utr: 'UTR200001' })).json();
    expect(a).toMatchObject({ status: 'PARTIALLY_PAID', tdsPaise: 0, outstandingPaise: 11_590_000 });
    expect((await pay(t, inv.id, { creditPaise: 20_000_000 })).json().message).toMatch(/more than the invoice outstanding/);
    const b = (await pay(t, inv.id, { creditPaise: 10_340_000, utr: 'UTR200002' })).json();
    expect(b).toMatchObject({ status: 'PAID', outstandingPaise: 0, tdsPaise: 1_250_000, tdsCheck: { status: 'MATCH' } });
    expect((await pay(t, inv.id, { creditPaise: 100 })).json().message).toMatch(/already paid/);
  });
  it('an explicit TDS figure is honoured, and the same UTR can only be recorded once', async () => {
    const t = await setup();
    const { inv } = await issued(t);
    expect((await pay(t, inv.id, { creditPaise: 5_000_000, tdsPaise: 500_000, utr: 'UTR300001' })).json()).toMatchObject({ tdsPaise: 500_000, settledPaise: 5_500_000 });
    const dup = await pay(t, inv.id, { creditPaise: 1_000_000, utr: 'UTR300001' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().message).toMatch(/UTR/);
  });
  it('only managers record payments, and never against a credit note', async () => {
    const t = await setup();
    const { inv } = await issued(t);
    expect((await t.call('rohan', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: 1, receivedOn: '2026-12-20' })).statusCode).toBe(404);
    expect((await t.call('ca', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: 1, receivedOn: '2026-12-20' })).statusCode).toBe(403);
    const cn = (await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'Fee reduced', creditTaxablePaise: 2_500_000 })).json().invoice;
    expect((await pay(t, cn.id, { creditPaise: 100 })).json().message).toMatch(/not credit notes/);
  });
});

describe('MSME overdue monitor (US-08.06, 08.07)', () => {
  it('58 days past the due date: MSME breach with statutory interest on what is still owed', async () => {
    const t = await setup();
    const h = await ready(t);
    const inv = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, full)).json().invoice;
    t.clock.t = Date.parse('2027-01-10T05:00:00Z'); // before the due date of 14 Jan
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}`)).json().invoice.overdue).toMatchObject({ state: 'NOT_DUE', interestPaise: 0 });
    t.clock.t = Date.parse('2027-03-13T05:00:00Z');
    const late = (await t.call('meera', 'GET', `/invoices/${inv.id}`)).json().invoice;
    expect(late.overdue).toMatchObject({ state: 'MSME_BREACH', daysOverdue: 58 });
    expect(late.overdue.interestPaise).toBeGreaterThan(300_000); // ₹3,000+ on ₹1,65,900 over ~2 months at 17.25%
    // once paid, the monitor stops
    await t.call('meera', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: 15_340_000, receivedOn: '2027-03-13' });
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}`)).json().invoice.overdue).toBeNull();
  });
  it('an artist without a prior Udyam registration gets no MSME clock', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, { ...profile, udyamNumber: undefined, udyamRegDate: undefined });
    const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, clientBody)).json().client.id;
    const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'G', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 5_000_000 })).json().gig.id;
    await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
    const inv = (await t.call('meera', 'POST', `/gigs/${gig}/invoices`, { kind: 'FULL', invoiceDate: '2026-11-30' })).json().invoice;
    expect(inv).toMatchObject({ msmeEligible: false, dueDate: '2026-12-30' });
    t.clock.t = Date.parse('2027-06-01T05:00:00Z');
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}`)).json().invoice.overdue).toBeNull();
  });
});

describe('credit notes (US-07.15)', () => {
  it('a partial credit scales the tax, gets its own CN number and PDF, and reduces what is owed', async () => {
    const t = await setup();
    const h = await ready(t, { authorize: false });
    const inv = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, expenseIds: [] })).json().invoice; // ₹1,25,000 + ₹22,500
    const cn = (await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'Second set cancelled', creditTaxablePaise: 2_500_000 })).json().invoice;
    expect(cn).toMatchObject({ number: 'CN-2026-27/001', kind: 'CREDIT_NOTE', taxablePaise: 2_500_000, igstPaise: 450_000, grossPaise: 2_950_000, originalInvoiceId: inv.id, reason: 'Second set cancelled' });
    expect((await t.call('meera', 'GET', `/invoices/${cn.id}/pdf`)).rawPayload.length).toBeLessThan(500 * 1024);
    const after = (await t.call('meera', 'GET', `/invoices/${inv.id}`)).json().invoice;
    expect(after.outstandingPaise).toBe(14_750_000 - 2_950_000);
    expect(after.status).toBe('ISSUED'); // still live: only part was credited
  });
  it('crediting an unpaid invoice in full cancels it; crediting more than was billed is refused', async () => {
    const t = await setup();
    const h = await ready(t, { authorize: false });
    const inv = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, expenseIds: [] })).json().invoice;
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'x', creditTaxablePaise: 12_500_001 })).statusCode).toBe(400);
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: '  ' })).statusCode).toBe(400);
    const cn = (await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'Gig cancelled' })).json().invoice;
    expect(cn).toMatchObject({ taxablePaise: 12_500_000, igstPaise: 2_250_000, grossPaise: 14_750_000 });
    expect((await t.call('meera', 'GET', `/invoices/${inv.id}`)).json().invoice).toMatchObject({ status: 'CANCELLED', outstandingPaise: 0 });
    expect((await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'again' })).statusCode).toBe(400); // cancelled
  });
  it('crew and the accountant cannot issue credit notes', async () => {
    const t = await setup();
    const h = await ready(t, { authorize: false });
    const inv = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, { ...full, expenseIds: [] })).json().invoice;
    expect((await t.call('ca', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'x' })).statusCode).toBe(403);
    expect((await t.call('rohan', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'x' })).statusCode).toBe(404);
  });
});

describe('register and GSTR-1 for the CA (US-07.12)', () => {
  async function books(t: T) {
    const h = await ready(t);
    const inv = (await t.call('meera', 'POST', `/gigs/${h.gig}/invoices`, full)).json().invoice;
    await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'Fee reduced', creditTaxablePaise: 2_500_000 });
    return { ...h, inv };
  }
  it('the register lists invoices and credit notes, with totals net of the credit', async () => {
    const t = await setup();
    await books(t);
    const r = (await t.call('meera', 'GET', `/workspaces/${WB}/invoices?from=2026-11-01&to=2026-12-31`)).json();
    expect(r.invoices.map((i: { number: string }) => i.number)).toEqual(['INV-2026-27/001', 'CN-2026-27/001']);
    expect(r.totals).toMatchObject({ taxablePaise: 12_500_000 - 2_500_000, igstPaise: 2_250_000 - 450_000, pureAgentPaise: 1_840_000 });
  });
  it('the accountant can read the register and the GSTR-1 papers; crew cannot', async () => {
    const t = await setup();
    await books(t);
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/invoices`)).json().invoices).toHaveLength(2);
    const g1 = (await t.call('ca', 'GET', `/workspaces/${WB}/gstr1?from=2026-11-01&to=2026-12-31`)).json();
    expect(g1.files['b2b.csv'].trim().split('\n')[1]).toBe(`${CLIENT_GSTIN},Percept Live / Arena Events Pvt Ltd,INV-2026-27/001,30-Nov-2026,165900.00,27-Maharashtra,N,Regular,18,125000.00,22500.00,0.00,0.00`);
    expect(g1.files['cdnr.csv']).toContain('CN-2026-27/001');
    expect(g1.files['cdnr.csv']).toContain(',C,INV-2026-27/001,30-Nov-2026,27-Maharashtra,Fee reduced,');
    expect(g1.files['docs.csv']).toContain('Invoices for outward supply,INV-2026-27/001,INV-2026-27/001,1,0');
    expect(g1.totals).toEqual({ taxable: 10_000_000, cgst: 0, sgst: 0, igst: 1_800_000 });
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/invoices`)).json().invoices).toEqual([]);
    expect((await t.call('outsider', 'GET', `/workspaces/${WB}/gstr1?from=2026-11-01&to=2026-12-31`)).statusCode).toBe(404);
  });
  it('the date range limits what is listed', async () => {
    const t = await setup();
    await books(t);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/invoices?from=2027-01-01&to=2027-01-31`)).json().invoices).toEqual([]);
  });
});

describe('GST registration threshold guardian (US-07.02)', () => {
  it('warns an unregistered artist before an invoice takes turnover near or past ₹20 lakh, and tracks the running total', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, { ...profile, gstStatus: 'UNREGISTERED', gstin: undefined });
    const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, clientBody)).json().client.id;
    const mk = async (title: string, fee: number) => { const id = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title, eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: fee })).json().gig.id; await t.call('meera', 'PUT', `/gigs/${id}/client`, { clientId: c }); return id; };
    const big = await mk('Festival residency', 174_000_000); // ₹17.4 lakh
    const p = (await t.call('meera', 'POST', `/gigs/${big}/invoices/preview`, full)).json();
    expect(p.warnings[0]).toMatch(/87%/);
    await t.call('meera', 'POST', `/gigs/${big}/invoices`, full);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tax-status`)).json()).toMatchObject({ fyCode: '2026-27', turnoverPaise: 174_000_000, thresholdPaise: 200_000_000, percent: 87, level: 'WARN_80', gstStatus: 'UNREGISTERED' });
    const more = await mk('Wedding', 30_000_000);
    expect((await t.call('meera', 'POST', `/gigs/${more}/invoices/preview`, full)).json().warnings[0]).toMatch(/past ₹20 lakh|register for GST/);
  });
  it('a credit note lowers turnover', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, { ...profile, gstStatus: 'UNREGISTERED', gstin: undefined });
    const c = (await t.call('meera', 'POST', `/workspaces/${WB}/clients`, clientBody)).json().client.id;
    const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: 'G', eventDate: '2026-12-14', stateCode: '27', status: 'CONFIRMED', grossFeePaise: 100_000_000 })).json().gig.id;
    await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: c });
    const inv = (await t.call('meera', 'POST', `/gigs/${gig}/invoices`, full)).json().invoice;
    await t.call('meera', 'POST', `/invoices/${inv.id}/credit-note`, { reason: 'x', creditTaxablePaise: 40_000_000 });
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tax-status`)).json().turnoverPaise).toBe(60_000_000);
  });
});
