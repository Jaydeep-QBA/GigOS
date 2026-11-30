import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import type { Db } from './auth/users.js';

const adapt = (db: PGlite): Db => ({
  query: (sql, params) => db.query(sql, params as unknown[]) as never,
  transaction: (fn) => db.transaction((tx) => fn(adapt(tx as unknown as PGlite))),
});

/** Development database: in-process PostgreSQL (PGlite) with the real migrations applied. Data lives in memory. */
export async function createDevDb(): Promise<Db> {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  return adapt(pg);
}
