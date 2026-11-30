import { applyBps, rupees, type Paise } from './money.js';

/** Zero-MDR UPI collection helpers (US-07.09, US-06.07). */

const VPA_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;

export function isValidVpa(vpa: string): boolean {
  return VPA_RE.test(vpa);
}

export interface UpiPayment {
  vpa: string;
  payeeName: string;
  amount: Paise;
  /** Invoice number (or gig + date for bandmate payouts); used as the transaction note. */
  note: string;
}

/** Amount-locked `upi://pay` URI. `am` is rupees with two decimals per the NPCI linking spec. */
export function buildUpiUri(p: UpiPayment): string {
  if (!isValidVpa(p.vpa)) throw new RangeError(`Invalid UPI VPA ${p.vpa}`);
  if (!Number.isSafeInteger(p.amount) || p.amount <= 0) throw new RangeError('UPI amount must be positive paise');
  const am = `${Math.floor(p.amount / 100)}.${String(p.amount % 100).padStart(2, '0')}`;
  const q = [
    ['pa', p.vpa],
    ['pn', p.payeeName],
    ['am', am],
    ['cu', 'INR'],
    ['tn', p.note],
  ]
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join('&');
  return `upi://pay?${q}`;
}

export interface PaymentMethodPlan {
  primary: 'UPI' | 'NEFT_RTGS';
  showQr: boolean;
  /** What a 2.36% payment gateway would have cost on this amount. */
  gatewayFeeAvoided: Paise;
}

/**
 * Above the UPI cap (default ₹1,00,000) NEFT/RTGS becomes the main method and the QR is hidden unless the
 * artist turns it on — proposal for OQ-10.
 */
export function planPaymentMethods(
  netReceivable: Paise,
  opts: { upiCap?: Paise; forceQr?: boolean; gatewayFeeBps?: number } = {},
): PaymentMethodPlan {
  const cap = opts.upiCap ?? rupees(1_00_000);
  const overCap = netReceivable > cap;
  return {
    primary: overCap ? 'NEFT_RTGS' : 'UPI',
    showQr: !overCap || !!opts.forceQr,
    gatewayFeeAvoided: applyBps(netReceivable, opts.gatewayFeeBps ?? 236),
  };
}
