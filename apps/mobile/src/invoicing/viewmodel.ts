import { formatDateIN, formatINR, stateName } from '@stageledger/domain';
import type { Invoice, InvoicePreview, OdrPreview, PaymentResult, ReminderState, TaxStatus } from './api';

export interface OdrView {
  blocked: { reason: string; needsCertificate: boolean } | null;
  figures: { label: string; value: string; strong?: boolean }[];
  noticeTitle: string | null;
  noticeCover: string;
  noticeDetails: string[];
  files: string[];
  lastExport: string | null;
  disclaimer: string;
}

/** MSME recovery screen wording (US-08.08). */
export function odrView(p: OdrPreview): OdrView {
  const f = p.figures;
  const last = p.exports[0];
  return {
    blocked: p.eligibility.ok ? null : { reason: p.eligibility.reason, needsCertificate: /Udyam certificate/.test(p.eligibility.reason) },
    figures: f
      ? [
          { label: 'Principal outstanding', value: formatINR(f.principalPaise) },
          { label: `Interest to ${formatDateIN(f.asOf)} (${f.daysOverdue} days overdue)`, value: formatINR(f.interestPaise) },
          { label: 'Total claimable', value: formatINR(f.totalPaise), strong: true },
        ]
      : [],
    noticeTitle: p.notice?.subject ?? null,
    noticeCover: p.notice?.cover ?? '',
    noticeDetails: p.notice?.details ?? [],
    files: p.files.map((x) => `${x.path} — ${x.what}`),
    lastExport: last ? `Last exported on ${formatDateIN(last.asOf)} · fingerprint ${last.sha256.slice(0, 12)}…` : null,
    disclaimer: 'StageLedger prepares these files but does not file anything. You upload them yourself on the MSME ODR portal. The interest figure is a careful estimate until your CA confirms the rules.',
  };
}

/** Plain-language wording for the invoice builder, an issued invoice and the register. */

export interface PreviewView {
  headline: string;
  rows: { label: string; value: string; strong?: boolean; note?: string }[];
  /** Expenses the app could not bill as a pure agent, with the reason — shown before issuing (Rule 33 wizard). */
  expenseNotes: { id: string; text: string; needsAuthorization: boolean }[];
  tdsLine: string | null;
  dueLine: string;
  payLine: string;
  warnings: string[];
}

export function previewView(p: InvoicePreview): PreviewView {
  const i = p.invoice;
  const rows: PreviewView['rows'] = [{ label: 'Fee', value: formatINR(i.taxableValue - taxableExpenses(p)) }];
  const taxed = taxableExpenses(p);
  if (taxed > 0) rows.push({ label: 'Expenses billed with GST', value: formatINR(taxed) });
  if (i.igst > 0) rows.push({ label: 'IGST 18%', value: formatINR(i.igst) });
  if (i.cgst > 0) rows.push({ label: 'CGST 9%', value: formatINR(i.cgst) });
  if (i.sgst > 0) rows.push({ label: 'SGST 9%', value: formatINR(i.sgst) });
  if (i.pureAgentTotal > 0) rows.push({ label: 'Expenses at cost (no GST)', value: formatINR(i.pureAgentTotal), note: 'Rule 33 pure agent' });
  rows.push({ label: 'Invoice total', value: formatINR(i.grossTotal), strong: true });
  const tdsLine = i.tds.applies ? `Client should deduct about ${formatINR(i.tds.amount)} TDS — you will receive ${formatINR(i.netReceivable)}.` : null;
  return {
    headline: `${i.documentTitle === 'TAX_INVOICE' ? 'Tax invoice' : 'Invoice'} to ${p.client.name} — place of supply ${stateName(i.placeOfSupply.stateCode)}`,
    rows,
    expenseNotes: p.expenses
      .filter((e) => e.claimed !== e.treatment)
      .map((e) => ({ id: e.id, text: `${e.description}: billed with GST — ${e.problems.join('; ') || 'pure-agent conditions are not met'}.`, needsAuthorization: e.problems.some((x) => /authoris/i.test(x)) })),
    tdsLine,
    dueLine: `Payment due ${formatDateIN(i.dueDate)}${i.msme.eligible ? ' (MSME 45-day rule applies)' : ''}`,
    payLine: i.payment.showQr ? 'Customers can pay by UPI QR on the invoice.' : 'Large invoice — payment details for bank transfer (NEFT/RTGS) are shown on the invoice.',
    warnings: p.warnings,
  };
}

/** The taxable expenses are the part of the taxable value above the fee; the server returns the total, so derive it from the lines claimed as taxable. */
function taxableExpenses(p: InvoicePreview): number {
  return p.expenses.filter((e) => e.treatment === 'INCIDENTAL_TAXABLE').reduce((a, e) => a + e.amountPaise, 0);
}

export const STATUS_WORDS: Record<string, string> = { ISSUED: 'Unpaid', PARTIALLY_PAID: 'Part paid', PAID: 'Paid', CANCELLED: 'Cancelled', DRAFT: 'Draft' };

export interface InvoiceView {
  title: string;
  status: string;
  tone: 'ok' | 'warn' | 'danger' | 'info';
  rows: { label: string; value: string; strong?: boolean }[];
  overdueLine: string | null;
  canRecordPayment: boolean;
  canCredit: boolean;
}

export function invoiceView(inv: Invoice): InvoiceView {
  const isCn = inv.kind === 'CREDIT_NOTE';
  const rows: InvoiceView['rows'] = [{ label: 'Taxable value', value: formatINR(inv.taxablePaise) }];
  if (inv.igstPaise) rows.push({ label: 'IGST', value: formatINR(inv.igstPaise) });
  if (inv.cgstPaise) rows.push({ label: 'CGST', value: formatINR(inv.cgstPaise) });
  if (inv.sgstPaise) rows.push({ label: 'SGST', value: formatINR(inv.sgstPaise) });
  if (inv.pureAgentPaise) rows.push({ label: 'Expenses at cost', value: formatINR(inv.pureAgentPaise) });
  rows.push({ label: isCn ? 'Credit total' : 'Total', value: formatINR(inv.grossPaise), strong: true });
  if (!isCn) {
    if (inv.expectedTdsPaise) rows.push({ label: 'Expected TDS', value: `− ${formatINR(inv.expectedTdsPaise)}` });
    if (inv.settledPaise) rows.push({ label: 'Received (incl. TDS)', value: formatINR(inv.settledPaise) });
    rows.push({ label: 'Still to receive', value: formatINR(inv.outstandingPaise), strong: true });
  }
  const o = inv.overdue;
  const overdueLine =
    !o || o.state === 'NOT_DUE'
      ? null
      : o.state === 'MSME_BREACH'
        ? `${o.daysOverdue} days overdue — past the MSME limit. Interest owed to you so far: ${formatINR(o.interestPaise)}.`
        : `${o.daysOverdue} days overdue.`;
  const live = !isCn && inv.status !== 'CANCELLED';
  return {
    title: `${isCn ? 'Credit note' : inv.title === 'TAX_INVOICE' ? 'Tax invoice' : 'Invoice'} ${inv.number}`,
    status: STATUS_WORDS[inv.status] ?? inv.status,
    tone: inv.status === 'PAID' ? 'ok' : o?.state === 'MSME_BREACH' ? 'danger' : o?.state === 'OVERDUE' ? 'warn' : 'info',
    rows,
    overdueLine,
    canRecordPayment: live && inv.status !== 'PAID',
    canCredit: live,
  };
}

export function paymentOutcome(r: PaymentResult): { text: string; tone: 'ok' | 'warn' } {
  const base = r.status === 'PAID' ? 'Invoice paid in full.' : `Payment recorded. ${formatINR(r.outstandingPaise)} still to receive.`;
  if (r.tdsPaise > 0 && !r.tdsCheck) return { text: `${base} TDS recorded: ${formatINR(r.tdsPaise)}.`, tone: 'ok' };
  if (r.tdsCheck && r.tdsCheck.status !== 'MATCH') return { text: `${base} ${r.tdsCheck.message}.`, tone: 'warn' };
  return { text: `${base}${r.tdsPaise > 0 ? ` TDS ${formatINR(r.tdsPaise)} matches what was expected.` : ''}`, tone: 'ok' };
}

export function registerLine(inv: Invoice): string {
  return `${inv.number} · ${inv.client.name} · ${formatDateIN(inv.date)}`;
}

export function thresholdBanner(t: TaxStatus): { text: string; tone: 'warn' | 'danger' } | null {
  if (t.gstStatus !== 'UNREGISTERED' || t.level === 'OK' || t.level === 'NONE') return null;
  const text = t.percent >= 100 ? `Your billing this year is ${formatINR(t.turnoverPaise)} — past ₹20 lakh. You must register for GST.` : `You have billed ${t.percent}% of the ₹20 lakh limit this year. Plan your GST registration.`;
  return { text, tone: t.percent >= 100 ? 'danger' : 'warn' };
}

export interface ReminderView {
  /** Why reminders are not going out right now, if so; null when all is well. */
  banner: { text: string; tone: 'warn' | 'info'; action?: 'ALLOW_MESSAGES' | 'ADD_CONTACT' } | null;
  rows: { label: string; when: string; status: string; tone: 'ok' | 'warn' | 'danger' | 'muted'; note: string | null }[];
  invoiceSwitch: string;
}

const CHANNEL_WORDS = { WHATSAPP: 'WhatsApp', EMAIL: 'email' } as const;

export function reminderView(r: ReminderState, invoiceLive: boolean): ReminderView {
  let banner: ReminderView['banner'] = null;
  if (!invoiceLive) banner = null;
  else if (!r.consented) banner = { text: 'Reminders are off because you have not allowed messages to your clients.', tone: 'warn', action: 'ALLOW_MESSAGES' };
  else if (!r.reachable) banner = { text: 'This client has no mobile number or email, so nothing can be sent.', tone: 'warn', action: 'ADD_CONTACT' };
  else if (r.clientPaused) banner = { text: 'Reminders are paused for this client.', tone: 'info' };
  else if (!r.enabled) banner = { text: 'Reminders are paused for this invoice.', tone: 'info' };
  return {
    banner,
    rows: r.timeline.map((t) => {
      const sent = t.status === 'SENT';
      return {
        label: t.label,
        when: formatDateIN(t.scheduledFor),
        status: sent ? `Sent by ${t.channel ? CHANNEL_WORDS[t.channel] : 'message'}` : t.status === 'PENDING' ? 'Scheduled' : t.status === 'FAILED' ? 'Not delivered' : t.status === 'CANCELLED' ? 'Cancelled' : 'Skipped',
        tone: sent ? 'ok' : t.status === 'FAILED' ? 'danger' : t.status === 'PENDING' ? 'muted' : 'warn',
        note: t.note,
      };
    }),
    invoiceSwitch: r.enabled ? 'Pause reminders for this invoice' : 'Resume reminders for this invoice',
  };
}
