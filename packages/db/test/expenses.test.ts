import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, freshDb, ids, rejects, seed } from './harness.js';

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
  await seed(db); // Pune gig lineup: Rohan (FOH) and Arjun; Dev is crew but NOT on the gig; Meera is the admin
}, 60_000);

const expense = (as: string, who: string, extra = '', status = 'SUBMITTED', gig = ids.gigPune, ws = ids.wsBand) =>
  asUser(db, as, (q) => q.query<{ expense_id: string }>(
    `INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, amount_paise, classification, approval_status ${extra ? ', ' + extra.split('=')[0] : ''})
     VALUES ('${gig}', '${ws}', '${who}', 'CAB_TOLL', 425000, 'LANDED_COST', '${status}' ${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING expense_id`));

describe('crew expenses', () => {
  it('crew can submit their own expense for a gig they are on', async () => {
    expect((await expense(ids.rohan, ids.rohan)).rows).toHaveLength(1);
  });
  it('but not for someone else, not for a gig they are not on, and never pre-approved', async () => {
    expect(await rejects(db, ids.rohan, `INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, amount_paise, classification) VALUES ('${ids.gigPune}', '${ids.wsBand}', '${ids.arjun}', 'MEALS', 100, 'LANDED_COST')`)).toMatch(/row-level security/i);
    expect(await rejects(db, ids.dev, `INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, amount_paise, classification) VALUES ('${ids.gigPune}', '${ids.wsBand}', '${ids.dev}', 'MEALS', 100, 'LANDED_COST')`)).toMatch(/row-level security/i);
    expect(await rejects(db, ids.rohan, `INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, amount_paise, classification, approval_status) VALUES ('${ids.gigPune}', '${ids.wsBand}', '${ids.rohan}', 'MEALS', 100, 'LANDED_COST', 'APPROVED')`)).toMatch(/row-level security/i);
  });
  it('crew see only their own expenses; the admin sees all', async () => {
    await expense(ids.meera, ids.meera, '', 'APPROVED');
    const n = (u: string) => asUser(db, u, async (q) => (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM expenses')).rows[0]!.n);
    expect(await n(ids.rohan)).toBe(1);
    expect(await n(ids.arjun)).toBe(0);
    expect(await n(ids.meera)).toBe(2);
  });
  it('crew can fix their own submitted expense but cannot approve it', async () => {
    await asUser(db, ids.rohan, (q) => q.exec(`UPDATE expenses SET amount_paise = 450000 WHERE paid_by_user_id = '${ids.rohan}'`));
    const r = await asUser(db, ids.rohan, (q) => q.query(`UPDATE expenses SET approval_status = 'APPROVED' WHERE paid_by_user_id = '${ids.rohan}'`).catch((e: Error) => e));
    expect(r instanceof Error ? r.message : 'no error').toMatch(/row-level security/i);
  });
  it('the admin approves; after that crew can no longer change or withdraw it', async () => {
    await asUser(db, ids.meera, (q) => q.exec(`UPDATE expenses SET approval_status = 'APPROVED' WHERE paid_by_user_id = '${ids.rohan}'`));
    const upd = await asUser(db, ids.rohan, (q) => q.query(`UPDATE expenses SET amount_paise = 1 WHERE paid_by_user_id = '${ids.rohan}'`));
    expect(upd.affectedRows).toBe(0);
    const del = await asUser(db, ids.rohan, (q) => q.query(`DELETE FROM expenses WHERE paid_by_user_id = '${ids.rohan}'`));
    expect(del.affectedRows).toBe(0);
  });
  it('a submitted expense can be withdrawn by its owner', async () => {
    const e = await expense(ids.arjun, ids.arjun);
    const del = await asUser(db, ids.arjun, (q) => q.query(`DELETE FROM expenses WHERE expense_id = '${e.rows[0]!.expense_id}'`));
    expect(del.affectedRows).toBe(1);
  });
  it('rejects nonsense: GST above the amount, unknown category, zero amount', async () => {
    await expect(db.exec(`INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, amount_paise, gst_paise, classification) VALUES ('${ids.gigPune}', '${ids.wsBand}', '${ids.meera}', 'MEALS', 100, 500, 'LANDED_COST')`)).rejects.toThrow();
    await expect(db.exec(`INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, amount_paise, classification) VALUES ('${ids.gigPune}', '${ids.wsBand}', '${ids.meera}', 'YACHT', 100, 'LANDED_COST')`)).rejects.toThrow();
    await expect(db.exec(`INSERT INTO expenses (gig_id, workspace_id, paid_by_user_id, category, amount_paise, classification) VALUES ('${ids.gigPune}', '${ids.wsBand}', '${ids.meera}', 'MEALS', 0, 'LANDED_COST')`)).rejects.toThrow();
  });
});

describe('receipts are hashed evidence', () => {
  const sha = 'a'.repeat(64);
  const attach = (u: string, expenseId: string, key = 'receipts/r1') => asUser(db, u, (q) => q.query(`SELECT app.attach_receipt('${expenseId}', '${key}', '${sha}', 'image/jpeg', 1234)`));
  it('the owner can attach a receipt; it lands in the evidence ledger and on the expense', async () => {
    const e = (await expense(ids.arjun, ids.arjun)).rows[0]!.expense_id;
    await attach(ids.arjun, e);
    const row = await db.query<{ receipt_object_key: string; receipt_content_type: string }>(`SELECT receipt_object_key, receipt_content_type FROM expenses WHERE expense_id = '${e}'`);
    expect(row.rows[0]).toEqual({ receipt_object_key: 'receipts/r1', receipt_content_type: 'image/jpeg' });
    const ev = await db.query<{ sha256_hex: string; source_channel: string }>(`SELECT sha256_hex, source_channel FROM evidence_artifacts WHERE raw_object_key = 'receipts/r1'`);
    expect(ev.rows).toEqual([{ sha256_hex: sha, source_channel: 'APP' }]);
  });
  it('someone else’s crew cannot attach to it; an admin can', async () => {
    const e = (await expense(ids.arjun, ids.arjun)).rows[0]!.expense_id;
    expect(await rejects(db, ids.rohan, `SELECT app.attach_receipt('${e}', 'receipts/x', '${sha}', 'image/png', 1)`)).toMatch(/RECEIPT_FORBIDDEN|permission/i);
    await attach(ids.meera, e, 'receipts/by-admin');
  });
  it('after approval the owner can no longer swap the receipt', async () => {
    const e = (await expense(ids.arjun, ids.arjun)).rows[0]!.expense_id;
    await db.exec(`UPDATE expenses SET approval_status = 'APPROVED' WHERE expense_id = '${e}'`);
    expect(await rejects(db, ids.arjun, `SELECT app.attach_receipt('${e}', 'receipts/swap', '${sha}', 'image/png', 1)`)).toMatch(/RECEIPT_FORBIDDEN|permission/i);
  });
  it('the evidence record cannot be altered afterwards', async () => {
    await expect(db.exec(`UPDATE evidence_artifacts SET sha256_hex = '${'b'.repeat(64)}' WHERE raw_object_key = 'receipts/r1'`)).rejects.toThrow(/EVIDENCE_IMMUTABLE/);
  });
});

describe('gear and travel', () => {
  it('gear is private to its owner', async () => {
    await asUser(db, ids.arjun, (q) => q.exec(`INSERT INTO gear_items (user_id, name, weight_grams) VALUES ('${ids.arjun}', 'Strat in ATA case', 11500)`));
    const n = (u: string) => asUser(db, u, async (q) => (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM gear_items')).rows[0]!.n);
    expect(await n(ids.arjun)).toBe(1);
    expect(await n(ids.meera)).toBe(0);
    expect(await rejects(db, ids.rohan, `INSERT INTO gear_items (user_id, name, weight_grams) VALUES ('${ids.arjun}', 'x', 100)`)).toMatch(/row-level security/i);
    await expect(db.exec(`INSERT INTO gear_items (user_id, name, weight_grams) VALUES ('${ids.arjun}', 'x', 0)`)).rejects.toThrow();
  });
  it('crew can add and remove their own travel for a gig they are on, not for others or other gigs', async () => {
    const leg = (who: string, gig = ids.gigPune) => `INSERT INTO travel_legs (gig_id, workspace_id, traveler_user_id, mode, carrier_code, flight_number) VALUES ('${gig}', '${ids.wsBand}', '${who}', 'FLIGHT', '6E', '6142')`;
    await asUser(db, ids.rohan, (q) => q.exec(leg(ids.rohan)));
    expect(await rejects(db, ids.rohan, leg(ids.arjun))).toMatch(/row-level security/i);
    expect(await rejects(db, ids.dev, leg(ids.dev))).toMatch(/row-level security/i);
    expect(await rejects(db, ids.rohan, leg(ids.rohan, ids.gigGoa))).toMatch(/row-level security/i);
    const del = await asUser(db, ids.rohan, (q) => q.query(`DELETE FROM travel_legs WHERE traveler_user_id = '${ids.rohan}'`));
    expect(del.affectedRows).toBe(1);
  });
});
