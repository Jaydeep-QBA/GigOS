import { REMINDER_STEPS, STEP_WORDS, type ReminderStep } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export interface ReminderTimelineItem {
  step: ReminderStep;
  label: string;
  scheduledFor: string;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED' | 'CANCELLED';
  channel: 'WHATSAPP' | 'EMAIL' | null;
  sentAt: string | null;
  /** Why it did not go out, in words. */
  note: string | null;
}

export interface ReminderState {
  enabled: boolean;
  clientPaused: boolean;
  /** Whether a manager has allowed messages to the artist's clients (DPDP purpose CLIENT_PAYMENT_REMINDERS). */
  consented: boolean;
  /** The client has a mobile number or an email address to reach. */
  reachable: boolean;
  timeline: ReminderTimelineItem[];
}

const NOTES: Record<string, string> = {
  PAID: 'Not sent — the invoice was paid',
  CANCELLED: 'Not sent — the invoice was cancelled',
  MISSED: 'Not sent — it was paused or off when it was due',
  SUPERSEDED: 'Not sent — a later reminder replaced it',
  NO_CONTACT: 'Not sent — the client has no mobile number or email',
  BEFORE_PLANNING: 'Not sent — this date had already passed when the invoice was issued',
};

/** Reading and switching reminders. Sending is done by the reminder worker, not by requests. */
export class ReminderRepo {
  constructor(private readonly db: Db) {}

  get(userId: string, invoiceId: string): Promise<ReminderState> {
    return this.db.asUser(userId, async (tx) => {
      const i = await tx.query<{ ws: string; paused: boolean; phone: string | null; email: string | null; enabled: boolean | null; consented: boolean }>(
        `SELECT i.workspace_id AS ws, c.reminders_paused AS paused, c.phone, c.email, s.enabled, app.reminders_consented(i.workspace_id) AS consented
         FROM invoices i JOIN clients_promoters c ON c.client_id = i.client_id LEFT JOIN invoice_reminder_settings s ON s.invoice_id = i.invoice_id WHERE i.invoice_id = $1`,
        [invoiceId],
      );
      const inv = i.rows[0];
      if (!inv) throw new WsError('NOT_FOUND');
      const r = await tx.query<{ step: ReminderStep; scheduled_for: string; status: ReminderTimelineItem['status']; channel: ReminderTimelineItem['channel']; sent_at: string | null; skip_reason: string | null; error: string | null }>(
        `SELECT step, to_char(scheduled_for, 'YYYY-MM-DD') AS scheduled_for, status, channel, sent_at::text AS sent_at, skip_reason, error FROM payment_reminders WHERE invoice_id = $1 ORDER BY scheduled_for`,
        [invoiceId],
      );
      const order = REMINDER_STEPS.map((s) => s.step);
      return {
        enabled: inv.enabled !== false,
        clientPaused: inv.paused,
        consented: inv.consented,
        reachable: !!(inv.phone || inv.email),
        timeline: r.rows
          .sort((a, b) => order.indexOf(a.step) - order.indexOf(b.step))
          .map((x) => ({
            step: x.step, label: STEP_WORDS[x.step], scheduledFor: x.scheduled_for, status: x.status, channel: x.channel, sentAt: x.sent_at,
            note: x.status === 'FAILED' ? `Could not be delivered${x.error ? `: ${x.error}` : ''}` : x.skip_reason ? (NOTES[x.skip_reason] ?? null) : null,
          })),
      };
    });
  }

  /** Switch reminders for one invoice on or off (managers only). */
  setInvoice(userId: string, invoiceId: string, enabled: boolean): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        const i = await tx.query<{ ws: string; ok: boolean }>(`SELECT workspace_id AS ws, app.can_manage(workspace_id) AS ok FROM invoices WHERE invoice_id = $1`, [invoiceId]);
        if (!i.rows[0]) throw new WsError('NOT_FOUND');
        if (!i.rows[0].ok) throw new WsError('FORBIDDEN');
        await tx.query(
          `INSERT INTO invoice_reminder_settings (invoice_id, workspace_id, enabled, updated_by) VALUES ($1,$2,$3,$4)
           ON CONFLICT (invoice_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [invoiceId, i.rows[0].ws, enabled, userId],
        );
      })
      .catch(mapDbError);
  }

  /** Pause or resume reminders for every invoice to one client (managers only). */
  setClient(userId: string, wsId: string, clientId: string, paused: boolean): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        const role = (await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r;
        if (!role) throw new WsError('NOT_FOUND');
        if (role !== 'ROLE_ADMIN' && role !== 'ROLE_SOLO') throw new WsError('FORBIDDEN');
        const r = await tx.query(`UPDATE clients_promoters SET reminders_paused = $3 WHERE client_id = $2 AND workspace_id = $1 RETURNING client_id`, [wsId, clientId, paused]);
        if (!r.rows.length) throw new WsError('NOT_FOUND');
      })
      .catch(mapDbError);
  }
}
