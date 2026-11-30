import { formatDateIN } from './dates.js';
import { formatINR, type Paise } from './money.js';
import { MSME_MAX_CREDIT_DAYS, type InterestRest, type OverdueState } from './msme.js';

/**
 * MSME ODR filing pack (US-08.08). The app assembles the documents; the artist uploads them on the portal themselves —
 * it never files anything. The folder layout is a working mapping to the portal's document categories, to be re-checked
 * against the live portal before release and every quarter (AC-3).
 */
export interface OdrEligibilityInput {
  msmeEligible: boolean;
  /** Why the invoice is not eligible, when it is not. */
  msmeReason?: string;
  buyerCountry: string;
  state: OverdueState | null;
  daysSinceInvoice: number;
  outstanding: Paise;
  hasUdyamCertificate: boolean;
}

export type OdrEligibility = { ok: true } | { ok: false; reason: string };

export function odrEligibility(i: OdrEligibilityInput): OdrEligibility {
  if (!i.msmeEligible) return { ok: false, reason: i.msmeReason ?? 'This invoice is not covered by MSME payment protection' };
  if (i.buyerCountry !== 'IN') return { ok: false, reason: 'MSME protection applies only to buyers in India' };
  if (i.outstanding <= 0) return { ok: false, reason: 'Nothing is outstanding on this invoice' };
  if (i.state !== 'MSME_BREACH') {
    const left = Math.max(0, MSME_MAX_CREDIT_DAYS + 1 - i.daysSinceInvoice);
    return { ok: false, reason: `Payment is not yet past the ${MSME_MAX_CREDIT_DAYS}-day statutory limit${left ? ` — about ${left} more day${left === 1 ? '' : 's'}` : ''}` };
  }
  if (!i.hasUdyamCertificate) return { ok: false, reason: 'Upload your Udyam certificate first — the portal needs it' };
  return { ok: true };
}

export interface NoticeContext {
  supplierName: string;
  supplierAddress: string;
  udyamNumber: string;
  clientName: string;
  clientAddress: string | null;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  asOf: string;
  principal: Paise;
  interest: Paise;
  daysOverdue: number;
  annualRateBps: number;
}

export interface DemandNotice {
  to: string;
  subject: string;
  /** The paragraph the artist may edit before export. */
  cover: string;
  /** The fixed statutory statement and the figures; not editable. */
  details: string[];
}

export function demandNotice(c: NoticeContext, coverText?: string): DemandNotice {
  const total = c.principal + c.interest;
  const rate = `${(c.annualRateBps / 100).toFixed(2).replace(/\.00$/, '')}%`;
  const cover =
    coverText?.trim() ||
    `This is to bring to your notice that invoice ${c.invoiceNumber} dated ${formatDateIN(c.invoiceDate)} raised by ${c.supplierName} remains unpaid. We request payment of the amount below within 15 days of this notice.`;
  return {
    to: [c.clientName, c.clientAddress].filter(Boolean).join(', '),
    subject: `Notice for payment under sections 15 and 16 of the MSMED Act, 2006 — invoice ${c.invoiceNumber}`,
    cover,
    details: [
      `${c.supplierName} is registered under the Udyam scheme (${c.udyamNumber}) as a micro or small enterprise.`,
      `Invoice ${c.invoiceNumber} dated ${formatDateIN(c.invoiceDate)} was payable by ${formatDateIN(c.dueDate)}. As of ${formatDateIN(c.asOf)} it is ${c.daysOverdue} days overdue.`,
      `Principal outstanding: ${formatINR(c.principal)}.`,
      `Interest under section 16 (compound interest with monthly rests at three times the RBI Bank Rate, ${rate} a year), to ${formatDateIN(c.asOf)}: ${formatINR(c.interest)}.`,
      `Total claimable as of ${formatDateIN(c.asOf)}: ${formatINR(total)}. Interest continues to accrue until payment.`,
      'If the amount is not paid, the supplier may refer the dispute to the Micro and Small Enterprises Facilitation Council under section 18 of the Act. Delayed payment to a registered micro or small enterprise is also not allowed as a deduction to the buyer under section 43B(h) of the Income-tax Act, 1961.',
    ],
  };
}

const rs = (p: Paise) => (p / 100).toFixed(2);

function csv(headers: string[], rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

/** 04_Sec16_Interest_Calc.csv — one row per monthly rest, with a totals row (US-08.07 AC-4). */
export function interestCsv(schedule: readonly InterestRest[], principal: Paise): string {
  const rows = schedule.map((r) => [r.from, r.to, r.kind === 'MONTH' ? 'Monthly rest' : 'Part month (simple, pro rata)', rs(r.openingBalance), rs(r.interest), rs(r.closingBalance)]);
  const interest = schedule.reduce((a, r) => a + r.interest, 0);
  rows.push(['Total', '', '', rs(principal), rs(interest), rs(principal + interest)]);
  return csv(['From', 'To', 'Basis', 'Opening balance (INR)', 'Interest (INR)', 'Closing balance (INR)'], rows);
}

export interface LedgerRow {
  date: string;
  kind: 'INVOICE' | 'PAYMENT' | 'TDS_DEDUCTED' | 'CREDIT_NOTE';
  reference: string;
  amount: Paise;
}

/** 06_Ledger_Extract.csv — what was billed, credited and received against the invoice, with the running balance owed. */
export function ledgerCsv(rows: readonly LedgerRow[]): string {
  let balance = 0;
  const out = rows.map((r) => {
    const debit = r.kind === 'INVOICE' ? r.amount : 0;
    const credit = r.kind === 'INVOICE' ? 0 : r.amount;
    balance += debit - credit;
    return [r.date, r.kind === 'INVOICE' ? 'Invoice' : r.kind === 'PAYMENT' ? 'Payment received' : r.kind === 'TDS_DEDUCTED' ? 'TDS deducted by buyer' : 'Credit note', r.reference, rs(debit), rs(credit), rs(balance)];
  });
  return csv(['Date', 'Entry', 'Reference', 'Billed (INR)', 'Received or credited (INR)', 'Balance owed (INR)'], out);
}

export interface ProofRow {
  at: string;
  channel: string;
  what: string;
}

/** 03_Delivery_Proof.csv — the dated record of the invoice and reminders having been sent to the buyer. */
export function proofCsv(rows: readonly ProofRow[]): string {
  return csv(['Date and time (IST)', 'Channel', 'What was sent'], rows.map((r) => [r.at, r.channel, r.what]));
}

export function odrFiles(invoiceNumber: string): { path: string; what: string }[] {
  const n = invoiceNumber.replace(/[^A-Za-z0-9._-]/g, '_');
  return [
    { path: '00_README.txt', what: 'What each file is, and how to upload the pack' },
    { path: '01_Udyam_Certificate.pdf', what: 'Your Udyam registration certificate' },
    { path: `02_Tax_Invoice_${n}.pdf`, what: 'The invoice, exactly as issued' },
    { path: '03_Delivery_Proof.csv', what: 'When the invoice and payment reminders were sent to the buyer' },
    { path: '04_Sec16_Interest_Calc.csv', what: 'Interest worked out month by month' },
    { path: '05_Legal_Demand_Notice.pdf', what: 'The payment notice under sections 15 and 16' },
    { path: '06_Ledger_Extract.csv', what: 'Billed, received and still owed' },
    { path: 'MANIFEST_SHA256.txt', what: 'A fingerprint of every file, to show nothing was changed' },
  ];
}

export function odrReadme(invoiceNumber: string, asOf: string): string {
  return [
    `MSME ODR filing pack for invoice ${invoiceNumber}`,
    `Prepared on ${formatDateIN(asOf)} by StageLedger.`,
    '',
    'StageLedger does not file anything for you. Upload these files yourself on the MSME Online Dispute Resolution portal',
    '(odr.msme.gov.in) or the Samadhaan portal, under the matching document headings:',
    '',
    ...odrFiles(invoiceNumber).filter((f) => f.path !== '00_README.txt').map((f) => `  ${f.path} — ${f.what}`),
    '',
    'Please read the notice and the figures before you file. Interest rules (when interest starts, and how a part month is',
    'counted) are being confirmed with a chartered accountant, so treat the interest figure as a careful estimate.',
    'Ask a lawyer or your CA if you are unsure.',
    '',
  ].join('\n');
}
