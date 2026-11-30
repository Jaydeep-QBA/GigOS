import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, freshDb, ids, rejects, seed } from './harness.js';

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
  await seed(db); // Pune gig lineup: Rohan (FOH) and Arjun (Lead Guitar); Meera is the band admin
}, 60_000);

const change = (field: string, version: number, by = ids.meera) =>
  db.exec(`INSERT INTO gig_changes (gig_id, workspace_id, version, field, old_value, new_value, changed_by) VALUES ('${ids.gigPune}', '${ids.wsBand}', ${version}, '${field}', 'a', 'b', '${by}')`);
const alerts = async (where = 'true') => (await db.query<{ user_id: string; channel: string; version: number }>(`SELECT user_id, channel, version FROM notifications WHERE ${where} ORDER BY user_id, channel`)).rows;

describe('alerts are queued by the database with the change (US-04.06)', () => {
  it('queues a push and a WhatsApp alert for each crew member on the gig, but not the person who made the change', async () => {
    await change('SOUNDCHECK', 2);
    expect((await alerts()).map((a) => `${a.user_id.slice(-2)}:${a.channel}`)).toEqual(['a1:PUSH', 'a1:WHATSAPP', 'a3:PUSH', 'a3:WHATSAPP']);
  });
  it('several fields changed in one save still produce one alert per person per channel', async () => {
    await change('CURFEW', 2);
    await change('VENUE', 2);
    expect(await alerts('version = 2')).toHaveLength(4);
  });
  it('a later change is a new alert', async () => {
    await change('SET_START', 3);
    expect(await alerts('version = 3')).toHaveLength(4);
  });
  it('does not alert people who declined the gig', async () => {
    await db.exec(`UPDATE gig_lineup_splits SET offer_status = 'DECLINED' WHERE user_id = '${ids.rohan}'`);
    await change('SET_END', 4);
    expect((await alerts('version = 4')).map((a) => a.user_id.slice(-2))).toEqual(['a1', 'a1']);
    await db.exec(`UPDATE gig_lineup_splits SET offer_status = 'PENDING' WHERE user_id = '${ids.rohan}'`);
  });
  it('rolling back the change rolls back the alerts', async () => {
    await db.exec('BEGIN');
    await change('DATE', 5);
    await db.exec('ROLLBACK');
    expect(await alerts('version = 5')).toHaveLength(0);
  });
});

describe('who can see or write alerts', () => {
  it('a person sees only their own alerts; the admin sees the whole gig', async () => {
    const count = (u: string) => asUser(db, u, async (q) => (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM notifications')).rows[0]!.n);
    expect(await count(ids.rohan)).toBe(4); // versions 2 and 3, push + WhatsApp (version 4 skipped him; version 5 rolled back)
    expect(await count(ids.meera)).toBe(10); // everyone's alerts for the gig
    expect(await count(ids.outsider)).toBe(0);
    expect(await count(ids.dev)).toBe(0);
  });
  it('nobody can write or edit alerts from the app role', async () => {
    expect(await rejects(db, ids.rohan, `UPDATE notifications SET status = 'SENT'`)).toMatch(/permission denied/i);
    expect(await rejects(db, ids.meera, `INSERT INTO notifications (workspace_id, gig_id, user_id, version, channel) VALUES ('${ids.wsBand}', '${ids.gigPune}', '${ids.rohan}', 9, 'PUSH')`)).toMatch(/permission denied/i);
  });
});

describe('device tokens', () => {
  const reg = (u: string, token: string, platform = 'android') => asUser(db, u, (q) => q.query(`SELECT app.register_push_token('${token}', '${platform}')`));
  it('a user registers a device and sees only their own', async () => {
    await reg(ids.rohan, 'ExponentPushToken[rohan-1]');
    const own = await asUser(db, ids.rohan, async (q) => (await q.query<{ token: string }>('SELECT token FROM push_tokens')).rows);
    expect(own).toEqual([{ token: 'ExponentPushToken[rohan-1]' }]);
    expect(await asUser(db, ids.arjun, async (q) => (await q.query('SELECT token FROM push_tokens')).rows)).toEqual([]);
  });
  it('registering the same token twice is a no-op; a token that changes hands moves to the new user', async () => {
    await reg(ids.rohan, 'ExponentPushToken[rohan-1]');
    expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM push_tokens WHERE token = 'ExponentPushToken[rohan-1]'`)).rows[0]!.n).toBe(1);
    await reg(ids.arjun, 'ExponentPushToken[rohan-1]');
    expect((await db.query<{ user_id: string }>(`SELECT user_id FROM push_tokens WHERE token = 'ExponentPushToken[rohan-1]'`)).rows[0]!.user_id).toBe(ids.arjun);
  });
  it('rejects an unknown platform', async () => {
    await expect(reg(ids.rohan, 'ExponentPushToken[x]', 'windows')).rejects.toThrow();
  });
});
