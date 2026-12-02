import { randomUUID } from 'node:crypto';
import { formatDateIN, formatINR, planPaymentMethods } from '@stageledger/domain';
import { normalizePhone } from '../auth/phone.js';
import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

const TOLERANCE = 100;
const LINK_DAYS = 30;

export interface CreateLinkRequest {
  /** Our own id for the link; sent as Razorpay's unique `reference_id`. */
  referenceId: string;
  amountPaise: number;
  description: string;
  invoiceId: string;
  customer: { name: string; contact?: string; email?: string };
  /** Unix seconds. */
  expireBy: number;
}
export type CreateLinkResult = { ok: true; id: string; url: string } | { ok: false; error: string };

/** The payment gateway as seen from the invoicing code, so tests can use a fake. */
export interface PaymentLinkProvider {
  create(req: CreateLinkRequest): Promise<CreateLinkResult>;
  cancel(providerLinkId: string): Promise<boolean>;
}

/** Razorpay Payment Links API (https://razorpay.com/docs/api/payments/payment-links/). Customers are not notified by Razorpay; the artist shares the link. */
export class RazorpayLinks implements PaymentLinkProvider {
  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly base = 'https://api.razorpay.com/v1',
  ) {}

  private headers() {
    return { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}` };
  }

  async create(r: CreateLinkRequest): Promise<CreateLinkResult> {
    const customer: Record<string, string> = { name: r.customer.name };
    if (r.customer.contact) customer['contact'] = r.customer.contact;
    if (r.customer.email) customer['email'] = r.customer.email;
    try {
      const res = await this.fetchImpl(`${this.base}/payment_links`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          amount: r.amountPaise, currency: 'INR', accept_partial: false, reference_id: r.referenceId, description: r.description.slice(0, 2048),
          customer, notify: { sms: false, email: false }, reminder_enable: false, expire_by: r.expireBy, notes: { invoice_id: r.invoiceId },
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { id?: string; short_url?: string; error?: { description?: string } };
      if (res.ok && j.id && j.short_url) return { ok: true, id: j.id, url: j.short_url };
      return { ok: false, error: j.error?.description ?? `Razorpay answered ${res.status}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async cancel(id: string): Promise<boolean> {
    try {
      return (await this.fetchImpl(`${this.base}/payment_links/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: this.headers() })).ok;
    } catch {
      return false;
    }
  }
}

export interface PaymentLinkState {
  available: boolean;
  /** Why a link cannot be made, in words. */
  reason: string | null;
  link: { url: string; amountPaise: number; expiresAt: string; status: 'ACTIVE' | 'PAID' | 'CANCELLED' | 'EXPIRED'; stale: boolean } | null;
  /** What the gateway would take from the amount owed, so the artist can choose a free UPI payment instead (US-07.14). */
  fee: { percent: string; feePaise: number; youReceivePaise: number; note: string } | null;
  /** Ready-to-send wording for the client, when there is a usable link. */
  shareText: string | null;
}

interface Facts {
  ws: string; number: string; type: string; status: string; outstanding: number; client: string; phone: string | null; email: string | null; supplier: string | null; manager: boolean;
  link: { id: string; provider_id: string; url: string; amount: number; status: 'ACTIVE' | 'PAID' | 'CANCELLED'; expires_at: string } | null;
}

/** "Pay online" links for invoices: one live link per invoice, for exactly what is still owed. */
export class PaymentLinkService {
  constructor(private readonly db: Db, private readonly provider: PaymentLinkProvider | null, private readonly now: () => Date = () => new Date()) {}

  private async facts(tx: Db, invoiceId: string): Promise<Facts> {
    const r = await tx.query<{
      ws: string; number: string; type: string; status: string; outstanding: string; client: string; phone: string | null; email: string | null; supplier: string | null; manager: boolean;
      l_id: string | null; l_pid: string | null; l_url: string | null; l_amt: string | null; l_status: 'ACTIVE' | 'PAID' | 'CANCELLED' | null; l_exp: string | null;
    }>(
      `SELECT i.workspace_id AS ws, i.invoice_number AS number, i.invoice_type AS type, i.status,
              (i.gross_total_paise - i.amount_settled_paise
                - COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0))::text AS outstanding,
              c.entity_name AS client, c.phone, c.email, t.legal_name AS supplier, app.can_manage(i.workspace_id) AS manager,
              l.link_id AS l_id, l.provider_link_id AS l_pid, l.short_url AS l_url, l.amount_paise::text AS l_amt, l.status AS l_status, l.expires_at::text AS l_exp
       FROM invoices i JOIN clients_promoters c ON c.client_id = i.client_id LEFT JOIN workspace_tax_profiles t ON t.workspace_id = i.workspace_id
       LEFT JOIN LATERAL (SELECT * FROM payment_links p WHERE p.invoice_id = i.invoice_id ORDER BY (p.status = 'ACTIVE') DESC, p.created_at DESC LIMIT 1) l ON true
       WHERE i.invoice_id = $1`,
      [invoiceId],
    );
    const x = r.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    if (!x.manager) throw new WsError('FORBIDDEN');
    return {
      ws: x.ws, number: x.number, type: x.type, status: x.status, outstanding: Number(x.outstanding), client: x.client, phone: x.phone, email: x.email, supplier: x.supplier, manager: x.manager,
      link: x.l_id ? { id: x.l_id, provider_id: x.l_pid!, url: x.l_url!, amount: Number(x.l_amt), status: x.l_status!, expires_at: x.l_exp! } : null,
    };
  }

  private blocked(f: Facts): string | null {
    if (f.type === 'CREDIT_NOTE' || f.type === 'DEBIT_NOTE') return 'A credit note cannot be paid online';
    if (f.status === 'DRAFT') return 'Issue the invoice first';
    if (f.status === 'PAID' || f.status === 'CANCELLED' || f.outstanding <= TOLERANCE) return 'Nothing is owed on this invoice';
    if (!this.provider) return 'Online payment is not set up on this server yet';
    return null;
  }

  private view(f: Facts): PaymentLinkState {
    const reason = this.blocked(f);
    const l = f.link;
    const expired = !!l && l.status === 'ACTIVE' && new Date(l.expires_at) <= this.now();
    const status = !l ? null : expired ? ('EXPIRED' as const) : l.status;
    const stale = !!l && l.status === 'ACTIVE' && Math.abs(l.amount - f.outstanding) > TOLERANCE;
    const usable = !!l && status === 'ACTIVE' && !stale;
    const owed = f.outstanding;
    const feePaise = owed > TOLERANCE ? planPaymentMethods(owed).gatewayFeeAvoided : 0;
    return {
      available: !reason,
      reason,
      fee: owed > TOLERANCE ? { percent: '2.36', feePaise, youReceivePaise: owed - feePaise, note: 'The gateway takes about 2% plus GST. A direct UPI or bank transfer costs nothing.' } : null,
      link: l && status ? { url: l.url, amountPaise: l.amount, expiresAt: new Date(l.expires_at).toISOString(), status, stale } : null,
      shareText: usable ? `Hello ${f.client}, you can pay ${f.supplier ?? 'us'} for invoice ${f.number} (${formatINR(l!.amount)}) online here: ${l!.url} The link works until ${formatDateIN(new Date(l!.expires_at).toISOString().slice(0, 10))}.` : null,
    };
  }

  state(userId: string, invoiceId: string): Promise<PaymentLinkState> {
    return this.db.asUser(userId, async (tx) => this.view(await this.facts(tx, invoiceId))).catch(mapDbError);
  }

  /** The link for what is owed now: reuses today's live link, or cancels an out-of-date one and makes a new one. */
  async create(userId: string, invoiceId: string): Promise<PaymentLinkState & { reused: boolean }> {
    const f = await this.db.asUser(userId, (tx) => this.facts(tx, invoiceId)).catch(mapDbError);
    const reason = this.blocked(f);
    if (reason) throw new WsError('INVALID', reason);
    const current = this.view(f);
    if (current.shareText) return { ...current, reused: true };
    const provider = this.provider!;
    const old = f.link?.status === 'ACTIVE' ? f.link : null;
    if (old && !(await provider.cancel(old.provider_id))) {
      // If Razorpay will not cancel it we must not make a second live link for the same invoice.
      throw new WsError('INVALID', 'The old payment link could not be closed. Try again in a moment.');
    }
    const linkId = randomUUID();
    const expires = new Date(this.now().getTime() + LINK_DAYS * 86_400_000);
    const phone = f.phone ? normalizePhone(f.phone) : null;
    const made = await provider.create({
      referenceId: linkId, amountPaise: f.outstanding, invoiceId, expireBy: Math.floor(expires.getTime() / 1000),
      description: `Invoice ${f.number}${f.supplier ? ` from ${f.supplier}` : ''}`,
      customer: { name: f.client, ...(phone ? { contact: phone } : {}), ...(f.email ? { email: f.email } : {}) },
    });
    if (!made.ok) throw new WsError('INVALID', `The payment link could not be made: ${made.error}`);
    await this.db
      .asUser(userId, async (tx) => {
        if (old) await tx.query(`UPDATE payment_links SET status = 'CANCELLED', closed_at = $2 WHERE link_id = $1 AND status = 'ACTIVE'`, [old.id, this.now().toISOString()]);
        await tx.query(
          `INSERT INTO payment_links (link_id, workspace_id, invoice_id, provider, provider_link_id, short_url, amount_paise, expires_at, created_by, created_at) VALUES ($1,$2,$3,'RAZORPAY',$4,$5,$6,$7,$8,$9)`,
          [linkId, f.ws, invoiceId, made.id, made.url, f.outstanding, expires.toISOString(), userId, this.now().toISOString()],
        );
      })
      .catch((e) => {
        if (/payment_links_one_active/.test((e as Error).message ?? '')) throw new WsError('DUPLICATE', 'A payment link was just made for this invoice. Reload and use it.');
        return mapDbError(e);
      });
    const after = await this.db.asUser(userId, (tx) => this.facts(tx, invoiceId)).catch(mapDbError);
    return { ...this.view(after), reused: false };
  }

  /** After a payment or a cancellation: if nothing is owed any more, close the live link so nobody pays twice. Never throws. */
  async closeIfSettled(userId: string, invoiceId: string): Promise<void> {
    try {
      const f = await this.db.asUser(userId, (tx) => this.facts(tx, invoiceId));
      const l = f.link;
      if (!l || l.status !== 'ACTIVE') return;
      if (!(f.status === 'PAID' || f.status === 'CANCELLED' || f.outstanding <= TOLERANCE)) return;
      await this.provider?.cancel(l.provider_id).catch(() => false);
      await this.db.asUser(userId, (tx) => tx.query(`UPDATE payment_links SET status = 'CANCELLED', closed_at = $2 WHERE link_id = $1 AND status = 'ACTIVE'`, [l.id, this.now().toISOString()]));
    } catch {
      // best effort: the webhook and the next request also close it
    }
  }

  /** Close the live link, e.g. when the artist agrees another way of paying with the client. */
  async cancel(userId: string, invoiceId: string): Promise<PaymentLinkState> {
    const f = await this.db.asUser(userId, (tx) => this.facts(tx, invoiceId)).catch(mapDbError);
    const l = f.link;
    if (!l || l.status !== 'ACTIVE') throw new WsError('INVALID', 'There is no live payment link on this invoice');
    if (!this.provider || !(await this.provider.cancel(l.provider_id))) throw new WsError('INVALID', 'The payment link could not be closed. Try again in a moment.');
    await this.db.asUser(userId, (tx) => tx.query(`UPDATE payment_links SET status = 'CANCELLED', closed_at = $2 WHERE link_id = $1 AND status = 'ACTIVE'`, [l.id, this.now().toISOString()])).catch(mapDbError);
    return this.state(userId, invoiceId);
  }
}

/** A line to add to an email when the invoice has a live payment link; empty otherwise. Read-only, works on any query handle. */
export async function liveLinkLine(q: Pick<Db, 'query'>, invoiceId: string, now: Date): Promise<string> {
  const r = await q.query<{ url: string }>(`SELECT short_url AS url FROM payment_links WHERE invoice_id = $1 AND status = 'ACTIVE' AND expires_at > $2 ORDER BY created_at DESC LIMIT 1`, [invoiceId, now.toISOString()]);
  return r.rows[0] ? `\n\nYou can also pay online: ${r.rows[0].url}` : '';
}
