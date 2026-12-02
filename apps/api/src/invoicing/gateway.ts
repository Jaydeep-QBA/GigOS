import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { todayIST } from '@stageledger/domain';
import { z } from 'zod';
import type { Db } from '../auth/users.js';
import type { EvidenceStore } from '../evidence.js';
import { WsError } from '../workspaces/repo.js';
import type { InvoiceService } from './service.js';

/** Razorpay signs the raw body with the webhook secret (HMAC-SHA256, hex) in `X-Razorpay-Signature`. */
export function verifyRazorpaySignature(raw: Uint8Array, header: string | undefined, secret: string): boolean {
  if (!header || !/^[0-9a-f]+$/i.test(header)) return false;
  const expected = createHmac('sha256', secret).update(raw).digest();
  const given = Buffer.from(header, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const payment = z
  .object({
    id: z.string().min(1),
    amount: z.number().int(),
    currency: z.string().optional(),
    status: z.string().optional(),
    method: z.string().optional(),
    created_at: z.number().optional(),
    notes: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional(),
  })
  .passthrough();

const envelope = z.object({ event: z.string(), payload: z.object({ payment: z.object({ entity: payment }).optional() }).passthrough().optional() }).passthrough();

const EVENTS = new Set(['payment.captured', 'payment_link.paid', 'order.paid']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GatewayOutcome =
  | { result: 'IGNORED_EVENT' }
  | { result: 'DUPLICATE' }
  | { result: 'APPLIED' | 'IGNORED' | 'REJECTED'; reason: string | null };

const METHODS: Record<string, 'UPI' | 'NEFT' | 'OTHER'> = { upi: 'UPI', netbanking: 'NEFT' };

/**
 * Marks invoices paid when the payment gateway confirms a captured payment. The invoice is named in the payment's notes
 * (`invoice_id`) when the payment link is created. Each provider payment is applied once, whatever the number of events or
 * retries; anything that cannot safely be applied (unknown invoice, more than is owed, already paid) is kept as REJECTED or
 * IGNORED for a person to look at, and is never guessed at. Runs as the system role.
 */
export class GatewayService {
  constructor(
    private readonly db: Db,
    private readonly store: EvidenceStore,
    private readonly invoices: InvoiceService,
    private readonly secret: string,
  ) {}

  verify(raw: Uint8Array, signature: string | undefined): boolean {
    return verifyRazorpaySignature(raw, signature, this.secret);
  }

  async handle(raw: Buffer, eventHeaderId?: string): Promise<GatewayOutcome> {
    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new WsError('INVALID', 'Invalid JSON');
    }
    const env = envelope.safeParse(json);
    if (!env.success || !EVENTS.has(env.data.event) || !env.data.payload?.payment) return { result: 'IGNORED_EVENT' };
    const p = env.data.payload.payment.entity;
    const sha = createHash('sha256').update(raw).digest('hex');
    const notes = Array.isArray(p.notes) ? {} : (p.notes ?? {});
    const wanted = typeof notes['invoice_id'] === 'string' ? (notes['invoice_id'] as string) : null;
    const base = { providerPaymentId: p.id, providerEventId: eventHeaderId ?? null, amount: p.amount, sha };

    return this.db.transaction(async (tx) => {
      const seen = await tx.query(`SELECT 1 FROM gateway_events WHERE provider = 'RAZORPAY' AND provider_payment_id = $1`, [p.id]);
      if (seen.rows.length) return { result: 'DUPLICATE' } as GatewayOutcome;

      const inv = wanted && UUID.test(wanted) ? (await tx.query<{ ws: string }>(`SELECT workspace_id AS ws FROM invoices WHERE invoice_id = $1`, [wanted])).rows[0] : undefined;
      const record = async (status: 'APPLIED' | 'IGNORED' | 'REJECTED', reason: string | null, paymentRow: string | null) => {
        await tx.query(
          `INSERT INTO gateway_events (provider, provider_event_id, provider_payment_id, workspace_id, invoice_id, amount_paise, status, reason, payload_sha256, payment_id) VALUES ('RAZORPAY',$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [base.providerEventId, base.providerPaymentId, inv?.ws ?? null, inv ? wanted : null, base.amount, status, reason, base.sha, paymentRow],
        );
        return { result: status, reason } as GatewayOutcome;
      };

      if (!inv) return record('IGNORED', wanted ? 'UNKNOWN_INVOICE' : 'NO_INVOICE_IN_NOTES', null);
      if (p.status && p.status !== 'captured') return record('IGNORED', `STATUS_${p.status.toUpperCase()}`, null);
      if (p.currency && p.currency !== 'INR') return record('IGNORED', 'NOT_INR', null);
      if (p.amount <= 0) return record('REJECTED', 'BAD_AMOUNT', null);

      // The raw callback is kept write-once, as evidence of what the gateway told us and when.
      const key = `gateway/${inv.ws}/${sha}.json`;
      await this.store.putOnce(key, raw);
      await tx.query(
        `INSERT INTO evidence_artifacts (workspace_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
         VALUES ($1,'APP',$2,$3,'application/json',$4,$5::jsonb,'APPROVED') ON CONFLICT (raw_object_key) DO NOTHING`,
        [inv.ws, key, sha, raw.length, JSON.stringify({ kind: 'GATEWAY_EVENT', provider: 'RAZORPAY', paymentId: p.id })],
      );

      try {
        await tx.query('SAVEPOINT apply');
        const receivedOn = todayIST(p.created_at ? new Date(p.created_at * 1000) : new Date());
        const out = await this.invoices.applyPayment(tx, wanted!, { creditPaise: p.amount, tdsPaise: 0, receivedOn, utr: p.id, method: METHODS[(p.method ?? '').toLowerCase()] ?? 'OTHER' }, null, 'GATEWAY');
        await tx.query('RELEASE SAVEPOINT apply');
        const row = await tx.query<{ id: string }>(`SELECT payment_id AS id FROM payments WHERE workspace_id = $1 AND utr = $2`, [inv.ws, p.id]);
        void out;
        // The link that was paid is finished; so is any other live link once nothing is owed.
        const linkId = (json as { payload?: { payment_link?: { entity?: { id?: unknown } } } }).payload?.payment_link?.entity?.id;
        await tx.query(
          `UPDATE payment_links SET status = 'PAID', closed_at = now() WHERE invoice_id = $1 AND status = 'ACTIVE' AND (provider_link_id = $2 OR EXISTS (SELECT 1 FROM invoices WHERE invoice_id = $1 AND status = 'PAID'))`,
          [wanted, typeof linkId === 'string' ? linkId : null],
        );
        return record('APPLIED', null, row.rows[0]?.id ?? null);
      } catch (e) {
        if (!(e instanceof WsError)) throw e; // a database fault: roll back so the gateway retries
        await tx.query('ROLLBACK TO SAVEPOINT apply');
        const reason = /more than the invoice outstanding/.test(e.message) ? 'MORE_THAN_OUTSTANDING' : /already paid/.test(e.message) ? 'ALREADY_PAID' : /cancelled/.test(e.message) ? 'CANCELLED' : /credit note/.test(e.message) ? 'CREDIT_NOTE' : e.code;
        return record('REJECTED', reason, null);
      }
    });
  }

  /** Payments the gateway confirmed but we could not apply, for a manager to look at. */
  unresolved(userId: string, wsId: string): Promise<{ id: string; paymentId: string; invoiceId: string | null; amountPaise: number; status: string; reason: string | null; at: string }[]> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ id: string; pid: string; inv: string | null; amt: string; status: string; reason: string | null; at: string }>(
        `SELECT event_id AS id, provider_payment_id AS pid, invoice_id AS inv, amount_paise::text AS amt, status, reason, created_at::text AS at FROM gateway_events WHERE workspace_id = $1 AND status <> 'APPLIED' ORDER BY created_at DESC LIMIT 50`,
        [wsId],
      );
      return r.rows.map((x) => ({ id: x.id, paymentId: x.pid, invoiceId: x.inv, amountPaise: Number(x.amt), status: x.status, reason: x.reason, at: new Date(x.at).toISOString() }));
    });
  }
}
