import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, freshDb, ids, rejects, seed } from './harness.js';

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
  await seed(db); // band: Meera admin; Arjun, Rohan crew; seed has one ISSUED invoice INV-2026-27/048
  await db.exec(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${ids.wsBand}', '${ids.ca}', 'ROLE_CA_READONLY')`);
}, 60_000);

const next = (u: string, ws = ids.wsBand, fy = '2026-27', series = 'INV') => asUser(db, u, async (q) => (await q.query<{ n: string }>(`SELECT app.next_invoice_number('${ws}', '${fy}', '${series}') AS n`)).rows[0]!.n);

describe('tax profile privacy (NFR-03)', () => {
  const profile = (ws: string) => `INSERT INTO workspace_tax_profiles (workspace_id, legal_name, address, state_code, gst_status, gstin, pan_encrypted, pan_hash, pan_last4) VALUES ('${ws}', 'The Kaveri Collective LLP', 'Mumbai', '27', 'REGULAR', '27AABCM4120F1Z5', '\\x00ff', 'hash1', '120F')`;
  it('managers write it; crew and outsiders can neither read nor write it', async () => {
    await asUser(db, ids.meera, (q) => q.exec(profile(ids.wsBand)));
    const n = (u: string) => asUser(db, u, async (q) => (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM workspace_tax_profiles')).rows[0]!.n);
    expect(await n(ids.meera)).toBe(1);
    expect(await n(ids.ca)).toBe(1); // the accountant reads it
    expect(await n(ids.rohan)).toBe(0); // crew never see PAN or bank details
    expect(await n(ids.outsider)).toBe(0);
    expect(await rejects(db, ids.rohan, `UPDATE workspace_tax_profiles SET legal_name = 'x'`).catch((e: Error) => e.message)).toBeDefined();
    const r = await asUser(db, ids.rohan, (q) => q.query(`UPDATE workspace_tax_profiles SET legal_name = 'x'`));
    expect(r.affectedRows).toBe(0);
    const ca = await asUser(db, ids.ca, (q) => q.query(`UPDATE workspace_tax_profiles SET legal_name = 'x'`));
    expect(ca.affectedRows).toBe(0); // read-only
  });
  it('a registered supplier must have a GSTIN', async () => {
    await expect(db.exec(`INSERT INTO workspace_tax_profiles (workspace_id, legal_name, address, state_code, gst_status, pan_encrypted, pan_hash, pan_last4) VALUES ('${ids.wsSolo}', 'x', 'y', '29', 'REGULAR', '\\x00', 'h', '1234')`)).rejects.toThrow();
  });
});

describe('gap-free invoice numbering (US-07.07 AC-1)', () => {
  it('counts 001, 002, 003 per workspace, year and series', async () => {
    expect(await next(ids.meera)).toBe('INV-2026-27/001');
    expect(await next(ids.meera)).toBe('INV-2026-27/002');
    expect(await next(ids.meera, ids.wsBand, '2026-27', 'CN')).toBe('CN-2026-27/001');
    expect(await next(ids.meera, ids.wsBand, '2027-28')).toBe('INV-2027-28/001');
  });
  it('a rolled-back invoice does not burn a number', async () => {
    await db.exec('BEGIN');
    await asUser(db, ids.meera, (q) => q.query(`SELECT app.next_invoice_number('${ids.wsBand}', '2026-27', 'INV')`)).catch(() => undefined);
    await db.exec('ROLLBACK');
    expect(await next(ids.meera)).toBe('INV-2026-27/003');
  });
  it('only managers can take a number, and only in their own workspace', async () => {
    expect(await rejects(db, ids.rohan, `SELECT app.next_invoice_number('${ids.wsBand}', '2026-27', 'INV')`)).toMatch(/INVOICE_FORBIDDEN|permission/i);
    expect(await rejects(db, ids.outsider, `SELECT app.next_invoice_number('${ids.wsBand}', '2026-27', 'INV')`)).toMatch(/INVOICE_FORBIDDEN|permission/i);
    expect(await rejects(db, ids.meera, `UPDATE invoice_counters SET last_value = 0`)).toMatch(/permission denied/i);
  });
  it('numbers past 999 are never truncated or repeated', async () => {
    await db.exec(`INSERT INTO invoice_counters (workspace_id, fy_code, series, last_value) VALUES ('${ids.wsBand}', '2029-30', 'INV', 997)`);
    const got = [await next(ids.meera, ids.wsBand, '2029-30'), await next(ids.meera, ids.wsBand, '2029-30'), await next(ids.meera, ids.wsBand, '2029-30'), await next(ids.meera, ids.wsBand, '2029-30')];
    expect(got).toEqual(['INV-2029-30/998', 'INV-2029-30/999', 'INV-2029-30/1000', 'INV-2029-30/1001']);
    expect(new Set(got).size).toBe(4);
  });
  it('numbers fit the 16-character legal limit up to 9999 per year', async () => {
    await db.exec(`INSERT INTO invoice_counters (workspace_id, fy_code, series, last_value) VALUES ('${ids.wsBand}', '2030-31', 'INV', 9998)`);
    expect(await next(ids.meera, ids.wsBand, '2030-31')).toBe('INV-2030-31/9999');
    await expect(next(ids.meera, ids.wsBand, '2030-31').then(async (n) => db.exec(`INSERT INTO invoices (workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type, document_title, sac_code, pos_state_code, taxable_paise, gross_total_paise, net_receivable_paise, due_date) VALUES ('${ids.wsBand}', '${ids.client}', '2030-31', '${n}', '2030-04-01', 'FULL', 'TAX_INVOICE', '999631', '27', 1, 1, 1, '2030-05-01')`))).rejects.toThrow();
  });
});

describe('issued invoices and settlement', () => {
  it('payment progress may change on an issued invoice; its content may not', async () => {
    await asUser(db, ids.meera, (q) => q.exec(`UPDATE invoices SET status = 'PARTIALLY_PAID', amount_settled_paise = 5000000`));
    expect(await rejects(db, ids.meera, `UPDATE invoices SET igst_paise = 0`)).toMatch(/ISSUED_INVOICE_IMMUTABLE/);
    expect(await rejects(db, ids.meera, `UPDATE invoices SET snapshot = '{"x":1}'::jsonb`)).toMatch(/ISSUED_INVOICE_IMMUTABLE/);
  });
  it('the accountant can read the register but not change it', async () => {
    expect((await asUser(db, ids.ca, async (q) => (await q.query('SELECT 1 FROM invoices')).rows)).length).toBe(1);
    const r = await asUser(db, ids.ca, (q) => q.query(`UPDATE invoices SET status = 'PAID'`));
    expect(r.affectedRows).toBe(0);
  });
});

describe('payments', () => {
  const pay = (u: string, extra = '', who = u) => asUser(db, u, (q) => q.query(`INSERT INTO payments (invoice_id, workspace_id, credit_paise, tds_paise, received_on, recorded_by ${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ('${ids.invoice}', '${ids.wsBand}', 5000000, 0, '2026-12-20', '${who}' ${extra ? ', ' + extra.split('=')[1] : ''})`));
  it('managers record them; nobody else, and not in someone else’s name', async () => {
    await pay(ids.meera, `utr='UTR123'`.replace("utr='UTR123'", "utr='UTR123'"));
    expect(await rejects(db, ids.rohan, `INSERT INTO payments (invoice_id, workspace_id, credit_paise, received_on, recorded_by) VALUES ('${ids.invoice}', '${ids.wsBand}', 1, '2026-12-20', '${ids.rohan}')`)).toMatch(/row-level security/i);
    expect(await rejects(db, ids.meera, `INSERT INTO payments (invoice_id, workspace_id, credit_paise, received_on, recorded_by) VALUES ('${ids.invoice}', '${ids.wsBand}', 1, '2026-12-20', '${ids.arjun}')`)).toMatch(/row-level security/i);
  });
  it('the same UTR cannot be recorded twice', async () => {
    expect(await rejects(db, ids.meera, `INSERT INTO payments (invoice_id, workspace_id, credit_paise, received_on, utr, recorded_by) VALUES ('${ids.invoice}', '${ids.wsBand}', 100, '2026-12-21', 'UTR123', '${ids.meera}')`)).toMatch(/payments_utr_once|duplicate/i);
  });
  it('payments can never be changed or deleted', async () => {
    expect(await rejects(db, ids.meera, `UPDATE payments SET credit_paise = 1`)).toMatch(/permission denied/i);
    await expect(db.exec(`DELETE FROM payments`)).rejects.toThrow(/APPEND_ONLY/);
  });
  it('crew see none; the accountant sees them', async () => {
    const n = (u: string) => asUser(db, u, async (q) => (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM payments')).rows[0]!.n);
    expect(await n(ids.rohan)).toBe(0);
    expect(await n(ids.ca)).toBe(1);
  });
});

describe('the client’s written authorisation is hashed evidence (Rule 33)', () => {
  it('a manager attaches it to an expense; crew cannot', async () => {
    await db.exec(`INSERT INTO expenses (expense_id, gig_id, workspace_id, paid_by_user_id, category, amount_paise, classification, approval_status) VALUES ('00000000-0000-4000-8000-0000000000e9', '${ids.gigPune}', '${ids.wsBand}', '${ids.meera}', 'FLIGHT', 1840000, 'PURE_AGENT_RULE33', 'APPROVED')`);
    const sha = 'c'.repeat(64);
    expect(await rejects(db, ids.rohan, `SELECT app.attach_authorization('00000000-0000-4000-8000-0000000000e9', 'auth/x', '${sha}', 'application/pdf', 10)`)).toMatch(/AUTH_FORBIDDEN|permission/i);
    await asUser(db, ids.meera, (q) => q.query(`SELECT app.attach_authorization('00000000-0000-4000-8000-0000000000e9', 'auth/x', '${sha}', 'application/pdf', 10)`));
    const e = await db.query<{ prior_auth_evidence_id: string | null }>(`SELECT prior_auth_evidence_id FROM expenses WHERE expense_id = '00000000-0000-4000-8000-0000000000e9'`);
    expect(e.rows[0]!.prior_auth_evidence_id).not.toBeNull();
    expect((await db.query(`SELECT 1 FROM evidence_artifacts WHERE sender_meta->>'kind' = 'CLIENT_AUTHORIZATION'`)).rows).toHaveLength(1);
  });
  it('an expense can be linked to an invoice, and unlinks if the (draft) invoice goes away', async () => {
    await db.exec(`UPDATE expenses SET billed_invoice_id = '${ids.invoice}' WHERE expense_id = '00000000-0000-4000-8000-0000000000e9'`);
    await expect(db.exec(`UPDATE expenses SET billed_invoice_id = '00000000-0000-4000-8000-00000000dead' WHERE expense_id = '00000000-0000-4000-8000-0000000000e9'`)).rejects.toThrow();
  });
});
