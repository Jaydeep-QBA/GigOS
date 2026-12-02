import {
  addDays, buildUpiUri, formatDateIN, gentleNotice, isValidVpa, NOTICE_COOLDOWN_DAYS, overdueState, planPaymentMethods, todayIST, type GentleNotice,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import type { EmailSender, SendResult, WhatsAppSender } from '../notify/senders.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import type { Delivery } from './reminders.js';

const TOLERANCE = 100;

export interface NoticeSenders {
  email: EmailSender;
  whatsapp: WhatsAppSender | null;
}

export interface NoticeState {
  eligible: { ok: true } | { ok: false; reason: string };
  draft: { subject: string; body: string; whatsappText: string } | null;
  channels: { email: string | null; whatsapp: string | null };
  consented: boolean;
  nextAllowedOn: string | null;
  history: { id: string; at: string; channel: 'EMAIL' | 'WHATSAPP'; recipient: string; status: 'SENT' | 'FAILED'; error: string | null; sha256: string; delivery: Delivery | null }[];
}

interface Facts {
  ws: string; number: string; type: string; status: string; date: string; due: string; gross: number; settled: number; credited: number; msme: boolean;
  client: string; email: string | null; phone: string | null; supplier: string | null; vpa: string | null; consented: boolean; manager: boolean;
}

/** The gentle s.43B(h) notice (US-08.09): drafted for editing, sent only on the artist's confirmation, logged and hashed. */
export class NoticeService {
  constructor(private readonly db: Db, private readonly store: EvidenceStore, private readonly senders: NoticeSenders | null, private readonly now: () => Date = () => new Date()) {}

  private async facts(tx: Db, invoiceId: string): Promise<Facts> {
    const r = await tx.query<{
      ws: string; number: string; type: string; status: string; date: string; due: string; gross: string; settled: string; credited: string; msme: boolean;
      client: string; email: string | null; phone: string | null; supplier: string | null; vpa: string | null; consented: boolean; manager: boolean;
    }>(
      `SELECT i.workspace_id AS ws, i.invoice_number AS number, i.invoice_type AS type, i.status, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, to_char(i.due_date, 'YYYY-MM-DD') AS due,
              i.gross_total_paise::text AS gross, i.amount_settled_paise::text AS settled, i.msme_eligible AS msme,
              COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0)::text AS credited,
              c.entity_name AS client, c.email, c.phone, t.legal_name AS supplier, t.upi_vpa AS vpa, app.reminders_consented(i.workspace_id) AS consented, app.can_manage(i.workspace_id) AS manager
       FROM invoices i JOIN clients_promoters c ON c.client_id = i.client_id LEFT JOIN workspace_tax_profiles t ON t.workspace_id = i.workspace_id WHERE i.invoice_id = $1`,
      [invoiceId],
    );
    const x = r.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    if (!x.manager) throw new WsError('FORBIDDEN');
    return { ...x, gross: Number(x.gross), settled: Number(x.settled), credited: Number(x.credited) };
  }

  private assess(f: Facts, asOf: string) {
    const isNote = f.type === 'CREDIT_NOTE' || f.type === 'DEBIT_NOTE';
    const outstanding = isNote || f.status === 'CANCELLED' ? 0 : Math.max(0, f.gross - f.settled - f.credited);
    const live = outstanding > TOLERANCE ? outstanding : 0;
    const st = overdueState(f.date, f.due, asOf);
    let reason: string | null = null;
    if (isNote) reason = 'A credit note cannot be chased';
    else if (!live) reason = 'Nothing is owed on this invoice';
    else if (!f.msme) reason = 'This notice is only for invoices covered by the MSME payment rules';
    else if (st.state !== 'MSME_BREACH') reason = st.state === 'NOT_DUE' ? 'The invoice is not yet due' : 'The invoice is overdue but still inside the 45-day limit';
    return { live, daysOverdue: st.daysOverdue, reason };
  }

  private draft(f: Facts, live: number, daysOverdue: number): GentleNotice {
    let upiUri: string | null = null;
    if (f.vpa && isValidVpa(f.vpa) && planPaymentMethods(live).showQr) {
      upiUri = buildUpiUri({ vpa: f.vpa, payeeName: f.supplier ?? 'Supplier', amount: live, note: f.number });
    }
    return gentleNotice({ supplierName: f.supplier ?? 'The supplier', clientName: f.client, invoiceNumber: f.number, invoiceDate: f.date, dueDate: f.due, outstanding: live, daysOverdue, upiUri });
  }

  /** The draft, who it can go to, and what was already sent (the invoice timeline). */
  state(userId: string, invoiceId: string): Promise<NoticeState> {
    const asOf = todayIST(this.now());
    return this.db.asUser(userId, async (tx) => {
      const f = await this.facts(tx, invoiceId);
      const a = this.assess(f, asOf);
      const h = await tx.query<{ id: string; at: string; channel: 'EMAIL' | 'WHATSAPP'; recipient: string; status: 'SENT' | 'FAILED'; error: string | null; sha: string; d_status: Delivery['status'] | null; d_at: string | null; r_at: string | null; d_fail: string | null; d_fb: 'SENT' | 'FAILED' | null }>(
        `SELECT n.notice_id AS id, n.created_at::text AS at, n.channel, n.recipient, n.status, n.error, n.body_sha256 AS sha, w.status AS d_status, w.delivered_at::text AS d_at, w.read_at::text AS r_at, w.failure AS d_fail, w.fallback_status AS d_fb
         FROM invoice_notices n LEFT JOIN wa_messages w ON w.kind = 'NOTICE' AND w.ref_id = n.notice_id WHERE n.invoice_id = $1 ORDER BY n.created_at DESC LIMIT 20`,
        [invoiceId],
      );
      const history = h.rows.map((x) => ({ id: x.id, at: new Date(x.at).toISOString(), channel: x.channel, recipient: x.recipient, status: x.status, error: x.error, sha256: x.sha, delivery: x.d_status ? { status: x.d_status, deliveredAt: x.d_at ? new Date(x.d_at).toISOString() : null, readAt: x.r_at ? new Date(x.r_at).toISOString() : null, failure: x.d_fail, fallback: x.d_fb } : null }));
      const lastSent = h.rows.find((x) => x.status === 'SENT');
      const next = lastSent ? addDays(todayIST(new Date(lastSent.at)), NOTICE_COOLDOWN_DAYS) : null;
      const d = a.reason ? null : this.draft(f, a.live, a.daysOverdue);
      return {
        eligible: a.reason ? { ok: false as const, reason: a.reason } : { ok: true as const },
        draft: d ? { subject: d.subject, body: d.body, whatsappText: d.whatsappText } : null,
        channels: { email: f.email, whatsapp: this.senders?.whatsapp ? f.phone : null },
        consented: f.consented,
        nextAllowedOn: next && next > asOf ? next : null,
        history,
      };
    }).catch(mapDbError);
  }

  /** Send after the artist has read and confirmed the text. The text and its SHA-256 are kept whether or not it is delivered. */
  async send(userId: string, invoiceId: string, req: { channel: 'EMAIL' | 'WHATSAPP'; subject?: string; body?: string }): Promise<{ status: 'SENT'; sha256: string }> {
    if (!this.senders) throw new WsError('INVALID', 'Sending messages is not set up on this server yet');
    const asOf = todayIST(this.now());
    const ctx = await this.db.asUser(userId, async (tx) => {
      const f = await this.facts(tx, invoiceId);
      const a = this.assess(f, asOf);
      if (a.reason) throw new WsError('INVALID', a.reason);
      if (!f.consented) throw new WsError('INVALID', 'Allow messages to your clients first (reminders consent)');
      const last = await tx.query<{ at: string }>(`SELECT created_at::text AS at FROM invoice_notices WHERE invoice_id = $1 AND status = 'SENT' ORDER BY created_at DESC LIMIT 1`, [invoiceId]);
      if (last.rows[0]) {
        const next = addDays(todayIST(new Date(last.rows[0].at)), NOTICE_COOLDOWN_DAYS);
        if (next > asOf) throw new WsError('DUPLICATE', `A notice went out recently. You can send another on ${formatDateIN(next)}.`);
      }
      return { f, a };
    }).catch(mapDbError);
    const { f, a } = ctx;
    const d = this.draft(f, a.live, a.daysOverdue);
    let subject: string | null = null;
    let text: string;
    let to: string;
    if (req.channel === 'EMAIL') {
      if (!f.email) throw new WsError('INVALID', 'This client has no email address');
      subject = (req.subject ?? d.subject).trim();
      text = (req.body ?? d.body).trim();
      if (!subject || !text) throw new WsError('INVALID', 'The notice needs a subject and some text');
      to = f.email;
    } else {
      if (!this.senders.whatsapp || !f.phone) throw new WsError('INVALID', 'This client has no WhatsApp number');
      text = d.whatsappText; // an approved template: the wording is fixed
      to = f.phone;
    }
    const bytes = new TextEncoder().encode(`${subject ? `Subject: ${subject}\n\n` : ''}${text}\n`);
    const sha = sha256Hex(bytes);
    const key = `notices/${f.ws}/${invoiceId}/${sha}.txt`;
    await this.store.putOnce(key, bytes);

    let res: SendResult;
    try {
      if (req.channel === 'EMAIL') {
        const pdf = await this.store.get(`invoices/${f.ws}/${invoiceId}.pdf`);
        res = await this.senders.email.send(to, subject!, text, [{ name: `${f.number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`, contentType: 'application/pdf', bytes: pdf }]);
      } else {
        res = await this.senders.whatsapp!.sendTemplate(to, d.whatsappTemplate, d.whatsappParams);
      }
    } catch (e) {
      res = { ok: false, permanent: false, error: (e as Error).message };
    }
    await this.db
      .asUser(userId, async (tx) => {
        const n = await tx.query<{ id: string }>(`SELECT app.record_invoice_notice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS id`, [invoiceId, req.channel, to, subject, text, key, sha, bytes.length, res.ok ? 'SENT' : 'FAILED', res.ok ? null : res.error, this.now().toISOString()]);
        if (res.ok && req.channel === 'WHATSAPP') await tx.query(`SELECT app.track_wa_message($1, 'NOTICE', $2, $3, $4)`, [invoiceId, n.rows[0]!.id, res.id, this.now().toISOString()]);
      })
      .catch((e) => {
        if (/NOTICE_FORBIDDEN/.test((e as Error).message ?? '')) throw new WsError('FORBIDDEN');
        return mapDbError(e);
      });
    if (!res.ok) throw new WsError('INVALID', 'The notice could not be delivered. Nothing was sent; you can try again.');
    return { status: 'SENT', sha256: sha };
  }
}
