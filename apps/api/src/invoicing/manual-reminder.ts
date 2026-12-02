import { MANUAL_REMINDER_COOLDOWN_HOURS, manualReminderStep, reminderMessage, todayIST, formatDateIN, formatTimeIST } from '@stageledger/domain';
import { normalizePhone } from '../auth/phone.js';
import type { Db } from '../auth/users.js';
import type { SendResult } from '../notify/senders.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import type { NoticeSenders } from './notice.js';

const TOLERANCE = 100;
type Channel = 'WHATSAPP' | 'EMAIL';

export interface SendNowState {
  available: boolean;
  /** Why not, in words. */
  reason: string | null;
  /** What would go out, and to whom. */
  preview: { channel: Channel; to: string; text: string; subject: string | null } | null;
  lastManualAt: string | null;
}

interface Facts {
  ws: string; number: string; type: string; status: string; due: string; msme: boolean; outstanding: number; client: string; phone: string | null; email: string | null;
  supplier: string | null; consented: boolean; manager: boolean; lastManual: string | null;
}

/** "Send reminder now" (US-07.13 follow-up): one tap sends today's fitting reminder, logged on the timeline like the automatic ones. */
export class ManualReminderService {
  constructor(private readonly db: Db, private readonly senders: NoticeSenders | null, private readonly now: () => Date = () => new Date()) {}

  private async facts(tx: Db, invoiceId: string): Promise<Facts> {
    const r = await tx.query<{
      ws: string; number: string; type: string; status: string; due: string; msme: boolean; outstanding: string; client: string; phone: string | null; email: string | null;
      supplier: string | null; consented: boolean; manager: boolean; last_manual: string | null;
    }>(
      `SELECT i.workspace_id AS ws, i.invoice_number AS number, i.invoice_type AS type, i.status, to_char(i.due_date, 'YYYY-MM-DD') AS due, i.msme_eligible AS msme,
              (i.gross_total_paise - i.amount_settled_paise
                - COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0))::text AS outstanding,
              c.entity_name AS client, c.phone, c.email, t.legal_name AS supplier, app.reminders_consented(i.workspace_id) AS consented, app.can_manage(i.workspace_id) AS manager,
              (SELECT max(r.sent_at)::text FROM payment_reminders r WHERE r.invoice_id = i.invoice_id AND r.step = 'MANUAL' AND r.status = 'SENT') AS last_manual
       FROM invoices i JOIN clients_promoters c ON c.client_id = i.client_id LEFT JOIN workspace_tax_profiles t ON t.workspace_id = i.workspace_id WHERE i.invoice_id = $1`,
      [invoiceId],
    );
    const x = r.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    if (!x.manager) throw new WsError('FORBIDDEN');
    return { ws: x.ws, number: x.number, type: x.type, status: x.status, due: x.due, msme: x.msme, outstanding: Number(x.outstanding), client: x.client, phone: x.phone, email: x.email, supplier: x.supplier, consented: x.consented, manager: x.manager, lastManual: x.last_manual };
  }

  private channels(f: Facts): Channel[] {
    const out: Channel[] = [];
    if (this.senders?.whatsapp && f.phone && normalizePhone(f.phone)) out.push('WHATSAPP');
    if (f.email) out.push('EMAIL');
    return out;
  }

  private blocked(f: Facts): string | null {
    if (f.type === 'CREDIT_NOTE' || f.type === 'DEBIT_NOTE') return 'A credit note cannot be chased';
    if (f.status === 'PAID' || f.status === 'CANCELLED' || f.outstanding <= TOLERANCE) return 'Nothing is owed on this invoice';
    if (!f.consented) return 'Allow messages to your clients first';
    if (!this.channels(f).length) return 'This client has no mobile number or email';
    if (f.lastManual) {
      const next = new Date(new Date(f.lastManual).getTime() + MANUAL_REMINDER_COOLDOWN_HOURS * 3_600_000);
      if (next > this.now()) return `You sent a reminder just now. You can send another after ${formatTimeIST(next)} on ${formatDateIN(next)}.`;
    }
    return null;
  }

  private message(f: Facts) {
    const today = todayIST(this.now());
    return reminderMessage({ step: manualReminderStep(f.due, today), supplierName: f.supplier ?? 'Your supplier', clientName: f.client, invoiceNumber: f.number, outstanding: f.outstanding, dueDate: f.due, today, msmeEligible: f.msme });
  }

  state(userId: string, invoiceId: string): Promise<SendNowState> {
    return this.db.asUser(userId, async (tx) => {
      const f = await this.facts(tx, invoiceId);
      const reason = this.blocked(f);
      const ch = this.channels(f)[0];
      const m = this.message(f);
      return {
        available: !reason,
        reason,
        preview: reason || !ch ? null : { channel: ch, to: ch === 'WHATSAPP' ? normalizePhone(f.phone!)! : f.email!, text: m.body, subject: ch === 'EMAIL' ? m.subject : null },
        lastManualAt: f.lastManual ? new Date(f.lastManual).toISOString() : null,
      };
    }).catch(mapDbError);
  }

  /** Send now. WhatsApp first if the client has a number; if it fails, email once. The outcome is logged either way. */
  async send(userId: string, invoiceId: string): Promise<{ channel: Channel }> {
    if (!this.senders) throw new WsError('INVALID', 'Sending messages is not set up on this server yet');
    const f = await this.db.asUser(userId, async (tx) => {
      const x = await this.facts(tx, invoiceId);
      const reason = this.blocked(x);
      if (reason) throw new WsError(x.lastManual && reason.startsWith('You sent') ? 'DUPLICATE' : 'INVALID', reason);
      return x;
    }).catch(mapDbError);
    const m = this.message(f);
    const at = this.now();
    let last = '';
    for (const channel of this.channels(f)) {
      let res: SendResult;
      try {
        res = channel === 'WHATSAPP' ? await this.senders.whatsapp!.sendTemplate(normalizePhone(f.phone!)!, m.template, m.params) : await this.senders.email.send(f.email!, m.subject, m.body + (await this.linkLine(invoiceId)));
      } catch (e) {
        res = { ok: false, permanent: false, error: (e as Error).message };
      }
      if (res.ok) {
        await this.log(userId, invoiceId, channel, 'SENT', null, at, channel === 'WHATSAPP' ? res.id : null);
        return { channel };
      }
      last = `${channel}: ${res.error}`;
      await this.log(userId, invoiceId, channel, 'FAILED', res.error, at, null);
    }
    throw new WsError('INVALID', 'The reminder could not be delivered. Nothing was sent; you can try again.' + (last ? '' : ''));
  }

  private linkLine(invoiceId: string): Promise<string> {
    return this.db.query<{ url: string }>(`SELECT short_url AS url FROM payment_links WHERE invoice_id = $1 AND status = 'ACTIVE' AND expires_at > $2 ORDER BY created_at DESC LIMIT 1`, [invoiceId, this.now().toISOString()]).then((r) => (r.rows[0] ? `\n\nYou can also pay online: ${r.rows[0].url}` : ''), () => '');
  }

  private log(userId: string, invoiceId: string, channel: Channel, status: 'SENT' | 'FAILED', error: string | null, at: Date, providerId: string | null): Promise<unknown> {
    return this.db
      .asUser(userId, (tx) => tx.query(`SELECT app.record_manual_reminder($1,$2,$3,$4,$5,$6)`, [invoiceId, channel, status, error, at.toISOString(), providerId]))
      .catch((e) => {
        if (/REMINDER_FORBIDDEN/.test((e as Error).message ?? '')) throw new WsError('FORBIDDEN');
        return mapDbError(e);
      });
  }
}
