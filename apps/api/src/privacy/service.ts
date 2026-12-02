import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import { normalizePhone } from '../auth/phone.js';
import type { Db } from '../auth/users.js';
import type { EvidenceStore } from '../evidence.js';
import type { EmailSender, WhatsAppSender } from '../notify/senders.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export const ERASURE_NOTICE_HOURS = 48;
export const BREACH_REPORT_HOURS = 72;
const enc = (s: string) => new TextEncoder().encode(s);

/** Runs an UPDATE or DELETE (without RETURNING) and says how many rows it changed. */
async function changed(q: Pick<Db, 'query'>, sql: string, params: unknown[] = []): Promise<number> {
  const r = await q.query<{ n: number }>(`WITH x AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM x`, params);
  return r.rows[0]?.n ?? 0;
}

const csv = (rows: Record<string, unknown>[]): string => {
  if (!rows.length) return '\n';
  const heads = Object.keys(rows[0]!);
  const cell = (v: unknown) => {
    const s = v == null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [heads.join(','), ...rows.map((r) => heads.map((h) => cell(r[h])).join(','))].join('\n') + '\n';
};

export interface Notifiers { email: EmailSender | null; whatsapp: WhatsAppSender | null }

export interface RightsItem { id: string; kind: string; status: string; at: string; dueAt: string | null; detail: Record<string, unknown> }

/** What the law makes us keep, with the reason; shown to the person before and after erasure. */
export const KEPT_ON_ERASURE = [
  { category: 'Tax invoices, credit notes, payments and TDS records you issued', why: 'GST and income-tax law require them to be kept for 8 years. They are restricted from any other use.' },
  { category: 'Gigs and clients linked to those invoices', why: 'They are part of the same tax records.' },
  { category: 'Your consent history', why: 'The DPDP Rules require proof of consent to be kept for at least a year.' },
  { category: 'Evidence files in the write-once vault', why: 'They cannot be changed until their retention period ends (decision OQ-11 is open).' },
] as const;

/** DPDP rights (US-01.03 to 01.07): the rights log, export, nominee, erasure with notice, breach response and third-party removal. */
export class PrivacyService {
  constructor(private readonly db: Db, private readonly store: EvidenceStore, private readonly notify: Notifiers = { email: null, whatsapp: null }, private readonly now: () => Date = () => new Date()) {}

  // ---- rights log (US-01.03 AC-4) -----------------------------------------------------------------------------

  async log(userId: string, kind: RightsItem['kind'], detail: Record<string, unknown> = {}, status = 'DONE'): Promise<void> {
    await this.db.asUser(userId, (tx) => tx.query(`INSERT INTO rights_requests (user_id, kind, status, requested_at, completed_at, detail) VALUES ($1,$2,$3,$4,CASE WHEN $3 = 'DONE' THEN $4::timestamptz END,$5::jsonb)`, [userId, kind, status, this.now().toISOString(), JSON.stringify(detail)])).catch(mapDbError);
  }

  list(userId: string): Promise<RightsItem[]> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ id: string; kind: string; status: string; at: string; due: string | null; detail: Record<string, unknown> }>(`SELECT request_id AS id, kind, status, requested_at::text AS at, due_at::text AS due, detail FROM rights_requests ORDER BY seq DESC LIMIT 100`);
      return r.rows.map((x) => ({ id: x.id, kind: x.kind, status: x.status, at: new Date(x.at).toISOString(), dueAt: x.due ? new Date(x.due).toISOString() : null, detail: x.detail }));
    });
  }

  // ---- export (US-01.03 AC-2) ---------------------------------------------------------------------------------

  /** Everything linked to the user that they may see, as JSON and CSV, plus the original files they uploaded. */
  async export(userId: string): Promise<{ bytes: Uint8Array; name: string; sha256: string }> {
    const files: Record<string, Uint8Array> = {};
    const q = async (sql: string) => this.db.asUser(userId, async (tx) => (await tx.query<Record<string, unknown>>(sql, sql.includes('$1') ? [userId] : [])).rows);
    const profile = (await q(`SELECT user_id, phone_e164, email, stage_name, legal_name, udyam_number, udyam_reg_date, home_state_code, gst_status, gstin, upi_vpa, iprs_id, isamra_id, dob, created_at FROM users WHERE user_id = $1`))[0] ?? {};
    files['profile.json'] = enc(JSON.stringify(profile, null, 2) + '\n');
    const sets: [string, string][] = [
      ['consents.csv', `SELECT purpose_code, notice_version, notice_language, action, timestamp_utc FROM dpdp_consent_logs WHERE user_id = $1 ORDER BY seq`],
      ['workspaces.csv', `SELECT w.workspace_id, w.name, w.type, m.role FROM workspace_members m JOIN workspaces w ON w.workspace_id = m.workspace_id WHERE m.user_id = $1`],
      ['gigs.csv', `SELECT gig_id, workspace_id, title, status, event_date, venue_state_code FROM gigs ORDER BY event_date`],
      ['expenses.csv', `SELECT expense_id, gig_id, category, merchant, amount_paise, created_at FROM expenses WHERE paid_by_user_id = $1`],
      ['gear.csv', `SELECT name, weight_grams, cabin, lithium FROM gear_items WHERE user_id = $1`],
      ['blackouts.csv', `SELECT starts_at, ends_at, reason FROM blackouts WHERE user_id = $1`],
      ['invoices.csv', `SELECT invoice_number, invoice_type, invoice_date, status, gross_total_paise, amount_settled_paise FROM invoices ORDER BY invoice_date`],
      ['rights-requests.csv', `SELECT kind, status, requested_at, due_at, completed_at, detail FROM rights_requests WHERE user_id = $1 ORDER BY seq`],
    ];
    for (const [name, sql] of sets) files[name] = enc(csv(await q(sql)));
    const nominee = (await q(`SELECT name, phone_e164, relationship FROM nominees WHERE user_id = $1`))[0] ?? null;
    files['nominee.json'] = enc(JSON.stringify(nominee, null, 2) + '\n');

    // The original files they uploaded: receipts and evidence added by them.
    const keys = await this.db.asUser(userId, async (tx) => {
      const a = await tx.query<{ k: string }>(`SELECT receipt_object_key AS k FROM expenses WHERE paid_by_user_id = $1 AND receipt_object_key IS NOT NULL`, [userId]);
      const b = await tx.query<{ k: string }>(`SELECT raw_object_key AS k FROM evidence_artifacts WHERE sender_meta->>'userId' = $1`, [userId]);
      return [...new Set([...a.rows, ...b.rows].map((x) => x.k))];
    });
    const missing: string[] = [];
    for (const k of keys) {
      try {
        files[`files/${k.replace(/[^A-Za-z0-9._/-]/g, '_')}`] = await this.store.get(k);
      } catch {
        missing.push(k);
      }
    }
    files['README.txt'] = enc(`Your StageLedger data, exported ${this.now().toISOString()}.\nJSON and CSV files hold your personal data; files/ holds the originals you uploaded.${missing.length ? `\nCould not read ${missing.length} stored file(s); ask support.` : ''}\n`);
    const mtime = this.now();
    const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([p, b]) => [p, [b, { mtime, level: 6 }] as [Uint8Array, { mtime: Date; level: 6 }]])));
    await this.log(userId, 'EXPORT', { files: Object.keys(files).length, missing: missing.length });
    return { bytes, name: `StageLedger-my-data-${this.now().toISOString().slice(0, 10)}.zip`, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  // ---- nominee (US-01.05) -------------------------------------------------------------------------------------

  async nominee(userId: string): Promise<{ name: string; phone: string; relationship: string } | null> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ name: string; phone: string; relationship: string }>(`SELECT name, phone_e164 AS phone, relationship FROM nominees WHERE user_id = $1`, [userId]);
      return r.rows[0] ?? null;
    });
  }

  async setNominee(userId: string, n: { name: string; phone: string; relationship: string }): Promise<void> {
    const phone = normalizePhone(n.phone);
    if (!phone) throw new WsError('INVALID', 'Enter a valid mobile number');
    await this.db.asUser(userId, (tx) => tx.query(`INSERT INTO nominees (user_id, name, phone_e164, relationship, updated_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, phone_e164 = EXCLUDED.phone_e164, relationship = EXCLUDED.relationship, updated_at = EXCLUDED.updated_at`, [userId, n.name.trim(), phone, n.relationship.trim(), this.now().toISOString()])).catch(mapDbError);
    await this.log(userId, 'NOMINATION', { action: 'SET', name: n.name.trim(), relationship: n.relationship.trim() });
  }

  async removeNominee(userId: string): Promise<void> {
    await this.db.asUser(userId, (tx) => tx.query(`DELETE FROM nominees WHERE user_id = $1`, [userId]));
    await this.log(userId, 'NOMINATION', { action: 'REMOVED' });
  }

  /** The signed-in nominee starts a request for the owner's rights; support then checks the documents by hand. */
  async nomineeClaim(nomineeUserId: string, ownerPhone: string, reason: string): Promise<{ requestId: string }> {
    const phone = normalizePhone(ownerPhone);
    const me = await this.db.query<{ phone: string }>(`SELECT phone_e164 AS phone FROM users WHERE user_id = $1`, [nomineeUserId]);
    const found = phone && me.rows[0] ? await this.db.query<{ id: string }>(`SELECT u.user_id AS id FROM users u JOIN nominees n ON n.user_id = u.user_id WHERE u.phone_e164 = $1 AND n.phone_e164 = $2 AND u.deleted_at IS NULL`, [phone, me.rows[0].phone]) : { rows: [] };
    const owner = found.rows[0]?.id;
    if (!owner) throw new WsError('NOT_FOUND', 'No one has named this number as their nominee');
    const r = await this.db.query<{ id: string }>(`INSERT INTO rights_requests (user_id, kind, status, requested_at, detail) VALUES ($1,'NOMINEE_CLAIM','PENDING',$2,$3::jsonb) RETURNING request_id AS id`, [owner, this.now().toISOString(), JSON.stringify({ nomineeUserId, reason: reason.slice(0, 500), next: 'Support checks identity documents before anything is shared or deleted' })]);
    return { requestId: r.rows[0]!.id };
  }

  // ---- erasure (US-01.04) -------------------------------------------------------------------------------------

  /** Schedules deletion at least 48 hours ahead and tells the person on every channel they have, with the way to cancel. */
  async requestErasure(userId: string): Promise<{ dueAt: string; kept: typeof KEPT_ON_ERASURE }> {
    const blockers = await this.db.query<{ name: string }>(
      `SELECT w.name FROM workspace_members m JOIN workspaces w ON w.workspace_id = m.workspace_id
       WHERE m.user_id = $1 AND m.role = 'ROLE_ADMIN' AND w.type <> 'SOLO'
         AND NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = m.workspace_id AND o.role = 'ROLE_ADMIN' AND o.user_id <> $1)
         AND EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = m.workspace_id AND o.user_id <> $1)`,
      [userId],
    );
    if (blockers.rows.length) throw new WsError('LAST_ADMIN', `You are the only admin of ${blockers.rows.map((b) => b.name).join(', ')}. Make someone else an admin first.`);
    const dueAt = new Date(this.now().getTime() + ERASURE_NOTICE_HOURS * 3_600_000);
    await this.db
      .asUser(userId, async (tx) => {
        await tx.query(`INSERT INTO rights_requests (user_id, kind, status, requested_at, due_at, detail) VALUES ($1,'ERASURE','PENDING',$2,$3,$4::jsonb)`, [userId, this.now().toISOString(), dueAt.toISOString(), JSON.stringify({ kept: KEPT_ON_ERASURE })]);
      })
      .catch((e) => {
        if (/rights_one_pending_erasure/.test((e as Error).message ?? '')) throw new WsError('DUPLICATE', 'Deletion is already scheduled');
        return mapDbError(e);
      });
    await this.db.query(`UPDATE users SET deletion_requested_at = $2 WHERE user_id = $1`, [userId, this.now().toISOString()]);
    const u = await this.db.query<{ phone: string; email: string | null; name: string | null }>(`SELECT phone_e164 AS phone, email, stage_name AS name FROM users WHERE user_id = $1`, [userId]);
    const x = u.rows[0]!;
    const when = dueAt.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    const text = `Your StageLedger account will be deleted on ${when}. Until then you can cancel in the app (Privacy) or download your data. Tax records the law requires us to keep are kept and restricted.`;
    await this.send(x, 'Your StageLedger account will be deleted', text);
    return { dueAt: dueAt.toISOString(), kept: KEPT_ON_ERASURE };
  }

  async cancelErasure(userId: string): Promise<void> {
    const r = await this.db.asUser(userId, (tx) => tx.query(`UPDATE rights_requests SET status = 'CANCELLED', completed_at = $2 WHERE user_id = $1 AND kind = 'ERASURE' AND status = 'PENDING' RETURNING request_id`, [userId, this.now().toISOString()]));
    if (!r.rows.length) throw new WsError('NOT_FOUND', 'No deletion is scheduled');
    await this.db.query(`UPDATE users SET deletion_requested_at = NULL WHERE user_id = $1`, [userId]);
  }

  /** Runs every erasure whose notice period has passed. Called by a timer; returns how many accounts were erased. */
  async runDueErasures(): Promise<number> {
    const due = await this.db.query<{ id: string; uid: string }>(`SELECT request_id AS id, user_id AS uid FROM rights_requests WHERE kind = 'ERASURE' AND status = 'PENDING' AND due_at <= $1`, [this.now().toISOString()]);
    let n = 0;
    for (const d of due.rows) {
      try {
        await this.eraseUser(d.id, d.uid);
        n++;
      } catch (e) {
        await this.db.query(`UPDATE rights_requests SET status = 'REFUSED', completed_at = $2, detail = detail || $3::jsonb WHERE request_id = $1`, [d.id, this.now().toISOString(), JSON.stringify({ reason: (e as Error).message })]);
      }
    }
    return n;
  }

  private async eraseUser(requestId: string, userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const count = (sql: string) => changed(tx, sql, [userId]);
      const deleted = {
        phoneDevices: await count(`DELETE FROM push_tokens WHERE user_id = $1`),
        notifications: await count(`DELETE FROM notifications WHERE user_id = $1`),
        gear: await count(`DELETE FROM gear_items WHERE user_id = $1`),
        blackouts: await count(`DELETE FROM blackouts WHERE user_id = $1`),
        nominee: await count(`DELETE FROM nominees WHERE user_id = $1`),
        pendingInvitations: await count(`DELETE FROM invitations WHERE phone_e164 = (SELECT phone_e164 FROM users WHERE user_id = $1) AND status = 'PENDING'`),
        memberships: await count(`DELETE FROM workspace_members WHERE user_id = $1 AND workspace_id IN (SELECT workspace_id FROM workspaces WHERE type <> 'SOLO')`),
        profile: 1,
      };
      await tx.query(
        `UPDATE users SET phone_e164 = '+99' || lpad(abs(hashtext(user_id::text))::text, 5, '0') || lpad(abs(hashtext(reverse(user_id::text)))::text, 7, '0'), email = NULL, stage_name = 'Deleted user', legal_name = NULL, pan_encrypted = NULL,
                udyam_number = NULL, udyam_reg_date = NULL, home_state_code = NULL, gstin = NULL, upi_vpa = NULL, bank_encrypted = NULL, iprs_id = NULL, isamra_id = NULL, dob = '1900-01-01', deleted_at = $2
         WHERE user_id = $1`,
        [userId, this.now().toISOString()],
      );
      await tx.query(`UPDATE rights_requests SET status = 'DONE', completed_at = $2 WHERE request_id = $1`, [requestId, this.now().toISOString()]);
      await tx.query(`INSERT INTO deletion_audit (user_ref, deleted_at, deleted, kept, purge_after) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5)`, [
        createHash('sha256').update(userId).digest('hex'), this.now().toISOString(), JSON.stringify(deleted), JSON.stringify(KEPT_ON_ERASURE), new Date(this.now().getTime() + 365 * 86_400_000).toISOString(),
      ]);
    });
  }

  /** The deletion audit is kept for a year and then removed. */
  async purgeAudit(): Promise<number> {
    return changed(this.db, `DELETE FROM deletion_audit WHERE purge_after <= $1`, [this.now().toISOString()]);
  }

  private async send(u: { phone: string; email: string | null; name: string | null }, subject: string, text: string): Promise<void> {
    if (this.notify.whatsapp) await this.notify.whatsapp.sendTemplate(u.phone, 'privacy_notice_v1', [u.name ?? 'there', text]).catch(() => undefined);
    if (this.notify.email && u.email) await this.notify.email.send(u.email, subject, text).catch(() => undefined);
  }

  // ---- breach response (US-01.06) -----------------------------------------------------------------------------

  async declareBreach(b: { description: string; categories: BreachCategory[]; detectedAt?: Date }): Promise<{ id: string; reportDueAt: string; affected: number }> {
    const at = b.detectedAt ?? this.now();
    const due = new Date(at.getTime() + BREACH_REPORT_HOURS * 3_600_000);
    const r = await this.db.query<{ id: string }>(`INSERT INTO breach_incidents (detected_at, description, categories, report_due_at) VALUES ($1,$2,$3,$4) RETURNING incident_id AS id`, [at.toISOString(), b.description, b.categories, due.toISOString()]);
    return { id: r.rows[0]!.id, reportDueAt: due.toISOString(), affected: (await this.affectedUsers(b.categories)).length };
  }

  /** Users whose data fell in any of the affected categories. */
  async affectedUsers(categories: BreachCategory[]): Promise<{ id: string; phone: string; email: string | null; name: string | null }[]> {
    const parts: Record<BreachCategory, string> = {
      IDENTITY: `SELECT user_id FROM users`,
      SCHEDULE: `SELECT m.user_id FROM workspace_members m WHERE EXISTS (SELECT 1 FROM gigs g WHERE g.workspace_id = m.workspace_id)`,
      FINANCIAL: `SELECT m.user_id FROM workspace_members m WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.workspace_id = m.workspace_id)`,
      CLIENT_CONTACTS: `SELECT m.user_id FROM workspace_members m WHERE EXISTS (SELECT 1 FROM clients_promoters c WHERE c.workspace_id = m.workspace_id)`,
      FILES: `SELECT m.user_id FROM workspace_members m WHERE EXISTS (SELECT 1 FROM evidence_artifacts e WHERE e.workspace_id = m.workspace_id)`,
    };
    const sql = categories.map((c) => parts[c]).join(' UNION ');
    const r = await this.db.query<{ id: string; phone: string; email: string | null; name: string | null }>(`SELECT u.user_id AS id, u.phone_e164 AS phone, u.email, u.stage_name AS name FROM users u WHERE u.deleted_at IS NULL AND u.user_id IN (${sql}) ORDER BY u.user_id`);
    return r.rows;
  }

  /** The templated notice goes to every affected user on WhatsApp, email and in the app. */
  async notifyBreach(incidentId: string): Promise<number> {
    const inc = (await this.db.query<{ categories: BreachCategory[]; description: string; users_notified_at: string | null }>(`SELECT categories, description, users_notified_at::text FROM breach_incidents WHERE incident_id = $1`, [incidentId])).rows[0];
    if (!inc) throw new WsError('NOT_FOUND');
    if (inc.users_notified_at) throw new WsError('DUPLICATE', 'Users were already notified');
    const text = `We found a security incident that affected some of your StageLedger data (${inc.categories.join(', ').toLowerCase().replace(/_/g, ' ')}). ${inc.description} What to do: stay alert to unexpected calls and messages, and contact support for help.`;
    const users = await this.affectedUsers(inc.categories);
    for (const u of users) {
      await this.db.query(`INSERT INTO rights_requests (user_id, kind, status, requested_at, completed_at, detail) VALUES ($1,'BREACH_NOTICE','DONE',$2,$2,$3::jsonb)`, [u.id, this.now().toISOString(), JSON.stringify({ incidentId, text })]);
      await this.send(u, 'Security notice from StageLedger', text);
    }
    await this.db.query(`UPDATE breach_incidents SET users_notified_at = $2, users_notified = $3 WHERE incident_id = $1`, [incidentId, this.now().toISOString(), users.length]);
    return users.length;
  }

  async markBoardReported(incidentId: string): Promise<void> {
    await this.db.query(`UPDATE breach_incidents SET board_reported_at = $2 WHERE incident_id = $1`, [incidentId, this.now().toISOString()]);
  }

  async recordDrill(summary: string, heldOn: string): Promise<{ nextDueOn: string }> {
    const next = new Date(`${heldOn}T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 6);
    const nextDueOn = next.toISOString().slice(0, 10);
    await this.db.query(`INSERT INTO breach_drills (held_on, summary, next_due_on) VALUES ($1,$2,$3)`, [heldOn, summary, nextDueOn]);
    return { nextDueOn };
  }

  // ---- third parties (US-01.07) -------------------------------------------------------------------------------

  /** A non-user asks to have their contact details removed from workspaces' client records. Logged now, applied after a person checks it. */
  async requestRemoval(c: { phone?: string; email?: string; note?: string }): Promise<{ requestId: string }> {
    const phone = c.phone ? normalizePhone(c.phone) : null;
    const email = c.email?.trim().toLowerCase() || null;
    if (!phone && !email) throw new WsError('INVALID', 'Give the mobile number or email to remove');
    const r = await this.db.query<{ id: string }>(`INSERT INTO third_party_requests (phone_e164, email, note) VALUES ($1,$2,$3) RETURNING request_id AS id`, [phone, email, c.note?.slice(0, 500) ?? null]);
    return { requestId: r.rows[0]!.id };
  }

  /** Blanks the number and email wherever clients carry them. Invoices already issued keep their snapshot (tax record). */
  async applyRemoval(requestId: string): Promise<number> {
    const r = (await this.db.query<{ phone: string | null; email: string | null; status: string }>(`SELECT phone_e164 AS phone, email, status FROM third_party_requests WHERE request_id = $1`, [requestId])).rows[0];
    if (!r) throw new WsError('NOT_FOUND');
    if (r.status === 'DONE') throw new WsError('DUPLICATE', 'Already applied');
    let n = 0;
    if (r.phone) n += await changed(this.db, `UPDATE clients_promoters SET phone = NULL WHERE regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g') <> '' AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) = right($1, 10)`, [r.phone.replace(/\D/g, '')]);
    if (r.email) n += await changed(this.db, `UPDATE clients_promoters SET email = NULL WHERE lower(email) = $1`, [r.email]);
    await this.db.query(`UPDATE third_party_requests SET status = 'DONE', done_at = $2, records_changed = $3 WHERE request_id = $1`, [requestId, this.now().toISOString(), n]);
    return n;
  }
}

export type BreachCategory = 'IDENTITY' | 'SCHEDULE' | 'FINANCIAL' | 'CLIENT_CONTACTS' | 'FILES';
export const BREACH_CATEGORIES: readonly BreachCategory[] = ['IDENTITY', 'SCHEDULE', 'FINANCIAL', 'CLIENT_CONTACTS', 'FILES'];
