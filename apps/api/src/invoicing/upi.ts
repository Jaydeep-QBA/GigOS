import { buildUpiUri, isValidVpa, planPaymentMethods } from '@stageledger/domain';
import QRCode from 'qrcode';
import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export interface UpiState {
  available: boolean;
  /** Why there is no QR, in words. */
  reason: string | null;
  amountPaise: number;
  vpa: string | null;
  uri: string | null;
  /** PNG as a data URL, ready for an image. */
  qrDataUrl: string | null;
}

/** The artist's own UPI QR for what is still owed, inside the app (the issued PDF carries the one for the full amount). */
export class UpiService {
  constructor(private readonly db: Db) {}

  state(userId: string, invoiceId: string): Promise<UpiState> {
    return this.db
      .asUser(userId, async (tx) => {
        const r = await tx.query<{ type: string; status: string; number: string; outstanding: string; vpa: string | null; supplier: string | null; manager: boolean }>(
          `SELECT i.invoice_type AS type, i.status, i.invoice_number AS number,
                  (i.gross_total_paise - i.amount_settled_paise
                    - COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0))::text AS outstanding,
                  t.upi_vpa AS vpa, t.legal_name AS supplier, app.can_manage(i.workspace_id) AS manager
           FROM invoices i LEFT JOIN workspace_tax_profiles t ON t.workspace_id = i.workspace_id WHERE i.invoice_id = $1`,
          [invoiceId],
        );
        const x = r.rows[0];
        if (!x) throw new WsError('NOT_FOUND');
        if (!x.manager) throw new WsError('FORBIDDEN');
        const amount = Number(x.outstanding);
        const none = (reason: string): UpiState => ({ available: false, reason, amountPaise: Math.max(0, amount), vpa: x.vpa, uri: null, qrDataUrl: null });
        if (x.type === 'CREDIT_NOTE' || x.type === 'DEBIT_NOTE') return none('A credit note cannot be paid');
        if (x.status === 'DRAFT') return none('Issue the invoice first');
        if (x.status === 'PAID' || x.status === 'CANCELLED' || amount <= 100) return none('Nothing is owed on this invoice');
        if (!x.vpa || !isValidVpa(x.vpa)) return none('Add your UPI ID in the tax profile');
        if (!planPaymentMethods(amount).showQr) return none('This is above the UPI limit of ₹1 lakh. Ask for a bank transfer (NEFT/RTGS).');
        const uri = buildUpiUri({ vpa: x.vpa, payeeName: x.supplier ?? 'Supplier', amount, note: x.number });
        const png = await QRCode.toBuffer(uri, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
        return { available: true, reason: null, amountPaise: amount, vpa: x.vpa, uri, qrDataUrl: `data:image/png;base64,${png.toString('base64')}` };
      })
      .catch(mapDbError);
  }
}
