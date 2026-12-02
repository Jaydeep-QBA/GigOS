import { liveLinkLine } from '../invoicing/payment-link.js';
import { planReminders, reminderMessage, reminderTiming, todayIST, type ReminderStep } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { normalizePhone } from '../auth/phone.js';
import type { EmailSender, SendResult, WhatsAppSender } from './senders.js';

type Channel = 'WHATSAPP' | 'EMAIL';

interface Row {
  reminder_id: string;
  invoice_id: string;
  step: ReminderStep;
  scheduled_for: string;
  channel: Channel | null;
  attempts: number;
  inv_status: string;
  due: string;
  number: string;
  msme: boolean;
  outstanding: string;
  enabled: boolean | null;
  paused: boolean;
  consented: boolean;
  client: string;
  phone: string | null;
  email: string | null;
  supplier: string | null;
  workspace: string;
}

export interface ReminderWorkerOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  leaseMs?: number;
  batchSize?: number;
}

export interface ReminderTally {
  planned: number;
  sent: number;
  retrying: number;
  failed: number;
  skipped: number;
  cancelled: number;
}

/**
 * Plans and sends payment reminders (US-07.13). Every send re-checks, in the same transaction that holds the row, that the
 * invoice is still unpaid, not paused, and consented — so nothing queued goes out after a payment. Channel order: WhatsApp
 * Utility template if the client has a number, then email; a permanent failure or exhausted retries moves to the next channel.
 * Runs as the system role; safe to run on several instances.
 */
export class ReminderWorker {
  private readonly o: Required<ReminderWorkerOptions>;
  constructor(
    private readonly db: Db,
    private readonly whatsapp: WhatsAppSender,
    private readonly email: EmailSender,
    opts: ReminderWorkerOptions = {},
  ) {
    this.o = { maxAttempts: 3, baseDelayMs: 60_000, leaseMs: 120_000, batchSize: 50, ...opts };
  }

  async runOnce(now: Date = new Date()): Promise<ReminderTally> {
    const tally: ReminderTally = { planned: 0, sent: 0, retrying: 0, failed: 0, skipped: 0, cancelled: 0 };
    const today = todayIST(now);
    tally.planned = await this.plan(today);
    const rows = await this.claim(now, today, tally);
    for (const row of rows) tally[await this.send(row, today, now)]++;
    return tally;
  }

  /** Give every live invoice its four reminders once. Steps already in the past at that point are recorded as skipped. */
  private async plan(today: string): Promise<number> {
    const inv = await this.db.query<{ invoice_id: string; workspace_id: string; due: string }>(
      `SELECT i.invoice_id, i.workspace_id, to_char(i.due_date, 'YYYY-MM-DD') AS due FROM invoices i
       WHERE i.status IN ('ISSUED', 'PARTIALLY_PAID') AND i.invoice_type IN ('FULL', 'ADVANCE', 'BALANCE')
         AND NOT EXISTS (SELECT 1 FROM payment_reminders r WHERE r.invoice_id = i.invoice_id AND r.step <> 'MANUAL') LIMIT 200`,
    );
    for (const i of inv.rows) {
      for (const p of planReminders(i.due, today)) {
        await this.db.query(
          `INSERT INTO payment_reminders (invoice_id, workspace_id, step, scheduled_for, status, skip_reason) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (invoice_id, step) WHERE step <> 'MANUAL' DO NOTHING`,
          [i.invoice_id, i.workspace_id, p.step, p.scheduledFor, p.past ? 'SKIPPED' : 'PENDING', p.past ? 'BEFORE_PLANNING' : null],
        );
      }
    }
    return inv.rows.length;
  }

  /** Lock the due rows, settle the ones that must not be sent, and lease the rest for sending. */
  private async claim(now: Date, today: string, tally: ReminderTally): Promise<Row[]> {
    return this.db.transaction(async (tx) => {
      const r = await tx.query<Row>(
        `SELECT r.reminder_id, r.invoice_id, r.step, to_char(r.scheduled_for, 'YYYY-MM-DD') AS scheduled_for, r.channel, r.attempts,
                i.status AS inv_status, to_char(i.due_date, 'YYYY-MM-DD') AS due, i.invoice_number AS number, i.msme_eligible AS msme,
                (i.gross_total_paise - i.amount_settled_paise
                  - COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0))::text AS outstanding,
                s.enabled, c.reminders_paused AS paused, app.reminders_consented(r.workspace_id) AS consented,
                c.entity_name AS client, c.phone, c.email, t.legal_name AS supplier, w.name AS workspace
         FROM payment_reminders r
         JOIN invoices i ON i.invoice_id = r.invoice_id
         JOIN clients_promoters c ON c.client_id = i.client_id
         JOIN workspaces w ON w.workspace_id = r.workspace_id
         LEFT JOIN workspace_tax_profiles t ON t.workspace_id = r.workspace_id
         LEFT JOIN invoice_reminder_settings s ON s.invoice_id = r.invoice_id
         WHERE r.status = 'PENDING' AND r.scheduled_for <= $1::date AND r.next_attempt_at <= $2
         ORDER BY r.invoice_id, r.scheduled_for DESC LIMIT $3 FOR UPDATE OF r SKIP LOCKED`,
        [today, now.toISOString(), this.o.batchSize],
      );
      const settle = async (id: string, status: 'SKIPPED' | 'CANCELLED', reason: string) => {
        await tx.query(`UPDATE payment_reminders SET status = $2, skip_reason = $3 WHERE reminder_id = $1`, [id, status, reason]);
        tally[status === 'SKIPPED' ? 'skipped' : 'cancelled']++;
      };
      const send: Row[] = [];
      const taken = new Set<string>(); // newest eligible step per invoice; older ones are superseded
      for (const row of r.rows) {
        if (row.inv_status === 'PAID' || row.inv_status === 'CANCELLED' || Number(row.outstanding) <= 0) {
          await settle(row.reminder_id, 'CANCELLED', 'PAID');
          continue;
        }
        if (reminderTiming(row.scheduled_for, today) === 'MISSED') {
          await settle(row.reminder_id, 'SKIPPED', 'MISSED');
          continue;
        }
        // Paused, switched off, or not consented: stays pending, and expires as MISSED if it is never resumed in time.
        if (row.enabled === false || row.paused || !row.consented) continue;
        if (taken.has(row.invoice_id)) {
          await settle(row.reminder_id, 'SKIPPED', 'SUPERSEDED');
          continue;
        }
        if (!this.channels(row).length) {
          await settle(row.reminder_id, 'SKIPPED', 'NO_CONTACT');
          continue;
        }
        taken.add(row.invoice_id);
        send.push(row);
      }
      for (const row of send) await tx.query(`UPDATE payment_reminders SET next_attempt_at = $2 WHERE reminder_id = $1`, [row.reminder_id, new Date(now.getTime() + this.o.leaseMs).toISOString()]);
      return send;
    });
  }

  private channels(row: Row): Channel[] {
    const out: Channel[] = [];
    if (row.phone && normalizePhone(row.phone)) out.push('WHATSAPP');
    if (row.email) out.push('EMAIL');
    return out;
  }

  private async send(row: Row, today: string, now: Date): Promise<'sent' | 'retrying' | 'failed'> {
    // Last look before the message leaves: a payment recorded since the claim stops it.
    const live = await this.db.query<{ status: string }>(`SELECT status FROM invoices WHERE invoice_id = $1`, [row.invoice_id]);
    if (live.rows[0]?.status === 'PAID' || live.rows[0]?.status === 'CANCELLED') {
      await this.db.query(`UPDATE payment_reminders SET status = 'CANCELLED', skip_reason = 'PAID' WHERE reminder_id = $1 AND status = 'PENDING'`, [row.reminder_id]);
      return 'failed';
    }
    const channels = this.channels(row);
    const channel = row.channel && channels.includes(row.channel) ? row.channel : channels[0]!;
    const m = reminderMessage({ step: row.step, supplierName: row.supplier ?? row.workspace, clientName: row.client, invoiceNumber: row.number, outstanding: Number(row.outstanding), dueDate: row.due, today, msmeEligible: row.msme });
    let result: SendResult;
    try {
      result = channel === 'WHATSAPP' ? await this.whatsapp.sendTemplate(normalizePhone(row.phone!)!, m.template, m.params) : await this.email.send(row.email!, m.subject, m.body + (await liveLinkLine(this.db, row.invoice_id, now)));
    } catch (e) {
      result = { ok: false, permanent: false, error: `worker error: ${(e as Error).message}` };
    }
    const attempts = row.attempts + 1;
    if (result.ok) {
      // The status guard means a payment that landed while we were sending cannot be followed by a "sent" record on a cancelled row.
      await this.db.query(`UPDATE payment_reminders SET status = 'SENT', channel = $2, attempts = $3, sent_at = now(), error = NULL WHERE reminder_id = $1 AND status = 'PENDING'`, [row.reminder_id, channel, attempts]);
      // Remember the provider's message id so its delivery and read receipts can be matched to this reminder.
      if (channel === 'WHATSAPP') {
        await this.db.query(`INSERT INTO wa_messages (provider_message_id, workspace_id, invoice_id, kind, ref_id) SELECT $1, workspace_id, invoice_id, 'REMINDER', reminder_id FROM payment_reminders WHERE reminder_id = $2 ON CONFLICT DO NOTHING`, [result.id, row.reminder_id]);
      }
      return 'sent';
    }
    if (!result.permanent && attempts < this.o.maxAttempts) {
      const next = new Date(now.getTime() + this.o.baseDelayMs * 2 ** row.attempts);
      await this.db.query(`UPDATE payment_reminders SET channel = $2, attempts = $3, error = $4, next_attempt_at = $5 WHERE reminder_id = $1`, [row.reminder_id, channel, attempts, result.error, next.toISOString()]);
      return 'retrying';
    }
    const nextChannel = channels[channels.indexOf(channel) + 1];
    if (nextChannel) {
      await this.db.query(`UPDATE payment_reminders SET channel = $2, attempts = 0, error = $3, next_attempt_at = $4 WHERE reminder_id = $1`, [row.reminder_id, nextChannel, `${channel}: ${result.error}`, now.toISOString()]);
      return 'retrying';
    }
    await this.db.query(`UPDATE payment_reminders SET status = 'FAILED', channel = $2, attempts = $3, error = $4 WHERE reminder_id = $1`, [row.reminder_id, channel, attempts, result.error]);
    return 'failed';
  }
}
