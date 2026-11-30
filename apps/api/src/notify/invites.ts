import type { Db } from '../auth/users.js';
import { roleLabel } from '../workspaces/repo.js';
import type { SendResult, SmsSender, WhatsAppSender } from './senders.js';

/** Pre-approved WhatsApp Utility template for invitations. Body: "{{1}} invited you to join {{2}} on StageLedger as {{3}}. Sign in with this number to accept." */
export const INVITE_TEMPLATE = 'workspace_invite_v1';

interface Row {
  invite_id: string;
  phone_e164: string;
  role: string;
  channel: 'WHATSAPP' | 'SMS';
  attempts: number;
  inviter: string | null;
  workspace: string;
}

export interface InviteWorkerOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  leaseMs?: number;
  batchSize?: number;
}

/**
 * Delivers invitation messages. WhatsApp first; if WhatsApp cannot reach the number (not on WhatsApp, rejected, or still
 * failing after the retries) we fall back to a DLT-registered SMS, because the invitee may have no account yet and this
 * message is the only way they learn about the invitation. Runs as the system role; safe to run on several instances.
 */
export class InviteWorker {
  private readonly o: Required<InviteWorkerOptions>;
  constructor(
    private readonly db: Db,
    private readonly whatsapp: WhatsAppSender,
    private readonly sms: SmsSender,
    opts: InviteWorkerOptions = {},
  ) {
    this.o = { maxAttempts: 5, baseDelayMs: 30_000, leaseMs: 120_000, batchSize: 50, ...opts };
  }

  async runOnce(now: Date = new Date()): Promise<{ sent: number; fallbacks: number; failed: number; retrying: number }> {
    const rows = await this.db.transaction(async (tx) => {
      const r = await tx.query<Row>(
        `SELECT i.invite_id, i.phone_e164, i.role, i.delivery_channel AS channel, i.delivery_attempts AS attempts,
                COALESCE(u.stage_name, u.legal_name) AS inviter, w.name AS workspace
         FROM invitations i JOIN workspaces w ON w.workspace_id = i.workspace_id LEFT JOIN users u ON u.user_id = i.invited_by
         WHERE i.status = 'PENDING' AND i.delivery_status = 'PENDING' AND i.next_attempt_at <= $1
         ORDER BY i.next_attempt_at LIMIT $2 FOR UPDATE OF i SKIP LOCKED`,
        [now.toISOString(), this.o.batchSize],
      );
      if (r.rows.length) {
        const ph = r.rows.map((_, i) => `$${i + 2}`).join(',');
        await tx.query(`UPDATE invitations SET next_attempt_at = $1 WHERE invite_id IN (${ph})`, [new Date(now.getTime() + this.o.leaseMs).toISOString(), ...r.rows.map((x) => x.invite_id)]);
      }
      return r.rows;
    });
    const tally = { sent: 0, fallbacks: 0, failed: 0, retrying: 0 };
    for (const row of rows) tally[await this.process(row, now)]++;
    return tally;
  }

  private async process(row: Row, now: Date): Promise<'sent' | 'fallbacks' | 'failed' | 'retrying'> {
    const params = [row.inviter ?? 'Someone', row.workspace, roleLabel(row.role)];
    let result: SendResult;
    try {
      result = row.channel === 'WHATSAPP' ? await this.whatsapp.sendTemplate(row.phone_e164, INVITE_TEMPLATE, params) : await this.sms.send(row.phone_e164, params);
    } catch (e) {
      result = { ok: false, permanent: false, error: `worker error: ${(e as Error).message}` };
    }
    if (result.ok) {
      await this.db.query(`UPDATE invitations SET delivery_status = 'SENT', delivered_at = now(), delivery_attempts = $2, delivery_error = NULL WHERE invite_id = $1`, [row.invite_id, row.attempts + 1]);
      return 'sent';
    }
    const attempts = row.attempts + 1;
    const giveUp = result.permanent || attempts >= this.o.maxAttempts;
    if (!giveUp) {
      const next = new Date(now.getTime() + this.o.baseDelayMs * 2 ** row.attempts);
      await this.db.query(`UPDATE invitations SET delivery_attempts = $2, delivery_error = $3, next_attempt_at = $4 WHERE invite_id = $1`, [row.invite_id, attempts, result.error, next.toISOString()]);
      return 'retrying';
    }
    if (row.channel === 'WHATSAPP') {
      // Switch channel and start fresh on SMS straight away.
      await this.db.query(`UPDATE invitations SET delivery_channel = 'SMS', delivery_attempts = 0, delivery_error = $2, next_attempt_at = $3 WHERE invite_id = $1`, [row.invite_id, `WhatsApp: ${result.error}`, now.toISOString()]);
      return 'fallbacks';
    }
    await this.db.query(`UPDATE invitations SET delivery_status = 'FAILED', delivery_attempts = $2, delivery_error = $3 WHERE invite_id = $1`, [row.invite_id, attempts, result.error]);
    return 'failed';
  }
}
