import { REMINDER_STEPS, STEP_WORDS, type ReminderStep } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export type Delivery = { status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'; deliveredAt: string | null; readAt: string | null; failure: string | null; fallback: 'SENT' | 'FAILED' | null };

export interface ReminderTimelineItem {
  step: ReminderStep | 'MANUAL';
  label: string;
  scheduledFor: string;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED' | 'CANCELLED';
  channel: 'WHATSAPP' | 'EMAIL' | null;
  sentAt: string | null;
  /** WhatsApp only: what the phone company has told us since (delivered, read, not delivered). */
  delivery: Delivery | null;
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
      const r = await tx.query<{ step: ReminderStep | 'MANUAL'; scheduled_for: string; status: ReminderTimelineItem['status']; channel: ReminderTimelineItem['channel']; sent_at: string | null; skip_reason: string | null; error: string | null; d_status: Delivery['status'] | null; d_at: string | null; r_at: string | null; d_fail: string | null; d_fb: 'SENT' | 'FAILED' | null }>(
        `SELECT p.step, to_char(p.scheduled_for, 'YYYY-MM-DD') AS scheduled_for, p.status, p.channel, p.sent_at::text AS sent_at, p.skip_reason, p.error,
                w.status AS d_status, w.delivered_at::text AS d_at, w.read_at::text AS r_at, w.failure AS d_fail, w.fallback_status AS d_fb
         FROM payment_reminders p LEFT JOIN wa_messages w ON w.kind = 'REMINDER' AND w.ref_id = p.reminder_id WHERE p.invoice_id = $1 ORDER BY p.scheduled_for`,
        [invoiceId],
      );
      const order: string[] = REMINDER_STEPS.map((s) => s.step);
      const when = (x: { step: string; scheduled_for: string; sent_at: string | null }) => (x.step === 'MANUAL' ? x.sent_at ?? x.scheduled_for : x.scheduled_for);
      return {
        enabled: inv.enabled !== false,
        clientPaused: inv.paused,
        consented: inv.consented,
        reachable: !!(inv.phone || inv.email),
        timeline: r.rows
          .sort((a, b) => (a.step === 'MANUAL' || b.step === 'MANUAL' ? (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0) : order.indexOf(a.step) - order.indexOf(b.step)))
          .map((x) => ({
            step: x.step, label: x.step === 'MANUAL' ? 'Sent by you' : STEP_WORDS[x.step], scheduledFor: x.scheduled_for, status: x.status, channel: x.channel, sentAt: x.sent_at,
            delivery: x.d_status ? { status: x.d_status, deliveredAt: x.d_at ? new Date(x.d_at).toISOString() : null, readAt: x.r_at ? new Date(x.r_at).toISOString() : null, failure: x.d_fail, fallback: x.d_fb } : null,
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
