import { describeChange, formatDateIN, type CriticalField } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import type { PushSender, SendResult, WhatsAppSender } from './senders.js';

/** Name of the pre-approved WhatsApp Utility template (submit in Meta Business Manager; no promotional wording). */
export const WHATSAPP_TEMPLATE = 'gig_change_v1';

export interface WorkerOptions {
  /** Give up after this many attempts and mark FAILED. */
  maxAttempts?: number;
  /** First retry delay; doubles each time (30 s, 60 s, 2 min …). */
  baseDelayMs?: number;
  /** How long a claimed alert is hidden from other workers while being sent. */
  leaseMs?: number;
  batchSize?: number;
}

interface Row {
  notification_id: string;
  gig_id: string;
  user_id: string;
  version: number;
  channel: 'PUSH' | 'WHATSAPP';
  attempts: number;
}

export interface Message {
  title: string;
  body: string;
  template: string[];
}

/**
 * Delivers queued crew alerts. Runs as the SYSTEM role (not the per-user role) because it reads across users, so it is
 * the one place that bypasses row-level security — which is why it only ever touches `notifications`, the gig's
 * change log, and the recipient's own contact details.
 *
 * Safe to run on several instances at once: rows are claimed with FOR UPDATE SKIP LOCKED and leased.
 */
export class NotificationWorker {
  private readonly o: Required<WorkerOptions>;
  constructor(
    private readonly db: Db,
    private readonly push: PushSender,
    private readonly whatsapp: WhatsAppSender,
    opts: WorkerOptions = {},
  ) {
    this.o = { maxAttempts: 5, baseDelayMs: 30_000, leaseMs: 120_000, batchSize: 50, ...opts };
  }

  async runOnce(now: Date = new Date()): Promise<{ sent: number; skipped: number; failed: number; retrying: number }> {
    const rows = await this.db.transaction(async (tx) => {
      const r = await tx.query<Row>(
        `SELECT notification_id, gig_id, user_id, version, channel, attempts FROM notifications
         WHERE status = 'PENDING' AND next_attempt_at <= $1 ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [now.toISOString(), this.o.batchSize],
      );
      if (r.rows.length) {
        const ph = r.rows.map((_, i) => `$${i + 2}`).join(',');
        await tx.query(`UPDATE notifications SET next_attempt_at = $1 WHERE notification_id IN (${ph})`, [new Date(now.getTime() + this.o.leaseMs).toISOString(), ...r.rows.map((x) => x.notification_id)]);
      }
      return r.rows;
    });
    const tally = { sent: 0, skipped: 0, failed: 0, retrying: 0 };
    for (const row of rows) tally[await this.process(row, now)]++;
    return tally;
  }

  /** What this person has not yet been told, as one short message (they may have missed earlier alerts). */
  async buildMessage(gigId: string, userId: string): Promise<{ message: Message | null; acked: number; version: number } | null> {
    const g = await this.db.query<{ title: string; event_date: string; v: number; acked: number }>(
      `SELECT g.title, to_char(g.event_date, 'YYYY-MM-DD') AS event_date, g.day_sheet_version AS v,
              COALESCE((SELECT max(version) FROM gig_acks a WHERE a.gig_id = g.gig_id AND a.user_id = $2), 0)::int AS acked
       FROM gigs g WHERE g.gig_id = $1`,
      [gigId, userId],
    );
    const gig = g.rows[0];
    if (!gig) return null;
    const ch = await this.db.query<{ field: CriticalField; old_value: string | null; new_value: string | null }>(
      `SELECT field, old_value, new_value FROM gig_changes WHERE gig_id = $1 AND version > $2 ORDER BY change_id`,
      [gigId, gig.acked],
    );
    if (!ch.rows.length) return { acked: gig.acked, version: gig.v, message: null }; // nothing unread
    // One line per field: what they last knew → what it is now.
    const byField = new Map<CriticalField, { was: string | null; now: string | null }>();
    for (const c of ch.rows) byField.set(c.field, { was: byField.get(c.field)?.was ?? c.old_value, now: c.new_value });
    const lines = [...byField.entries()].map(([field, v]) => describeChange({ field, was: v.was, now: v.now }));
    const date = formatDateIN(gig.event_date);
    return {
      acked: gig.acked,
      version: gig.v,
      message: { title: `Day Sheet changed — ${gig.title}`, body: `${date}: ${lines.join('; ')}. Open StageLedger to acknowledge.`, template: [gig.title, date, lines.join('; ')] },
    };
  }

  private async finish(id: string, status: 'SENT' | 'FAILED' | 'SKIPPED', extra: { providerId?: string; error?: string; skipReason?: string; attempts?: number } = {}) {
    await this.db.query(
      `UPDATE notifications SET status = $2, provider_message_id = $3, last_error = $4, skip_reason = $5, attempts = COALESCE($6, attempts),
              sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE sent_at END WHERE notification_id = $1`,
      [id, status, extra.providerId ?? null, extra.error ?? null, extra.skipReason ?? null, extra.attempts ?? null],
    );
  }

  private async retryLater(row: Row, now: Date, error: string): Promise<'failed' | 'retrying'> {
    const attempts = row.attempts + 1;
    if (attempts >= this.o.maxAttempts) {
      await this.finish(row.notification_id, 'FAILED', { error, attempts });
      return 'failed';
    }
    const next = new Date(now.getTime() + this.o.baseDelayMs * 2 ** row.attempts);
    await this.db.query(`UPDATE notifications SET attempts = $2, last_error = $3, next_attempt_at = $4 WHERE notification_id = $1`, [row.notification_id, attempts, error, next.toISOString()]);
    return 'retrying';
  }

  private async process(row: Row, now: Date): Promise<'sent' | 'skipped' | 'failed' | 'retrying'> {
    try {
      const built = await this.buildMessage(row.gig_id, row.user_id);
      if (!built) return await this.skip(row, 'GIG_GONE');
      // They already read it, or a newer alert for the same gig will carry these changes too.
      if (built.acked >= row.version) return await this.skip(row, 'ALREADY_ACKED');
      if (!built.message) return await this.skip(row, 'NO_CHANGES');
      const message = built.message;
      const newer = await this.db.query(
        `SELECT 1 FROM notifications WHERE gig_id = $1 AND user_id = $2 AND channel = $3 AND version > $4 AND status = 'PENDING' LIMIT 1`,
        [row.gig_id, row.user_id, row.channel, row.version],
      );
      if (newer.rows.length) return await this.skip(row, 'SUPERSEDED');

      const result = row.channel === 'PUSH' ? await this.sendPush(row, message) : await this.sendWhatsApp(row, message);
      if (result === 'NO_DEVICE' || result === 'NO_PHONE') return await this.skip(row, result);
      if (result.ok) {
        await this.finish(row.notification_id, 'SENT', { providerId: result.id, attempts: row.attempts + 1 });
        return 'sent';
      }
      if (result.permanent) {
        await this.finish(row.notification_id, 'FAILED', { error: result.error, attempts: row.attempts + 1 });
        return 'failed';
      }
      return await this.retryLater(row, now, result.error);
    } catch (e) {
      return this.retryLater(row, now, `worker error: ${(e as Error).message}`);
    }
  }

  private async skip(row: Row, reason: string): Promise<'skipped'> {
    await this.finish(row.notification_id, 'SKIPPED', { skipReason: reason });
    return 'skipped';
  }

  private async sendPush(row: Row, m: Message): Promise<SendResult | 'NO_DEVICE'> {
    const t = await this.db.query<{ token: string }>(`SELECT token FROM push_tokens WHERE user_id = $1 AND disabled_at IS NULL`, [row.user_id]);
    if (!t.rows.length) return 'NO_DEVICE';
    const results = await this.push.send(t.rows.map((x) => ({ to: x.token, title: m.title, body: m.body, data: { type: 'GIG_CHANGE', gigId: row.gig_id } })));
    for (const [i, r] of results.entries()) {
      if (!r.ok && r.deviceGone) await this.db.query(`UPDATE push_tokens SET disabled_at = now() WHERE token = $1`, [t.rows[i]!.token]);
    }
    const ok = results.find((r) => r.ok);
    if (ok) return ok; // delivered to at least one of the person's devices
    if (results.every((r) => !r.ok && r.deviceGone)) return 'NO_DEVICE';
    const live = results.filter((r) => !(!r.ok && r.deviceGone));
    return live.find((r) => !r.ok && !r.permanent) ?? live[0] ?? { ok: false, permanent: true, error: 'no result' };
  }

  private async sendWhatsApp(row: Row, m: Message): Promise<SendResult | 'NO_PHONE'> {
    const u = await this.db.query<{ phone_e164: string | null }>(`SELECT phone_e164 FROM users WHERE user_id = $1 AND deleted_at IS NULL`, [row.user_id]);
    const phone = u.rows[0]?.phone_e164;
    if (!phone) return 'NO_PHONE';
    return this.whatsapp.sendTemplate(phone, WHATSAPP_TEMPLATE, m.template);
  }
}
