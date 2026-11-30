import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import type { Db } from './auth/users.js';

export const adaptPglite = (db: PGlite): Db => ({
  query: (sql, params) => db.query(sql, params as unknown[]) as never,
  transaction: (fn) => db.transaction((tx) => fn(adaptPglite(tx as unknown as PGlite))),
  asUser: (userId, fn) =>
    db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE app_user');
      await tx.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
      return fn(adaptPglite(tx as unknown as PGlite));
    }),
});

/** Development database: in-process PostgreSQL (PGlite) with the real migrations applied. Data lives in memory. */
export async function createDevDb(): Promise<Db> {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  return adaptPglite(pg);
}
