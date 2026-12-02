import { reminderMessage, todayIST, type ReminderStep } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { liveLinkLine } from '../invoicing/payment-link.js';
import type { EmailSender } from './senders.js';

/**
 * A WhatsApp reminder that the phone company reports as not delivered is sent once by email instead, if the client has an
 * email, the invoice is still owed and the artist still allows messages to clients. Runs as the system role. Each message
 * is tried at most once (`fallback_at`), however many times the failure callback arrives.
 */
export class ReceiptFallback {
  constructor(private readonly db: Db, private readonly email: EmailSender, private readonly now: () => Date = () => new Date()) {}

  async run(providerMessageIds: string[]): Promise<number> {
    let sent = 0;
    for (const id of providerMessageIds) {
      const claimed = await this.db.query<{ ref: string; inv: string }>(
        `UPDATE wa_messages SET fallback_at = now() WHERE provider_message_id = $1 AND kind = 'REMINDER' AND status = 'FAILED' AND fallback_at IS NULL RETURNING ref_id AS ref, invoice_id AS inv`,
        [id],
      );
      const ref = claimed.rows[0]?.ref;
      const inv = claimed.rows[0]?.inv ?? '';
      if (!ref) continue;
      const r = await this.db.query<{ step: ReminderStep | 'MANUAL'; status: string; due: string; number: string; msme: boolean; outstanding: string; client: string; email: string | null; supplier: string | null; consented: boolean; paused: boolean; enabled: boolean | null }>(
        `SELECT r.step, i.status, to_char(i.due_date, 'YYYY-MM-DD') AS due, i.invoice_number AS number, i.msme_eligible AS msme,
                (i.gross_total_paise - i.amount_settled_paise
                  - COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0))::text AS outstanding,
                c.entity_name AS client, c.email, t.legal_name AS supplier, app.reminders_consented(i.workspace_id) AS consented, c.reminders_paused AS paused, s.enabled
         FROM payment_reminders r JOIN invoices i ON i.invoice_id = r.invoice_id JOIN clients_promoters c ON c.client_id = i.client_id
         LEFT JOIN workspace_tax_profiles t ON t.workspace_id = i.workspace_id LEFT JOIN invoice_reminder_settings s ON s.invoice_id = i.invoice_id
         WHERE r.reminder_id = $1`,
        [ref],
      );
      const x = r.rows[0];
      if (!x || !x.email || !x.consented || x.paused || x.enabled === false || x.status === 'PAID' || x.status === 'CANCELLED' || Number(x.outstanding) <= 100) continue;
      const today = todayIST(this.now());
      const step = x.step === 'MANUAL' ? 'OVERDUE_7' : x.step;
      const m = reminderMessage({ step, supplierName: x.supplier ?? 'Your supplier', clientName: x.client, invoiceNumber: x.number, outstanding: Number(x.outstanding), dueDate: x.due, today, msmeEligible: x.msme });
      let ok = false;
      try {
        ok = (await this.email.send(x.email, m.subject, m.body + (await liveLinkLine(this.db, inv, this.now()))) ).ok;
      } catch {
        ok = false;
      }
      await this.db.query(`UPDATE wa_messages SET fallback_status = $2 WHERE provider_message_id = $1`, [id, ok ? 'SENT' : 'FAILED']);
      if (ok) sent++;
    }
    return sent;
  }
}
