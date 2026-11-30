import postgres from 'postgres';
import { loadMigrations } from './index.js';

/**
 * Apply pending SQL migrations to a real PostgreSQL server, each in its own transaction.
 * Usage: DATABASE_URL=postgres://stageledger:stageledger@localhost:5432/stageledger pnpm --filter @stageledger/db migrate
 */
const url = process.env['DATABASE_URL'];
if (!url) throw new Error('Set DATABASE_URL');

const sql = postgres(url, { max: 1, onnotice: () => {} });
await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
const done = new Set((await sql<{ name: string }[]>`SELECT name FROM schema_migrations`).map((r) => r.name));
for (const m of loadMigrations()) {
  if (done.has(m.name)) continue;
  await sql.begin(async (tx) => {
    await tx.unsafe(m.sql);
    await tx`INSERT INTO schema_migrations (name) VALUES (${m.name})`;
  });
  console.log('applied', m.name);
}
await sql.end();
