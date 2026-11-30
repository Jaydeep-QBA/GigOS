import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, freshDb, ids, rejects, seed } from './harness.js';

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
  await seed(db); // band: Meera admin; Arjun, Rohan, Dev crew. Phones +91982000000N
}, 60_000);

const KABIR = '00000000-0000-4000-8000-0000000000f1';
const LATE = '00000000-0000-4000-8000-0000000000f2';
const PASS = '00000000-0000-4000-8000-0000000000f3';
const CA1 = '00000000-0000-4000-8000-0000000000f4';
const CA2 = '00000000-0000-4000-8000-0000000000f5';

const invite = (by: string, phone: string, role = 'ROLE_CREW', ws = ids.wsBand) =>
  asUser(db, by, (q) => q.query<{ invite_id: string }>(`INSERT INTO invitations (workspace_id, phone_e164, role, invited_by) VALUES ('${ws}', '${phone}', '${role}', '${by}') RETURNING invite_id`));
const mine = (u: string) => asUser(db, u, async (q) => (await q.query<{ invite_id: string; ws_name: string; role: string }>('SELECT * FROM app.my_invitations()')).rows);
const newUser = (id: string, phone: string, name: string) => db.exec(`INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${id}', '${phone}', '${name}', '1995-01-01')`);

describe('inviting (US-00.04)', () => {
  it('admins can invite; crew and outsiders cannot', async () => {
    expect((await invite(ids.meera, '+919820000099')).rows).toHaveLength(1);
    expect(await rejects(db, ids.rohan, `INSERT INTO invitations (workspace_id, phone_e164, role, invited_by) VALUES ('${ids.wsBand}', '+919820000098', 'ROLE_ADMIN', '${ids.rohan}')`)).toMatch(/row-level security/i);
    expect(await rejects(db, ids.outsider, `INSERT INTO invitations (workspace_id, phone_e164, role, invited_by) VALUES ('${ids.wsBand}', '+919820000097', 'ROLE_CREW', '${ids.outsider}')`)).toMatch(/row-level security/i);
  });
  it('cannot invite in someone else’s name, or as the solo role', async () => {
    expect(await rejects(db, ids.meera, `INSERT INTO invitations (workspace_id, phone_e164, role, invited_by) VALUES ('${ids.wsBand}', '+919820000096', 'ROLE_CREW', '${ids.arjun}')`)).toMatch(/row-level security/i);
    await expect(db.exec(`INSERT INTO invitations (workspace_id, phone_e164, role, invited_by) VALUES ('${ids.wsBand}', '+919820000095', 'ROLE_SOLO', '${ids.meera}')`)).rejects.toThrow();
  });
  it('one open invitation per number, and one open accountant invitation', async () => {
    expect(await rejects(db, ids.meera, `INSERT INTO invitations (workspace_id, phone_e164, role, invited_by) VALUES ('${ids.wsBand}', '+919820000099', 'ROLE_CREW', '${ids.meera}')`)).toMatch(/one_pending_invite|duplicate/i);
    await invite(ids.meera, '+919820000091', 'ROLE_CA_READONLY');
    expect(await rejects(db, ids.meera, `INSERT INTO invitations (workspace_id, phone_e164, role, invited_by) VALUES ('${ids.wsBand}', '+919820000092', 'ROLE_CA_READONLY', '${ids.meera}')`)).toMatch(/one_pending_ca_invite|duplicate/i);
  });
  it('only managers see invitations; managers cannot edit delivery fields', async () => {
    const count = (u: string) => asUser(db, u, async (q) => (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM invitations')).rows[0]!.n);
    expect(await count(ids.meera)).toBe(2);
    expect(await count(ids.rohan)).toBe(0);
    expect(await rejects(db, ids.meera, `UPDATE invitations SET delivery_status = 'SENT'`)).toMatch(/permission denied/i);
  });
  it('can ask whether a number is already a member — managers only', async () => {
    const ask = (u: string, phone: string) => asUser(db, u, async (q) => (await q.query<{ r: boolean }>(`SELECT app.phone_is_member('${ids.wsBand}', '${phone}') AS r`)).rows[0]!.r);
    expect(await ask(ids.meera, '+919820000003')).toBe(true); // Rohan
    expect(await ask(ids.meera, '+919820000099')).toBe(false);
    expect(await ask(ids.rohan, '+919820000002')).toBe(false); // crew learn nothing
  });
});

describe('accepting (identity = the verified phone number)', () => {
  it('shows only invitations addressed to my number, and joins me with the offered role', async () => {
    await newUser(KABIR, '+919820000099', 'Kabir');
    const list = await mine(KABIR);
    expect(list.map((i) => [i.ws_name, i.role])).toEqual([['The Kaveri Collective', 'ROLE_CREW']]);
    expect(await mine(ids.rohan)).toEqual([]);
    await asUser(db, KABIR, (q) => q.query(`SELECT app.accept_invitation('${list[0]!.invite_id}')`));
    expect((await db.query<{ role: string }>(`SELECT role FROM workspace_members WHERE user_id = '${KABIR}'`)).rows).toEqual([{ role: 'ROLE_CREW' }]);
    expect(await mine(KABIR)).toEqual([]);
    expect(await asUser(db, KABIR, async (q) => (await q.query('SELECT 1 FROM workspaces WHERE workspace_id = $1', [ids.wsBand])).rows)).toHaveLength(1);
  });
  it('someone else cannot accept or decline it, and it cannot be accepted twice', async () => {
    const id = (await db.query<{ invite_id: string }>(`SELECT invite_id FROM invitations WHERE phone_e164 = '+919820000091'`)).rows[0]!.invite_id;
    expect(await rejects(db, ids.rohan, `SELECT app.accept_invitation('${id}')`)).toMatch(/INVITE_INVALID/);
    expect(await rejects(db, ids.rohan, `SELECT app.decline_invitation('${id}')`)).toMatch(/INVITE_INVALID/);
    const done = (await db.query<{ invite_id: string }>(`SELECT invite_id FROM invitations WHERE status = 'ACCEPTED'`)).rows[0]!.invite_id;
    expect(await rejects(db, KABIR, `SELECT app.accept_invitation('${done}')`)).toMatch(/INVITE_INVALID/);
  });
  it('an expired invitation is not available', async () => {
    await newUser(LATE, '+919820000088', 'Late');
    await db.exec(`INSERT INTO invitations (workspace_id, phone_e164, role, invited_by, expires_at) VALUES ('${ids.wsBand}', '+919820000088', 'ROLE_CREW', '${ids.meera}', now() - interval '1 day')`);
    expect(await mine(LATE)).toEqual([]);
  });
  it('declining closes it, and an admin may invite them again later', async () => {
    await newUser(PASS, '+919820000077', 'Pass');
    await invite(ids.meera, '+919820000077');
    const [i] = await mine(PASS);
    await asUser(db, PASS, (q) => q.query(`SELECT app.decline_invitation('${i!.invite_id}')`));
    expect(await mine(PASS)).toEqual([]);
    await invite(ids.meera, '+919820000077');
  });
  it('the accountant seat can be taken only once', async () => {
    await newUser(CA1, '+919820000091', 'CA One');
    const [i] = await mine(CA1);
    await asUser(db, CA1, (q) => q.query(`SELECT app.accept_invitation('${i!.invite_id}')`));
    await newUser(CA2, '+919820000066', 'CA Two');
    await invite(ids.meera, '+919820000066', 'ROLE_CA_READONLY');
    const [j] = await mine(CA2);
    await expect(asUser(db, CA2, (q) => q.query(`SELECT app.accept_invitation('${j!.invite_id}')`))).rejects.toThrow(/one_ca_per_workspace|duplicate/i);
  });
});

describe('membership rules', () => {
  it('the last admin cannot be demoted or removed, even by themselves', async () => {
    expect(await rejects(db, ids.meera, `UPDATE workspace_members SET role = 'ROLE_CREW' WHERE user_id = '${ids.meera}' AND workspace_id = '${ids.wsBand}'`)).toMatch(/LAST_ADMIN/);
    expect(await rejects(db, ids.meera, `DELETE FROM workspace_members WHERE user_id = '${ids.meera}' AND workspace_id = '${ids.wsBand}'`)).toMatch(/LAST_ADMIN/);
  });
  it('with a second admin the first may step down', async () => {
    await asUser(db, ids.meera, (q) => q.exec(`UPDATE workspace_members SET role = 'ROLE_ADMIN' WHERE user_id = '${ids.arjun}' AND workspace_id = '${ids.wsBand}'`));
    await asUser(db, ids.meera, (q) => q.exec(`UPDATE workspace_members SET role = 'ROLE_CREW' WHERE user_id = '${ids.meera}' AND workspace_id = '${ids.wsBand}'`));
    expect(await rejects(db, ids.arjun, `UPDATE workspace_members SET role = 'ROLE_CREW' WHERE user_id = '${ids.arjun}' AND workspace_id = '${ids.wsBand}'`)).toMatch(/LAST_ADMIN/);
    await asUser(db, ids.arjun, (q) => q.exec(`UPDATE workspace_members SET role = 'ROLE_ADMIN' WHERE user_id = '${ids.meera}' AND workspace_id = '${ids.wsBand}'`));
  });
  it('crew can leave a band themselves, but cannot remove someone else', async () => {
    await asUser(db, ids.dev, (q) => q.exec(`DELETE FROM workspace_members WHERE user_id = '${ids.dev}' AND workspace_id = '${ids.wsBand}'`));
    expect((await db.query(`SELECT 1 FROM workspace_members WHERE user_id = '${ids.dev}'`)).rows).toHaveLength(0);
    const r = await asUser(db, ids.rohan, (q) => q.query(`DELETE FROM workspace_members WHERE user_id = '${ids.arjun}' AND workspace_id = '${ids.wsBand}'`));
    expect(r.affectedRows).toBe(0);
  });
  it('members’ default fees are private to managers and the member themselves', async () => {
    await db.exec(`UPDATE workspace_members SET default_fee_paise = 2200000 WHERE user_id = '${ids.arjun}' AND workspace_id = '${ids.wsBand}'`);
    const fees = (u: string) => asUser(db, u, async (q) => (await q.query<{ f: string | null }>(`SELECT default_fee_paise::text AS f FROM workspace_members WHERE workspace_id = '${ids.wsBand}'`)).rows.filter((r) => r.f));
    expect(await fees(ids.meera)).toHaveLength(1);
    expect(await fees(ids.arjun)).toHaveLength(1);
    expect(await fees(ids.rohan)).toHaveLength(0);
    const dir = await asUser(db, ids.rohan, (q) => q.query(`SELECT * FROM member_directory WHERE workspace_id = '${ids.wsBand}'`));
    expect(dir.rows.length).toBeGreaterThan(2);
    expect(Object.keys(dir.rows[0] as object)).not.toContain('default_fee_paise');
  });
  it('deleting a whole workspace is not blocked by the last-admin rule', async () => {
    await db.exec(`DELETE FROM workspaces WHERE workspace_id = '${ids.wsOther}'`);
  });
});

describe('leaving a band', () => {
  it('takes you off future gigs, keeps past payout history, and stops alerts reaching you', async () => {
    const { rows: before } = await db.query(`SELECT 1 FROM gig_lineup_splits WHERE user_id = '${ids.rohan}'`);
    expect(before.length).toBeGreaterThan(0); // Rohan is on the Pune gig (14 Dec 2026)
    await db.exec(`INSERT INTO gigs (gig_id, workspace_id, title, status, event_date) VALUES ('00000000-0000-4000-8000-0000000000c9', '${ids.wsBand}', 'Old show', 'COMPLETED', '2020-01-01')`);
    await db.exec(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, payout_paise) VALUES ('00000000-0000-4000-8000-0000000000c9', '${ids.wsBand}', '${ids.rohan}', 'FOH', 500000)`);
    await asUser(db, ids.rohan, (q) => q.exec(`DELETE FROM workspace_members WHERE user_id = '${ids.rohan}' AND workspace_id = '${ids.wsBand}'`));
    const left = await db.query<{ title: string }>(`SELECT g.title FROM gig_lineup_splits s JOIN gigs g USING (gig_id) WHERE s.user_id = '${ids.rohan}'`);
    expect(left.rows).toEqual([{ title: 'Old show' }]); // future gigs cleared; the completed show's payout record remains
    await db.exec(`INSERT INTO gig_changes (gig_id, workspace_id, version, field, old_value, new_value, changed_by) VALUES ('${ids.gigPune}', '${ids.wsBand}', 2, 'SOUNDCHECK', 'a', 'b', '${ids.meera}')`);
    const alerted = await db.query(`SELECT 1 FROM notifications WHERE user_id = '${ids.rohan}'`);
    expect(alerted.rows).toHaveLength(0);
  });
});
