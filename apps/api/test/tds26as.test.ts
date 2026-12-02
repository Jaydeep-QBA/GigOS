import { PGlite } from '@electric-sql/pglite';
import { gstinCheckDigit } from '@stageledger/domain';
import { loadMigrations } from '@stageledger/db';
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { adaptPglite } from '../src/dev-db.js';
import { SecretBox } from '../src/crypto/secretbox.js';
import { FinanceRepo } from '../src/finance/repo.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { ClientRepo, TaxProfileRepo } from '../src/invoicing/profile.js';
import { InvoiceService } from '../src/invoicing/service.js';
import { readXlsxRows } from '../src/invoicing/tds.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', ca: '00000000-0000-4000-8000-0000000000a5', stranger: '00000000-0000-4000-8000-0000000000a7' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const g = (state: string, pan: string) => { const f = `${state}${pan}1Z`; return f + gstinCheckDigit(f); };
const profile = { legalName: 'The Kaveri Collective LLP', address: 'Indiranagar, Bengaluru', stateCode: '29', gstStatus: 'REGULAR', gstin: g('29', 'AABCM4120F'), pan: 'AABCM4120F' };

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${U.meera}', '+919820000002', 'Meera', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', '1990-01-01'), ('${U.ca}', '+919820000005', 'CA', '1980-01-01'), ('${U.stranger}', '+919820000007', 'Stranger', '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.ca}', 'ROLE_CA_READONLY');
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
  const upload = (as: string, bytes: Uint8Array | string, query = '') =>
    app.inject({ method: 'POST', url: `/workspaces/${WB}/tds-imports${query}`, payload: Buffer.from(typeof bytes === 'string' ? strToU8(bytes) : bytes), headers: { authorization: `Bearer ${tok[as]}`, 'content-type': 'application/octet-stream' } });
  return { pg, call, upload };
}
type T = Awaited<ReturnType<typeof setup>>;

/** Issue an invoice for `fee` rupees (+18% GST) to a client with a TAN, and log the bank credit after a 10% TDS. */
async function bill(t: T, o: { name: string; tan: string; pan: string; email: string | null; fee: number; date: string; deducted?: boolean; paidOn?: string }) {
  const cr = await t.call('meera', 'POST', `/workspaces/${WB}/clients`, { entityName: o.name, gstin: g('27', o.pan), tan: o.tan, ...(o.email ? { email: o.email } : {}) });
  if (cr.statusCode !== 201) throw new Error(cr.body);
  const gig = (await t.call('meera', 'POST', '/gigs', { workspaceId: WB, title: `${o.name} show`, eventDate: o.date, stateCode: '27', status: 'CONFIRMED', grossFeePaise: o.fee * 100 })).json().gig.id as string;
  await t.call('meera', 'PUT', `/gigs/${gig}/client`, { clientId: cr.json().client.id });
  const ir = await t.call('meera', 'POST', `/gigs/${gig}/invoices`, { kind: 'FULL', invoiceDate: o.date, expenseIds: [], tdsNature: 'PROFESSIONAL' });
  if (ir.statusCode !== 201) throw new Error(ir.body);
  const inv = ir.json().invoice;
  if (o.deducted !== false) {
    const pr = await t.call('meera', 'POST', `/invoices/${inv.id}/payments`, { creditPaise: Math.round(o.fee * 108), receivedOn: o.paidOn ?? o.date, utr: `UTR${o.tan}` });
    if (pr.statusCode !== 201) throw new Error(pr.body);
  }
  return inv as { id: string; number: string };
}

async function books(t: T) {
  await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
  return {
    acme: await bill(t, { name: 'Acme Events', tan: 'MUMA00001A', pan: 'AAACB8921K', email: 'accounts@acme.example', fee: 125_000, date: '2026-06-12' }),
    sample: await bill(t, { name: 'Sample Corp', tan: 'DELA00002B', pan: 'AAACS1234L', email: null, fee: 60_000, date: '2026-08-20' }),
    punjab: await bill(t, { name: 'Punjab Live', tan: 'PUNA00009Z', pan: 'AAACP5678M', email: 'pay@punjablive.example', fee: 80_000, date: '2026-09-15' }),
    lag: await bill(t, { name: 'Lagom Media', tan: 'LAGX00004D', pan: 'AAACL9012N', email: null, fee: 90_000, date: '2026-03-20' }),
    later: await bill(t, { name: 'Pending Co', tan: 'PENX00005E', pan: 'AAACE3456P', email: null, fee: 70_000, date: '2026-10-10', deducted: false }),
  };
}

const row = async (t: T, number: string) =>
  (await t.pg.query<{ s: string; n: string | null; in26as: string | null; q: string; fy: string; deducted: string; expected: string }>(
    `SELECT t.reconciliation_status AS s, t.reconciliation_note AS n, t.tds_in_26as_paise::text AS in26as, t.quarter AS q, t.fy_code AS fy, t.tds_deducted_paise::text AS deducted, t.tds_expected_paise::text AS expected
     FROM tds_ledger t JOIN invoices i USING (invoice_id) WHERE i.invoice_number = $1`, [number])).rows[0]!;

// The same entries in each supported format — invented deductors and TANs.
const CSV = `Name of Deductor,TAN of Deductor,Section,Transaction Date,Amount Paid / Credited (Rs.),Tax Deducted (Rs.),TDS Deposited (Rs.)
ACME EVENTS,MUMA00001A,194J,12-Jun-2026,"1,25,000.00","12,500.00","12,500.00"
SAMPLE CORP,DELA00002B,194J,20-Aug-2026,"60,000.00","5,000.00","5,000.00"
LAGOM MEDIA,LAGX00004D,194J,10-Apr-2026,"90,000.00","9,000.00","9,000.00"
SOMEONE ELSE,ZZZZ99999Z,194J,01-Jul-2026,"10,000.00","1,000.00","1,000.00"
`;
const AIS = JSON.stringify({ AIS: { tds: [
  { deductorName: 'ACME EVENTS', deductorTAN: 'MUMA00001A', section: '194J', transactionDate: '12/06/2026', amountPaidCredited: '125000.00', taxDeducted: '12500.00', taxDeposited: '12500.00' },
  { deductorName: 'SAMPLE CORP', deductorTAN: 'DELA00002B', section: '194J', transactionDate: '20/08/2026', amountPaidCredited: '60000.00', taxDeducted: '5000.00', taxDeposited: '5000.00' },
  { deductorName: 'LAGOM MEDIA', deductorTAN: 'LAGX00004D', section: '194J', transactionDate: '10/04/2026', amountPaidCredited: '90000.00', taxDeducted: '9000.00', taxDeposited: '9000.00' },
] } });
const TEXT = [
  'Form 26AS - ANONYMISED SAMPLE', 'PART-I',
  '1^ACME EVENTS^MUMA00001A^125000.00^12500.00^12500.00', '^^^194J^12-Jun-2026^F^15-Jul-2026^-^125000.00^12500.00^12500.00',
  '2^SAMPLE CORP^DELA00002B^60000.00^5000.00^5000.00', '^^^194J^20-Aug-2026^F^15-Oct-2026^-^60000.00^5000.00^5000.00',
  '3^LAGOM MEDIA^LAGX00004D^90000.00^9000.00^9000.00', '^^^194J^10-Apr-2026^F^15-Jul-2026^-^90000.00^9000.00^9000.00',
].join('\n');

/** A real .xlsx container: shared strings, one sheet, a numeric date serial. */
function xlsx(): Uint8Array {
  const strings = ['TAN of Deductor', 'Name of Deductor', 'Transaction Date', 'Amount Paid', 'Tax Deducted', 'MUMA00001A', 'ACME & SONS'];
  const sst = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t>${s.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`;
  const cell = (ref: string, v: number, t?: 's') => `<c r="${ref}"${t ? ` t="${t}"` : ''}><v>${v}</v></c>`;
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1">${[0, 1, 2, 3, 4].map((i) => cell(`${'ABCDE'[i]}1`, i, 's')).join('')}</row>
    <row r="2">${cell('A2', 5, 's')}${cell('B2', 6, 's')}${cell('C2', 46185)}${cell('D2', 125000)}${cell('E2', 12500)}</row></sheetData></worksheet>`;
  return zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'xl/sharedStrings.xml': strToU8(sst), 'xl/worksheets/sheet1.xml': strToU8(sheet) });
}

  it('files TDS under the quarter in which it was deducted, not the quarter of the invoice', async () => {
    const t = await setup();
    await t.call('meera', 'PUT', `/workspaces/${WB}/tax-profile`, profile);
    const inv = await bill(t, { name: 'Late Payer', tan: 'MUMA00077A', pan: 'AAACB8921K', email: null, fee: 100_000, date: '2026-12-20', paidOn: '2027-01-15' });
    const row = (await t.pg.query<{ fy_code: string; quarter: string }>(`SELECT fy_code, quarter FROM tds_ledger WHERE invoice_id = '${inv.id}'`)).rows[0];
    expect(row).toEqual({ fy_code: '2026-27', quarter: 'Q4' });
  });
describe('TDS ledger (US-08.01–08.03)', () => {
  it('lists TDS by FY, then quarter, then deductor TAN with totals', async () => {
    const t = await setup();
    await books(t);
    const r = await t.call('meera', 'GET', `/workspaces/${WB}/tds-ledger`);
    expect(r.statusCode).toBe(200);
    const v = r.json();
    expect(v.fys.map((f: any) => f.fy)).toEqual(['2026-27', '2025-26']);
    const fy = v.fys[0];
    expect(fy.quarters.map((q: any) => q.quarter)).toEqual(['Q1', 'Q2', 'Q3']);
    const acme = fy.quarters[0].deductors[0];
    expect(acme).toMatchObject({ tan: 'MUMA00001A', name: 'Acme Events', totals: { expectedPaise: 1_250_000, deductedPaise: 1_250_000, in26asPaise: 0 } });
    expect(acme.lines[0]).toMatchObject({ expectedPaise: 1_250_000, deductedPaise: 1_250_000, in26asPaise: null, status: 'PENDING', section: '393_1' });
    // The base excludes GST: 10% of ₹1,25,000, not of the ₹1,47,500 invoice (Circular 23/2017).
    expect(v.totals.expectedPaise).toBe(1_250_000 + 600_000 + 800_000 + 900_000 + 700_000);
    expect(v.totals.deductedPaise).toBe(1_250_000 + 600_000 + 800_000 + 900_000); // 'Pending Co' has not paid yet
    expect(v.lastImport).toBeNull();
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tds-ledger?fy=2025-26`)).json().fys.map((f: any) => f.fy)).toEqual(['2025-26']);
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tds-ledger?fy=bad`)).statusCode).toBe(400);
  });
  it('exports CSV for the CA, who can read the ledger but not import', async () => {
    const t = await setup();
    await books(t);
    const csv = await t.call('ca', 'GET', `/workspaces/${WB}/tds-ledger.csv?fy=2026-27`);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toContain('TDS-ledger-2026-27.csv');
    const lines = csv.body.trim().split('\n');
    expect(lines[0]).toBe('FY,Quarter,Deductor TAN,Client,Invoice,Section,Expected TDS (INR),Deducted TDS (INR),In 26AS (INR),Status');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toMatch(/^2026-27,Q1,MUMA00001A,Acme Events,.+,393_1,12500\.00,12500\.00,,Not yet checked$/);
    expect((await t.call('ca', 'GET', `/workspaces/${WB}/tds-ledger`)).statusCode).toBe(200);
    expect((await t.upload('ca', CSV)).statusCode).toBe(403);
  });
  it('keeps the ledger from crew, outsiders and the signed-out', async () => {
    const t = await setup();
    await books(t);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/tds-ledger`)).statusCode).toBe(403);
    expect((await t.call('stranger', 'GET', `/workspaces/${WB}/tds-ledger.csv`)).statusCode).toBe(403);
    expect((await t.call('rohan', 'GET', `/workspaces/${WB}/tds-imports`)).statusCode).toBe(403);
    expect((await t.upload('rohan', CSV)).statusCode).toBe(403);
  });
});

describe('importing 26AS / AIS (US-08.04)', () => {
  it('reconciles into the three buckets and writes the status back to every ledger row', async () => {
    const t = await setup();
    const b = await books(t);
    const r = await t.upload('meera', CSV);
    expect(r.statusCode).toBe(201);
    const x = r.json();
    expect(x).toMatchObject({ format: 'CSV', fy: '2026-27', entriesRead: 4, matched: 1, skipped: [] });
    expect(x.counts).toEqual({ PENDING: 1, MATCHED: 1, MISSING_IN_26AS: 1, MISMATCH: 1, TIMING_LAG: 1 });

    // 1. Deducted but missing in 26AS → a drafted email to the deductor, not sent.
    expect(x.missingIn26as).toHaveLength(1);
    expect(x.missingIn26as[0]).toMatchObject({ client: 'Punjab Live', tan: 'PUNA00009Z', quarter: 'Q2', deductedPaise: 800_000, in26asPaise: null });
    expect(x.missingIn26as[0].draft.to).toBe('pay@punjablive.example');
    expect(x.missingIn26as[0].draft.subject).toContain('₹8,000');
    expect(x.missingIn26as[0].draft.body).toContain('Form 16A');
    expect(x.missingIn26as[0].draft.body).toContain('PUNA00009Z');
    expect(x.missingIn26as[0].draft.body).toContain('The Kaveri Collective LLP');
    // 2. Amount mismatch.
    expect(x.mismatched).toHaveLength(1);
    expect(x.mismatched[0]).toMatchObject({ client: 'Sample Corp', in26asPaise: 500_000 });
    expect(x.mismatched[0].note).toMatch(/TDS deposited is ₹5,000 in 26AS against ₹6,000/);
    // 3. Cross-FY timing lag: invoiced in March, deducted in April.
    expect(x.timingLag).toHaveLength(1);
    expect(x.timingLag[0]).toMatchObject({ client: 'Lagom Media', fy: '2025-26', in26asPaise: 900_000 });
    expect(x.timingLag[0].note).toMatch(/FY 2025-26.*FY 2026-27/);
    expect(x.unclaimed.map((e: any) => e.deductorTan)).toEqual(['ZZZZ99999Z']);

    expect(await row(t, b.acme.number)).toMatchObject({ s: 'MATCHED', in26as: '1250000', n: null });
    expect(await row(t, b.sample.number)).toMatchObject({ s: 'MISMATCH', in26as: '500000' });
    expect(await row(t, b.punjab.number)).toMatchObject({ s: 'MISSING_IN_26AS', in26as: null });
    expect(await row(t, b.lag.number)).toMatchObject({ s: 'TIMING_LAG', in26as: '900000' });
    expect(await row(t, b.later.number)).toMatchObject({ s: 'PENDING' }); // nothing deducted yet, so nothing to chase

    const led = (await t.call('ca', 'GET', `/workspaces/${WB}/tds-ledger`)).json();
    expect(led.lastImport).toMatchObject({ fy: '2026-27', format: 'CSV', entries: 4 });
    const q1 = led.fys[0].quarters[0].deductors[0];
    expect(q1.totals.in26asPaise).toBe(1_250_000);
    expect(q1.lines[0].status).toBe('MATCHED');
    const hist = (await t.call('ca', 'GET', `/workspaces/${WB}/tds-imports`)).json().imports;
    expect(hist).toHaveLength(1);
    expect(hist[0].counts.MATCHED).toBe(1);
    // The file itself is not kept: only its hash.
    const kept = (await t.pg.query<{ file_sha256: string; result: string }>(`SELECT file_sha256, result::text FROM tds_imports`)).rows[0]!;
    expect(kept.file_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(kept.result).not.toContain('SAMPLE CORP');
  });
  it('gives the same answer from AIS JSON, Form 26AS text and Excel', async () => {
    for (const [bytes, format] of [[AIS, 'AIS_JSON'], [TEXT, '26AS_TEXT']] as const) {
      const t = await setup();
      const b = await books(t);
      const r = await t.upload('meera', bytes);
      expect(r.statusCode).toBe(201);
      expect(r.json()).toMatchObject({ format, fy: '2026-27', counts: { MATCHED: 1, MISMATCH: 1, MISSING_IN_26AS: 1, TIMING_LAG: 1 } });
      expect((await row(t, b.acme.number)).s).toBe('MATCHED');
    }
    const t = await setup();
    const b = await books(t);
    const r = await t.upload('meera', xlsx());
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ format: 'EXCEL', entriesRead: 1, matched: 1 });
    expect((await row(t, b.acme.number)).s).toBe('MATCHED');
    expect(readXlsxRows(xlsx())[1]).toEqual(['MUMA00001A', 'ACME & SONS', 46185, 125000, 12500]);
  });
  it('can be run again: a later, corrected file replaces earlier statuses', async () => {
    const t = await setup();
    const b = await books(t);
    await t.upload('meera', CSV);
    const fixed = CSV.replace('"5,000.00","5,000.00"', '"6,000.00","6,000.00"') + 'PUNJAB LIVE,PUNA00009Z,194J,15-Sep-2026,"80,000.00","8,000.00","8,000.00"\n';
    const r = await t.upload('meera', fixed);
    expect(r.json().counts).toMatchObject({ MATCHED: 3, TIMING_LAG: 1, MISMATCH: 0, MISSING_IN_26AS: 0 });
    expect((await row(t, b.sample.number)).s).toBe('MATCHED');
    expect((await row(t, b.punjab.number)).s).toBe('MATCHED');
    expect((await t.call('meera', 'GET', `/workspaces/${WB}/tds-imports`)).json().imports).toHaveLength(2);
  });
  it('can be pinned to a financial year', async () => {
    const t = await setup();
    const b = await books(t);
    const r = await t.upload('meera', CSV, '?fy=2025-26');
    expect(r.json().fy).toBe('2025-26');
    expect((await row(t, b.acme.number)).s).toBe('PENDING'); // a 2026-27 row is not judged by a 2025-26 import
    expect((await t.upload('meera', CSV, '?fy=26-27')).statusCode).toBe(400);
  });
  it('refuses files it cannot read, saying why', async () => {
    const t = await setup();
    await books(t);
    const bad = await t.upload('meera', 'hello there');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/does not look like a 26AS or AIS file/);
    const none = await t.upload('meera', 'TAN,Date,Amount Paid,Tax Deducted\nBADTAN,12-Jun-2026,100,10\n');
    expect(none.statusCode).toBe(400);
    expect(none.json().message).toMatch(/No TDS entries could be read.*No valid deductor TAN/);
    expect((await t.upload('meera', '{broken')).statusCode).toBe(400);
    expect((await t.upload('meera', '')).statusCode).toBe(400);
    expect((await t.pg.query(`SELECT 1 FROM tds_imports`)).rows).toHaveLength(0);
  });
  it('lets the audit log of imports be read but never changed', async () => {
    const t = await setup();
    await books(t);
    await t.upload('meera', CSV);
    await expect(t.pg.query(`DELETE FROM tds_imports`)).rejects.toThrow();
    await expect(t.pg.query(`UPDATE tds_ledger SET reconciliation_status = 'BOGUS'`)).rejects.toThrow();
  });
});
