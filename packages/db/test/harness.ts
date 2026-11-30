import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '../src/index.js';

export async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  for (const m of loadMigrations()) await db.exec(m.sql);
  return db;
}

/** Run `fn` as the application role acting for `userId` (what the API does per request). */
export async function asUser<T>(db: PGlite, userId: string, fn: (q: PGlite) => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE app_user; SELECT set_config('app.user_id', '${userId}', false);`);
  try {
    return await fn(db);
  } finally {
    await db.exec(`RESET ROLE; SELECT set_config('app.user_id', '', false);`);
  }
}

/** Expect a statement to be rejected (RLS violation, trigger, privilege) and return the message. */
export async function rejects(db: PGlite, userId: string, sql: string): Promise<string> {
  try {
    await asUser(db, userId, (q) => q.exec(sql));
  } catch (e) {
    return String((e as Error).message);
  }
  throw new Error(`Expected statement to be rejected but it succeeded: ${sql}`);
}

export const ids = {
  arjun: '00000000-0000-0000-0000-0000000000a1', // solo artist + owner of Kaveri band
  meera: '00000000-0000-0000-0000-0000000000a2', // band admin
  rohan: '00000000-0000-0000-0000-0000000000a3', // FOH crew
  dev: '00000000-0000-0000-0000-0000000000a4', // crew not on the gig
  ca: '00000000-0000-0000-0000-0000000000a5', // chartered accountant
  outsider: '00000000-0000-0000-0000-0000000000a6', // unrelated tenant
  wsSolo: '00000000-0000-0000-0000-0000000000b1',
  wsBand: '00000000-0000-0000-0000-0000000000b2',
  wsOther: '00000000-0000-0000-0000-0000000000b3',
  gigPune: '00000000-0000-0000-0000-0000000000c1',
  gigGoa: '00000000-0000-0000-0000-0000000000c2',
  gigSoloOnly: '00000000-0000-0000-0000-0000000000c3',
  client: '00000000-0000-0000-0000-0000000000d1',
  invoice: '00000000-0000-0000-0000-0000000000e1',
};

/** Seed a realistic multi-tenant dataset as the superuser (bypasses RLS). */
export async function seed(db: PGlite): Promise<void> {
  const user = (id: string, phone: string, name: string) =>
    `INSERT INTO users (user_id, phone_e164, stage_name, dob) VALUES ('${id}', '${phone}', '${name}', '1990-05-01');`;
  await db.exec(`
    ${user(ids.arjun, '+919820000001', 'Arjun M')}
    ${user(ids.meera, '+919820000002', 'Meera N')}
    ${user(ids.rohan, '+919820000003', 'Rohan D')}
    ${user(ids.dev, '+919820000004', 'Dev')}
    ${user(ids.ca, '+919820000005', 'CA Sharma')}
    ${user(ids.outsider, '+919820000006', 'Outsider')}
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES
      ('${ids.wsSolo}', 'SOLO', 'Arjun solo', '${ids.arjun}'),
      ('${ids.wsBand}', 'BAND', 'The Kaveri Collective', '${ids.meera}'),
      ('${ids.wsOther}', 'SOLO', 'Outsider solo', '${ids.outsider}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      ('${ids.wsSolo}', '${ids.arjun}', 'ROLE_SOLO'),
      ('${ids.wsSolo}', '${ids.ca}', 'ROLE_CA_READONLY'),
      ('${ids.wsBand}', '${ids.meera}', 'ROLE_ADMIN'),
      ('${ids.wsBand}', '${ids.arjun}', 'ROLE_CREW'),
      ('${ids.wsBand}', '${ids.rohan}', 'ROLE_CREW'),
      ('${ids.wsBand}', '${ids.dev}', 'ROLE_CREW'),
      ('${ids.wsOther}', '${ids.outsider}', 'ROLE_SOLO');
    INSERT INTO clients_promoters (client_id, workspace_id, entity_name, gstin, registered_state_code, is_registered_b2b)
      VALUES ('${ids.client}', '${ids.wsBand}', 'Percept Live', '27AAACB8921K1Z2', '27', true);
    INSERT INTO gigs (gig_id, workspace_id, title, status, event_date, venue_state_code) VALUES
      ('${ids.gigPune}', '${ids.wsBand}', 'Pune Arena Afterparty', 'CONFIRMED', '2026-12-14', '27'),
      ('${ids.gigGoa}', '${ids.wsBand}', 'Goa Sunset Festival', 'CONFIRMED', '2026-12-24', '30'),
      ('${ids.gigSoloOnly}', '${ids.wsSolo}', 'Solo acoustic', 'FIRST_HOLD', '2026-12-12', '27');
    INSERT INTO gig_financials (gig_id, workspace_id, deal_structure, gross_fee_paise) VALUES
      ('${ids.gigPune}', '${ids.wsBand}', 'LANDED', 12500000),
      ('${ids.gigGoa}', '${ids.wsBand}', 'PLUS_TRAVEL', 22000000),
      ('${ids.gigSoloOnly}', '${ids.wsSolo}', 'PLUS_TRAVEL', 11000000);
    INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, payout_paise) VALUES
      ('${ids.gigPune}', '${ids.wsBand}', '${ids.rohan}', 'FOH', 1200000),
      ('${ids.gigPune}', '${ids.wsBand}', '${ids.arjun}', 'Lead Guitar', 2200000);
    INSERT INTO invoices (invoice_id, gig_id, workspace_id, client_id, fy_code, invoice_number, invoice_date, invoice_type,
      document_title, sac_code, pos_state_code, taxable_paise, igst_paise, gross_total_paise, net_receivable_paise, due_date, status)
      VALUES ('${ids.invoice}', '${ids.gigPune}', '${ids.wsBand}', '${ids.client}', '2026-27', 'INV-2026-27/048', '2026-11-30', 'FULL',
      'TAX_INVOICE', '999631', '27', 12500000, 2250000, 14750000, 13500000, '2027-01-14', 'ISSUED');
    INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, source_webhook_id)
      VALUES ('${ids.wsBand}', '${ids.gigPune}', 'WHATSAPP', 'evidence/wamid.1', '${'9f84c2e188b14d90c3a21f7b04a9e612d44c8019a2f7b1109e3d5512c8097b04'}', 'wamid.1');
  `);
}
