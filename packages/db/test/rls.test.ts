import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, freshDb, ids, rejects, seed } from './harness.js';

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
  await seed(db);
}, 60_000);

const count = (userId: string, table: string, where = 'true') =>
  asUser(db, userId, async (q) => {
    const r = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`);
    return r.rows[0]!.n;
  });

describe('tenant isolation (US-00.05 AC-1)', () => {
  it('an outsider sees nothing from other workspaces', async () => {
    for (const t of ['gigs', 'gig_financials', 'invoices', 'clients_promoters', 'evidence_artifacts', 'workspaces'])
      expect(await count(ids.outsider, t, `workspace_id <> '${ids.wsOther}'`)).toBe(0);
  });
  it('an outsider cannot write into another workspace', async () => {
    const msg = await rejects(db, ids.outsider, `INSERT INTO gigs (workspace_id, title, event_date) VALUES ('${ids.wsBand}', 'x', '2027-01-01')`);
    expect(msg).toMatch(/row-level security/i);
  });
  it('without a user context nothing is visible', async () => {
    await db.exec(`SET ROLE app_user; SELECT set_config('app.user_id', '', false);`);
    const r = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM gigs');
    await db.exec('RESET ROLE');
    expect(r.rows[0]!.n).toBe(0);
  });
});

describe('permission matrix — gigs and Day Sheets', () => {
  it('SOLO sees all of their own workspace gigs', async () => {
    expect(await count(ids.arjun, 'gigs', `workspace_id = '${ids.wsSolo}'`)).toBe(1);
  });
  it('band ADMIN sees every gig in the band workspace', async () => {
    expect(await count(ids.meera, 'gigs')).toBe(2);
  });
  it('CREW sees only the gigs they are lined up for', async () => {
    expect(await count(ids.rohan, 'gigs')).toBe(1);
    expect(await count(ids.dev, 'gigs')).toBe(0); // member of the band but on no gig
  });
  it('CREW cannot create, edit or delete gigs', async () => {
    const changed = await asUser(db, ids.rohan, (q) => q.query(`UPDATE gigs SET title = 'hijack' WHERE gig_id = '${ids.gigPune}'`));
    expect(changed.affectedRows).toBe(0);
    expect(await rejects(db, ids.rohan, `INSERT INTO gigs (workspace_id, title, event_date) VALUES ('${ids.wsBand}', 'x', '2027-01-01')`)).toMatch(/row-level security/i);
  });
  it('CA cannot see gigs or Day Sheets', async () => {
    expect(await count(ids.ca, 'gigs')).toBe(0);
  });
});

describe('gross fee masking (US-00.06)', () => {
  it('CREW never sees gig_financials unless the admin shares the fee', async () => {
    expect(await count(ids.rohan, 'gig_financials')).toBe(0);
    await db.exec(`UPDATE gigs SET share_gross_fee_with_crew = true WHERE gig_id = '${ids.gigPune}'`);
    expect(await count(ids.rohan, 'gig_financials')).toBe(1);
    expect(await count(ids.dev, 'gig_financials')).toBe(0); // still not assigned
    await db.exec(`UPDATE gigs SET share_gross_fee_with_crew = false WHERE gig_id = '${ids.gigPune}'`);
  });
  it('ADMIN reads band financials; CA reads only the workspace they were invited to, and cannot write', async () => {
    expect(await count(ids.meera, 'gig_financials')).toBe(2);
    expect(await count(ids.ca, 'gig_financials')).toBe(1); // the solo workspace's single gig
    const r = await asUser(db, ids.ca, (q) => q.query(`UPDATE gig_financials SET gross_fee_paise = 1`));
    expect(r.affectedRows).toBe(0);
  });
});

describe('own payout split (US-00.06 AC-3)', () => {
  it('crew see only their own payout line', async () => {
    expect(await count(ids.rohan, 'gig_lineup_splits')).toBe(1);
    expect(await count(ids.rohan, 'gig_lineup_splits', `user_id <> '${ids.rohan}'`)).toBe(0);
  });
  it('crew can accept or decline but cannot change money', async () => {
    await asUser(db, ids.rohan, (q) => q.exec(`UPDATE gig_lineup_splits SET offer_status = 'ACCEPTED' WHERE user_id = '${ids.rohan}'`));
    const msg = await rejects(db, ids.rohan, `UPDATE gig_lineup_splits SET payout_paise = 99999999 WHERE user_id = '${ids.rohan}'`);
    expect(msg).toMatch(/CREW_COLUMN_LOCK/);
  });
  it('crew cannot touch another member\'s line', async () => {
    const r = await asUser(db, ids.rohan, (q) => q.query(`UPDATE gig_lineup_splits SET offer_status = 'DECLINED' WHERE user_id = '${ids.arjun}'`));
    expect(r.affectedRows).toBe(0);
  });
});

describe('finance and evidence are hidden from crew', () => {
  it('crew see no invoices, TDS, clients or evidence', async () => {
    for (const t of ['invoices', 'tds_ledger', 'clients_promoters', 'evidence_artifacts']) expect(await count(ids.rohan, t)).toBe(0);
  });
  it('admin sees invoices, clients and evidence', async () => {
    expect(await count(ids.meera, 'invoices')).toBe(1);
    expect(await count(ids.meera, 'clients_promoters')).toBe(1);
    expect(await count(ids.meera, 'evidence_artifacts')).toBe(1);
  });
  it('CA can read the invoice register of the workspace they are invited to — but never evidence', async () => {
    await db.exec(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${ids.wsBand}', '${ids.ca}', 'ROLE_CA_READONLY')`);
    expect(await count(ids.ca, 'invoices')).toBe(1);
    expect(await count(ids.ca, 'clients_promoters')).toBe(1);
    expect(await count(ids.ca, 'evidence_artifacts')).toBe(0);
    const r = await asUser(db, ids.ca, (q) => q.query(`UPDATE invoices SET status = 'PAID'`));
    expect(r.affectedRows).toBe(0);
  });
  it('only one CA seat per workspace', async () => {
    const msg = await rejects(db, ids.meera, `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${ids.wsBand}', '${ids.dev}', 'ROLE_CA_READONLY')`);
    expect(msg).toMatch(/one_ca_per_workspace|duplicate key/i);
  });
});

describe('profile and directory privacy', () => {
  it('a user can read only their own profile row', async () => {
    expect(await count(ids.arjun, 'users')).toBe(1);
  });
  it('teammates appear in member_directory without PAN/bank/DOB', async () => {
    const r = await asUser(db, ids.rohan, (q) => q.query(`SELECT * FROM member_directory WHERE workspace_id = '${ids.wsBand}'`));
    expect(r.rows.length).toBe(5); // Meera, Arjun, Rohan, Dev + the CA added earlier
    expect(Object.keys(r.rows[0] as object)).not.toContain('pan_encrypted');
    expect(Object.keys(r.rows[0] as object)).not.toContain('dob');
  });
});

describe('hash chain and append-only rules (US-09.01, NFR-05)', () => {
  it('evidence hash and object key cannot be changed, even by an admin', async () => {
    expect(await rejects(db, ids.meera, `UPDATE evidence_artifacts SET sha256_hex = '${'0'.repeat(64)}'`)).toMatch(/EVIDENCE_IMMUTABLE/);
  });
  it('evidence cannot be deleted', async () => {
    const msg = await rejects(db, ids.meera, `DELETE FROM evidence_artifacts`);
    expect(msg).toMatch(/permission denied|EVIDENCE_APPEND_ONLY/i);
  });
  it('even the system role cannot delete evidence or rewrite its hash', async () => {
    await expect(db.exec(`DELETE FROM evidence_artifacts`)).rejects.toThrow(/EVIDENCE_APPEND_ONLY/);
    await expect(db.exec(`UPDATE evidence_artifacts SET sha256_hex = '${'1'.repeat(64)}'`)).rejects.toThrow(/EVIDENCE_IMMUTABLE/);
  });
  it('a malformed hash is rejected', async () => {
    await expect(
      db.exec(`INSERT INTO evidence_artifacts (workspace_id, source_channel, raw_object_key, sha256_hex) VALUES ('${ids.wsBand}', 'APP', 'k2', 'abc')`),
    ).rejects.toThrow();
  });
  it('approving or archiving a draft is still allowed', async () => {
    await asUser(db, ids.meera, (q) => q.exec(`UPDATE evidence_artifacts SET approval_status = 'APPROVED', gig_id = '${ids.gigPune}'`));
  });
  it('a duplicate webhook delivery cannot create a second artifact (idempotency)', async () => {
    await expect(
      db.exec(`INSERT INTO evidence_artifacts (workspace_id, source_channel, raw_object_key, sha256_hex, source_webhook_id)
               VALUES ('${ids.wsBand}', 'WHATSAPP', 'evidence/other', '${'2'.repeat(64)}', 'wamid.1')`),
    ).rejects.toThrow(/unique|duplicate/i);
  });
});

describe('issued invoices are immutable (US-07.07 AC-4)', () => {
  it('cannot change an issued invoice or delete it', async () => {
    expect(await rejects(db, ids.meera, `UPDATE invoices SET gross_total_paise = 1`)).toMatch(/ISSUED_INVOICE_IMMUTABLE/);
    expect(await rejects(db, ids.meera, `DELETE FROM invoices`)).toMatch(/ISSUED_INVOICE_IMMUTABLE/);
  });
  it('payment status may still move', async () => {
    await asUser(db, ids.meera, (q) => q.exec(`UPDATE invoices SET status = 'PARTIALLY_PAID'`));
  });
  it('a credit note must reference an original invoice', async () => {
    await expect(
      db.exec(`INSERT INTO invoices (workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type, document_title, sac_code,
        pos_state_code, taxable_paise, gross_total_paise, net_receivable_paise, due_date)
        VALUES ('${ids.wsBand}', '${ids.client}', '2026-27', 'CN-001', '2026-12-01', 'CREDIT_NOTE', 'CREDIT_NOTE', '999631', '27', -1, -1, -1, '2026-12-01')`),
    ).rejects.toThrow();
  });
  it('invoice numbers are unique per workspace and FY', async () => {
    await expect(
      db.exec(`INSERT INTO invoices (workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type, document_title, sac_code,
        pos_state_code, taxable_paise, gross_total_paise, net_receivable_paise, due_date)
        VALUES ('${ids.wsBand}', '${ids.client}', '2026-27', 'INV-2026-27/048', '2026-12-01', 'FULL', 'TAX_INVOICE', '999631', '27', 1, 1, 1, '2026-12-01')`),
    ).rejects.toThrow(/unique|duplicate/i);
  });
});

describe('DPDP (EP-01)', () => {
  const adult = `INSERT INTO users (phone_e164, dob) VALUES ('+919820009999', `;
  it('blocks under-18 sign-up at the database (US-01.02)', async () => {
    await expect(db.exec(`${adult} (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '17 years 11 months')`)).rejects.toThrow(/AGE_GATE/);
  });
  it('allows someone exactly 18', async () => {
    await db.exec(`${adult} (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '18 years')`);
  });
  it('consent log is append-only and per-user', async () => {
    await asUser(db, ids.arjun, (q) =>
      q.exec(`INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${ids.arjun}', 'CORE_ACCOUNT', 'v1', 'en', 'GRANTED')`),
    );
    await asUser(db, ids.arjun, (q) =>
      q.exec(`INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${ids.arjun}', 'INGESTION_AI', 'v1', 'hi', 'GRANTED')`),
    );
    await asUser(db, ids.arjun, (q) =>
      q.exec(`INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${ids.arjun}', 'INGESTION_AI', 'v1', 'hi', 'WITHDRAWN')`),
    );
    expect(await rejects(db, ids.arjun, `UPDATE dpdp_consent_logs SET action = 'GRANTED'`)).toMatch(/permission denied/i);
    expect(await rejects(db, ids.arjun, `DELETE FROM dpdp_consent_logs`)).toMatch(/permission denied/i);
    await expect(db.exec(`DELETE FROM dpdp_consent_logs`)).rejects.toThrow(/APPEND_ONLY/);
    const r = await asUser(db, ids.arjun, (q) => q.query<{ purpose_code: string; action: string }>(`SELECT purpose_code, action FROM current_consents ORDER BY purpose_code`));
    expect(r.rows).toEqual([
      { purpose_code: 'CORE_ACCOUNT', action: 'GRANTED' },
      { purpose_code: 'INGESTION_AI', action: 'WITHDRAWN' },
    ]);
  });
  it("a user cannot read or write another user's consent rows", async () => {
    expect(await count(ids.rohan, 'dpdp_consent_logs')).toBe(0);
    expect(await rejects(db, ids.rohan, `INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action) VALUES ('${ids.arjun}', 'CORE_ACCOUNT', 'v1', 'en', 'WITHDRAWN')`)).toMatch(/row-level security/i);
  });
});

describe('workspace bootstrap and membership management', () => {
  it('a new user creates a workspace and becomes its first member', async () => {
    await asUser(db, ids.dev, async (q) => {
      await q.exec(`INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('00000000-0000-0000-0000-0000000000b9', 'SOLO', 'Dev solo', '${ids.dev}')`);
      await q.exec(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('00000000-0000-0000-0000-0000000000b9', '${ids.dev}', 'ROLE_SOLO')`);
    });
    expect(await count(ids.dev, 'workspaces')).toBe(2);
  });
  it('nobody can create a workspace owned by someone else', async () => {
    expect(await rejects(db, ids.dev, `INSERT INTO workspaces (type, name, owner_user_id) VALUES ('BAND', 'Fake', '${ids.arjun}')`)).toMatch(/row-level security/i);
  });
  it('crew cannot invite members or change roles; admin can', async () => {
    expect(await rejects(db, ids.rohan, `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${ids.wsBand}', '${ids.outsider}', 'ROLE_ADMIN')`)).toMatch(/row-level security/i);
    await asUser(db, ids.meera, (q) => q.exec(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${ids.wsBand}', '${ids.outsider}', 'ROLE_CREW')`));
  });
});
