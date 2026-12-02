import { formatDateIN, formatINR, stateName } from '@stageledger/domain';
import type { Invoice, InvoicePreview, OdrPreview, PaymentResult, ReconStatus, ReminderState, TaxStatus, TdsImportResult, TdsLedger, TdsReconItem, NoticeState, EvidenceItem, SendNowState, PaymentLinkState, Gstr1Summary, GatewayEvent, PrivacyState, CreditSheet, DiscographyItem, Contract, Snapshot, Cashflow, ClientSpeed, LoadSpan, CommissionRule, GigCommission, GigPayouts, MyPayout, PayoutLine, SplitMode } from './api';
import type { Delivery } from './notice-types';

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
  rows: { label: string; when: string; status: string; tone: 'ok' | 'warn' | 'danger' | 'muted'; note: string | null; delivery: string | null }[];
  invoiceSwitch: string;
}

const CHANNEL_WORDS = { WHATSAPP: 'WhatsApp', EMAIL: 'email' } as const;

/** What the phone company told us, in plain words; null when there is nothing to add. */
export function deliveryWords(d: Delivery | null): string | null {
  if (!d) return null;
  if (d.status === 'READ') return 'Read';
  if (d.status === 'DELIVERED') return 'Delivered';
  if (d.status === 'FAILED') return d.fallback === 'SENT' ? 'Not delivered on WhatsApp, so sent by email instead' : 'Not delivered to their phone';
  return 'Waiting for delivery';
}

export interface PaymentLinkView {
  /** What the primary button does, or null when no button should show. */
  action: { kind: 'CREATE' | 'SHARE'; title: string } | null;
  /** A line under the button: what the link is, or why there is none. */
  line: string | null;
  /** True when a live link can be closed. */
  canCancel: boolean;
  /** What the gateway would take, and the free alternative. */
  feeLine: string | null;
}

export function paymentLinkView(s: PaymentLinkState): PaymentLinkView {
  const l = s.link;
  const feeLine = s.fee ? `The gateway takes about ${formatINR(s.fee.feePaise)} (${s.fee.percent}%), so you receive ${formatINR(s.fee.youReceivePaise)}. ${s.fee.note}` : null;
  if (!s.available) return { action: null, line: l?.status === 'PAID' ? 'Paid online.' : null, canCancel: false, feeLine: null };
  if (l && l.status === 'ACTIVE' && !l.stale && s.shareText) return { action: { kind: 'SHARE', title: 'Share payment link' }, line: `Pay-online link for ${formatINR(l.amountPaise)}, works until ${formatDateIN(l.expiresAt.slice(0, 10))}.`, canCancel: true, feeLine };
  const line = !l ? null : l.status === 'EXPIRED' ? 'The old payment link has expired.' : l.stale ? 'The amount owed has changed since the last link, so a new one is needed.' : l.status === 'CANCELLED' ? 'The last payment link was cancelled.' : null;
  return { action: { kind: 'CREATE', title: 'Get payment link' }, line, canCancel: !!l && l.status === 'ACTIVE', feeLine };
}

export interface SendNowView {
  canSend: boolean;
  /** Why not, or null. */
  reason: string | null;
  title: string;
  /** The confirmation shown before anything goes out. */
  confirm: { heading: string; text: string; button: string } | null;
}

export function sendNowView(s: SendNowState): SendNowView {
  const p = s.preview;
  return {
    canSend: s.available && !!p,
    reason: s.available ? null : s.reason,
    title: 'Send reminder now',
    confirm: s.available && p ? { heading: `This goes to ${p.to} by ${CHANNEL_WORDS[p.channel]}`, text: p.text, button: 'Send now' } : null,
  };
}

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
        when: formatDateIN(t.step === 'MANUAL' && t.sentAt ? t.sentAt.slice(0, 10) : t.scheduledFor),
        status: sent ? `Sent by ${t.channel ? CHANNEL_WORDS[t.channel] : 'message'}` : t.status === 'PENDING' ? 'Scheduled' : t.status === 'FAILED' ? 'Not delivered' : t.status === 'CANCELLED' ? 'Cancelled' : 'Skipped',
        tone: sent ? 'ok' : t.status === 'FAILED' ? 'danger' : t.status === 'PENDING' ? 'muted' : 'warn',
        note: t.note,
        delivery: deliveryWords(t.delivery),
      };
    }),
    invoiceSwitch: r.enabled ? 'Pause reminders for this invoice' : 'Resume reminders for this invoice',
  };
}

// ---------------------------------------------------------------------------------------------------------
// TDS ledger and 26AS import (US-08.03, US-08.04)
// ---------------------------------------------------------------------------------------------------------

const RECON_WORDS: Record<ReconStatus, string> = {
  PENDING: 'Not yet checked',
  MATCHED: 'Matches 26AS',
  MISSING_IN_26AS: 'Missing in 26AS',
  MISMATCH: 'Differs from 26AS',
  TIMING_LAG: 'In a different year',
};
const RECON_TONE: Record<ReconStatus, 'ok' | 'warn' | 'danger' | 'muted'> = { PENDING: 'muted', MATCHED: 'ok', MISSING_IN_26AS: 'danger', MISMATCH: 'warn', TIMING_LAG: 'warn' };

export interface TdsLedgerView {
  empty: boolean;
  summary: string;
  lastImport: string | null;
  years: {
    fy: string;
    title: string;
    quarters: { title: string; deductors: { title: string; sub: string; lines: { id: string; invoiceId: string; label: string; amounts: string; status: string; tone: 'ok' | 'warn' | 'danger' | 'muted'; note: string | null }[] }[] }[];
  }[];
}

export function tdsLedgerView(l: TdsLedger): TdsLedgerView {
  const t = (x: { expectedPaise: number; deductedPaise: number; in26asPaise: number }) =>
    `Expected ${formatINR(x.expectedPaise)} · Deducted ${formatINR(x.deductedPaise)} · In 26AS ${formatINR(x.in26asPaise)}`;
  return {
    empty: l.fys.length === 0,
    summary: t(l.totals),
    lastImport: l.lastImport ? `Last 26AS check: FY ${l.lastImport.fy}, ${l.lastImport.entries} entries, ${formatDateIN(l.lastImport.at.slice(0, 10))}` : null,
    years: l.fys.map((f) => ({
      fy: f.fy,
      title: `FY ${f.fy}`,
      quarters: f.quarters.map((q) => ({
        title: `${q.quarter} · ${t(q.totals)}`,
        deductors: q.deductors.map((d) => ({
          title: `${d.name} · TAN ${d.tan}`,
          sub: t(d.totals),
          lines: d.lines.map((x) => ({
            id: x.id,
            invoiceId: x.invoiceId,
            label: `${x.invoiceNumber} · ${formatDateIN(x.invoiceDate)}`,
            amounts: `${formatINR(x.deductedPaise || x.expectedPaise)}${x.deductedPaise ? ' deducted' : ' expected'}${x.in26asPaise === null ? '' : ` · ${formatINR(x.in26asPaise)} in 26AS`}`,
            status: RECON_WORDS[x.status],
            tone: RECON_TONE[x.status],
            note: x.note,
          })),
        })),
      })),
    })),
  };
}

export interface ImportView {
  headline: string;
  tone: 'ok' | 'warn';
  buckets: { key: 'missing' | 'mismatch' | 'lag'; title: string; help: string; items: { id: string; text: string; note: string | null; draft: TdsReconItem['draft'] | null }[] }[];
  unclaimed: string[];
  skipped: string | null;
}

export function importView(r: TdsImportResult): ImportView {
  const item = (i: TdsReconItem) => ({
    id: i.ledgerId,
    text: `${i.client} · ${i.invoiceNumber} · ${i.quarter} · ${i.in26asPaise === null ? `${formatINR(i.deductedPaise)} deducted` : `${formatINR(i.deductedPaise || i.expectedPaise)} in your ledger, ${formatINR(i.in26asPaise)} in 26AS`}`,
    note: i.note,
    draft: i.draft ?? null,
  });
  const buckets: ImportView['buckets'] = [
    { key: 'missing' as const, title: 'Deducted but missing in 26AS', help: 'The client took this TDS from you, but it is not in your 26AS. Ask them to file or correct their TDS return and send Form 16A.', items: r.missingIn26as.map(item) },
    { key: 'mismatch' as const, title: 'Amount or section differs', help: 'Both sides have an entry, but the figures do not agree. Check the invoice and ask the client to correct the return.', items: r.mismatched.map(item) },
    { key: 'lag' as const, title: 'Deducted in another year', help: 'Invoiced in one financial year and deducted in the next. Nothing is wrong; it will show in the later year.', items: r.timingLag.map(item) },
  ].filter((b) => b.items.length > 0);
  const open = r.missingIn26as.length + r.mismatched.length;
  const skippedBits = r.skipped.length;
  return {
    headline: `FY ${r.fy}: ${r.matched} matched${open ? `, ${open} to follow up` : ''}${r.timingLag.length ? `, ${r.timingLag.length} in another year` : ''}. ${r.entriesRead} entries read from the file.`,
    tone: open ? 'warn' : 'ok',
    buckets,
    unclaimed: r.unclaimed.map((e) => `${e.deductorName || e.deductorTan} (${e.deductorTan}) · ${formatDateIN(e.date)} · ${formatINR(e.depositedPaise)} deposited — no invoice of yours matches this`),
    skipped: skippedBits ? (skippedBits === 1 ? '1 row in the file could not be read and was left out.' : `${skippedBits} rows in the file could not be read and were left out.`) : null,
  };
}

/** A mailto link that opens the person's own mail app with the draft in it; nothing is sent until they press send. */
export function mailtoLink(d: { to: string | null; subject: string; body: string }): string {
  return `mailto:${d.to ?? ''}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`;
}

// ---------------------------------------------------------------------------------------------------------
// Gentle s.43B(h) notice (US-08.09) and the court bundle (US-09.04)
// ---------------------------------------------------------------------------------------------------------

export interface NoticeView {
  blocked: string | null;
  channels: { key: 'EMAIL' | 'WHATSAPP'; label: string; to: string; editable: boolean }[];
  needsConsent: boolean;
  wait: string | null;
  history: { id: string; line: string; tone: 'ok' | 'danger' }[];
}

export function noticeView(n: NoticeState): NoticeView {
  const channels: NoticeView['channels'] = [];
  if (n.channels.email) channels.push({ key: 'EMAIL', label: 'Email', to: n.channels.email, editable: true });
  if (n.channels.whatsapp) channels.push({ key: 'WHATSAPP', label: 'WhatsApp', to: n.channels.whatsapp, editable: false });
  return {
    blocked: n.eligible.ok ? (channels.length ? null : 'This client has no email address or WhatsApp number. Add one under Clients.') : n.eligible.reason,
    channels,
    needsConsent: n.eligible.ok && !n.consented,
    wait: n.nextAllowedOn ? `You sent one recently. The next can go on ${formatDateIN(n.nextAllowedOn)}.` : null,
    history: n.history.map((h) => ({
      id: h.id,
      line: `${formatDateIN(h.at.slice(0, 10))} · ${h.channel === 'EMAIL' ? 'Email' : 'WhatsApp'} to ${h.recipient} · ${h.status === 'SENT' ? deliveryWords(h.delivery) ?? 'Sent' : 'Not delivered'} · fingerprint ${h.sha256.slice(0, 8)}…`,
      tone: h.status === 'SENT' ? 'ok' : 'danger',
    })),
  };
}

const KIND_WORDS: Record<string, string> = {
  INVOICE_PDF: 'Invoice', UDYAM_CERTIFICATE: 'Udyam certificate', ODR_PACK: 'MSME recovery pack', NOTICE_43BH: 'Payment notice', BSA_BUNDLE: 'Court bundle', RECEIPT: 'Receipt', AUTHORIZATION: 'Client approval',
  WHATSAPP: 'WhatsApp message', EMAIL: 'Email', PICKER: 'Uploaded file', APP: 'App record', MAGIC_LINK: 'Client link',
};

export function evidenceView(items: EvidenceItem[], picked: ReadonlySet<string>): { title: string; sub: string; id: string; on: boolean }[] {
  return items.map((i) => ({
    id: i.id,
    title: `${KIND_WORDS[i.kind] ?? i.kind}${i.gigTitle ? ` · ${i.gigTitle}` : ''}`,
    sub: `${i.receivedAtIst ?? formatDateIN(i.receivedAt.slice(0, 10))} · ${Math.max(1, Math.round(i.sizeBytes / 1024))} KB · fingerprint ${i.sha256.slice(0, 8)}…${i.worm ? ' · locked' : ''}${i.lastCheck ? ` · ${CHECK_WORDS[i.lastCheck]}` : ''}`,
    on: picked.has(i.id),
  }));
}

const CHECK_WORDS = { MATCH: 'checked, matches', MISMATCH: 'CHECK FAILED', UNREADABLE: 'file could not be read' } as const;

/** What to tell the person after they tap Verify (US-09.03). */
export function verifyMessage(r: { result: keyof typeof CHECK_WORDS; incident: boolean }): { text: string; ok: boolean } {
  if (r.result === 'MATCH') return { text: 'Verified: the stored file is exactly what was received.', ok: true };
  return {
    text: r.result === 'MISMATCH'
      ? 'The stored file does NOT match its fingerprint. We have logged this as a serious incident. Do not rely on this record and contact support.'
      : 'The stored file could not be read. We have logged this as a serious incident. Contact support.',
    ok: false,
  };
}

export const EVIDENCE_CHANNELS = [['', 'All'], ['WHATSAPP', 'WhatsApp'], ['EMAIL', 'Email'], ['APP', 'App'], ['PICKER', 'Upload'], ['MAGIC_LINK', 'Link']] as const;

export const BSA_DISCLAIMER = 'Part B of the certificate is left blank. It must be reviewed and signed by a practising advocate or a qualified expert before it goes to any court. StageLedger does not give legal advice.';

// ---------------------------------------------------------------------------------------------------------
// GSTR-1 export for the CA
// ---------------------------------------------------------------------------------------------------------

export type Gstr1Range = { kind: 'MONTH' | 'QUARTER'; from: string; to: string };

const pad = (n: number) => String(n).padStart(2, '0');
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function monthRange(y: number, m: number): Gstr1Range {
  return { kind: 'MONTH', from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(monthEnd(y, m))}` };
}
function quarterRange(y: number, m: number): Gstr1Range {
  const first = Math.floor((m - 1) / 3) * 3 + 1;
  return { kind: 'QUARTER', from: `${y}-${pad(first)}-01`, to: `${y}-${pad(first + 2)}-${pad(monthEnd(y, first + 2))}` };
}

/** The month that has just finished: the one a return is normally being prepared for. */
export function defaultGstr1Range(today: string): Gstr1Range {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  return m === 1 ? monthRange(y - 1, 12) : monthRange(y, m - 1);
}

export function shiftGstr1Range(r: Gstr1Range, dir: -1 | 1): Gstr1Range {
  const y = Number(r.from.slice(0, 4));
  const m = Number(r.from.slice(5, 7));
  const step = r.kind === 'MONTH' ? 1 : 3;
  const idx = y * 12 + (m - 1) + dir * step;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return r.kind === 'MONTH' ? monthRange(ny, nm) : quarterRange(ny, nm);
}

/** Month to the quarter that holds it, and a quarter to its last month. */
export function toggleGstr1Kind(r: Gstr1Range): Gstr1Range {
  return r.kind === 'MONTH' ? quarterRange(Number(r.from.slice(0, 4)), Number(r.from.slice(5, 7))) : monthRange(Number(r.to.slice(0, 4)), Number(r.to.slice(5, 7)));
}

export function gstr1RangeLabel(r: Gstr1Range): string {
  const y = r.to.slice(0, 4);
  return r.kind === 'MONTH' ? `${MONTHS[Number(r.from.slice(5, 7)) - 1]} ${y}` : `${MONTHS[Number(r.from.slice(5, 7)) - 1]!.slice(0, 3)}–${MONTHS[Number(r.to.slice(5, 7)) - 1]!.slice(0, 3)} ${y}`;
}

export interface Gstr1View {
  canExport: boolean;
  /** Why not, in words. */
  reason: string | null;
  headline: string;
  rows: { label: string; value: string }[];
  /** What the artist should know before handing it over. */
  note: string;
}

export function gstr1View(s: Gstr1Summary): Gstr1View {
  const c = s.counts;
  const total = c.invoices + c.creditNotes + c.debitNotes;
  const rows: Gstr1View['rows'] = [
    { label: 'Invoices', value: String(c.invoices) },
    ...(c.creditNotes + c.debitNotes ? [{ label: 'Credit and debit notes', value: String(c.creditNotes + c.debitNotes) }] : []),
    ...(c.cancelled ? [{ label: 'Cancelled (counted, not taxed)', value: String(c.cancelled) }] : []),
    { label: 'Taxable value', value: formatINR(s.totals.taxable) },
    ...(s.totals.igst ? [{ label: 'IGST', value: formatINR(s.totals.igst) }] : []),
    ...(s.totals.cgst ? [{ label: 'CGST', value: formatINR(s.totals.cgst) }] : []),
    ...(s.totals.sgst ? [{ label: 'SGST', value: formatINR(s.totals.sgst) }] : []),
  ];
  return {
    canExport: s.ready,
    reason: s.ready ? null : s.reason,
    headline: !s.ready ? 'Not ready' : total === 0 ? 'No invoices in this period' : `${total} document${total === 1 ? '' : 's'} for ${s.supplier?.gstin ?? 'your GSTIN'}`,
    rows,
    note: 'StageLedger does not file the return. Give these papers to your CA, who checks them and files on the GST portal.',
  };
}

export function gatewayEventsView(events: GatewayEvent[]): { empty: string | null; rows: { id: string; line: string; why: string; tone: 'warn' | 'muted' }[] } {
  const WHY: Record<string, string> = {
    MORE_THAN_OUTSTANDING: 'The client paid more than was owed. Refund the extra in Razorpay.',
    ALREADY_PAID: 'The invoice was already paid. Check for a double payment and refund if needed.',
    CANCELLED: 'The invoice had been cancelled.',
    CREDIT_NOTE: 'A credit note covers this invoice.',
    NO_INVOICE_IN_NOTES: 'The payment did not say which invoice it was for. Match it by hand.',
    UNKNOWN_INVOICE: 'The invoice named on the payment is not in your books.',
    NOT_INR: 'The payment was not in rupees.',
    BAD_AMOUNT: 'The amount was not valid.',
  };
  return {
    empty: events.length ? null : 'Every online payment has been matched to an invoice.',
    rows: events.map((e) => ({
      id: e.id,
      line: `${formatDateIN(e.at.slice(0, 10))} · ${formatINR(e.amountPaise)} · ${e.paymentId}`,
      why: (e.reason && WHY[e.reason]) || (e.reason?.startsWith('STATUS_') ? 'The payment had not been captured yet.' : 'Needs a look.'),
      tone: e.status === 'REJECTED' ? 'warn' : 'muted',
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Privacy Centre (DPDP rights)
// ---------------------------------------------------------------------------------------------------------

const RIGHTS_WORDS: Record<string, string> = {
  EXPORT: 'You downloaded your data',
  ERASURE: 'You asked for your account to be deleted',
  CORRECTION: 'You corrected your legal details',
  WITHDRAWAL: 'You withdrew a permission',
  NOMINATION: 'You changed your nominee',
  NOMINEE_CLAIM: 'Your nominee asked to act for you',
  BREACH_NOTICE: 'We told you about a security incident',
};
const RIGHTS_STATUS_WORDS: Record<string, string> = { PENDING: 'waiting', DONE: 'done', CANCELLED: 'cancelled', REFUSED: 'could not be done' };

export interface PrivacyView {
  erasure: { scheduled: boolean; text: string | null; keep: string[] };
  nominee: string | null;
  history: { id: string; line: string }[];
}

export function privacyView(p: PrivacyState): PrivacyView {
  const pending = p.requests.find((r) => r.kind === 'ERASURE' && r.status === 'PENDING');
  return {
    erasure: {
      scheduled: !!pending,
      text: pending?.dueAt ? `Your account will be deleted on ${formatDateIN(pending.dueAt.slice(0, 10))}. You can cancel until then.` : null,
      keep: p.keptOnErasure.map((k) => `${k.category}: ${k.why}`),
    },
    nominee: p.nominee ? `${p.nominee.name} (${p.nominee.relationship}), ${p.nominee.phone}` : null,
    history: p.requests.map((r) => ({ id: r.id, line: `${formatDateIN(r.at.slice(0, 10))} · ${RIGHTS_WORDS[r.kind] ?? r.kind} · ${RIGHTS_STATUS_WORDS[r.status] ?? r.status}` })),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Studio session credits and the discography
// ---------------------------------------------------------------------------------------------------------

const SHEET_STATUS: Record<CreditSheet['status'], string> = {
  DRAFT: 'Draft',
  AWAITING_PRODUCER: 'Waiting for the producer to co-sign',
  CO_SIGNED: 'Co-signed',
  DISPUTED: 'The producer asked for changes',
  SUPERSEDED: 'Replaced by a newer version',
};
export const RIGHTS_LABEL = { WORK_FOR_HIRE: 'Work for hire (credit required)', PERFORMER_ROYALTY_RETAINED: 'Performer royalty retained' } as const;

export interface CreditSheetView {
  title: string;
  status: string;
  tone: 'ok' | 'warn' | 'plain';
  canEdit: boolean;
  canAsk: boolean;
  canRevise: boolean;
  note: string | null;
  people: string[];
  missing: string[];
}

/** What the artist sees and can do with one credit sheet (US-10.01, 10.02). */
export function creditSheetView(s: CreditSheet): CreditSheetView {
  const missing: string[] = [];
  if (!s.producerName) missing.push('the producer’s name');
  if (!s.producerPhone) missing.push('the producer’s mobile number');
  if (!s.lines.length) missing.push('at least one musician');
  const open = s.status === 'DRAFT' || s.status === 'DISPUTED';
  return {
    title: `${s.trackTitle}${s.version > 1 ? ` (version ${s.version})` : ''}`,
    status: SHEET_STATUS[s.status],
    tone: s.status === 'CO_SIGNED' ? 'ok' : s.status === 'DISPUTED' ? 'warn' : 'plain',
    canEdit: open,
    canAsk: open && missing.length === 0,
    canRevise: s.status === 'CO_SIGNED',
    note: s.status === 'DISPUTED' && s.disputeComment ? `${s.producerName ?? 'The producer'} says: ${s.disputeComment}` : s.status === 'CO_SIGNED' && s.cosignedAt ? `Co-signed by ${s.signerName ?? 'the producer'} on ${formatDateIN(s.cosignedAt)}` : null,
    people: s.lines.map((l) => `${l.legalName}: ${l.role}, ${RIGHTS_LABEL[l.rightsType]}${l.publishingPct ? `, ${l.publishingPct}% publishing` : ''}`),
    missing,
  };
}

/** One line per credit, newest session first. */
export function discographyView(items: DiscographyItem[]): { id: string; title: string; sub: string }[] {
  return items.map((i) => ({
    id: `${i.sheetId}:${i.role}`,
    title: `${i.trackTitle}: ${i.role}`,
    sub: [formatDateIN(i.sessionDate), i.producerName && `Producer ${i.producerName}`, i.label, RIGHTS_LABEL[i.rightsType] + (i.publishingPct ? ` (${i.publishingPct}%)` : '')].filter(Boolean).join(' · '),
  }));
}

// ---------------------------------------------------------------------------------------------------------
// Contracts and e-sign
// ---------------------------------------------------------------------------------------------------------

const CONTRACT_STATUS: Record<Contract['status'], string> = {
  DRAFT: 'Draft',
  SENT: 'Waiting for the client to sign',
  SIGNED: 'Signed',
  DECLINED: 'The client asked for changes',
  CANCELLED: 'Cancelled',
};

export interface ContractView {
  title: string;
  status: string;
  tone: 'ok' | 'warn' | 'plain';
  canEdit: boolean;
  canSend: boolean;
  canCancel: boolean;
  canStartAgain: boolean;
  schedule: string[];
  money: string;
  notes: string[];
  advance: string | null;
}

/** What the artist sees and can do with a contract (US-09.05). */
export function contractView(c: Contract): ContractView {
  const open = c.status === 'DRAFT';
  const tiers = c.clauses.cancellation;
  const schedule = tiers.map((t, i) => {
    const prev = tiers[i - 1];
    const when = i === 0 ? `${t.minDaysBefore} or more days before` : t.minDaysBefore === 0 ? `Fewer than ${prev!.minDaysBefore} days before` : `${t.minDaysBefore} to ${prev!.minDaysBefore - 1} days before`;
    return `${when}: ${t.feePercent}%`;
  });
  const adv = Math.round((c.feePaise * c.clauses.advancePercent) / 100);
  const notes: string[] = [];
  if (c.status === 'DECLINED' && c.declineComment) notes.push(`${c.clientName ?? 'The client'} says: ${c.declineComment}`);
  if (c.status === 'SIGNED') notes.push(`Signed by ${c.signerName ?? 'the client'} on ${formatDateIN((c.signedAt ?? '').slice(0, 10))}. The gig is confirmed.`);
  if (c.gigNote) notes.push(c.gigNote);
  if (c.status === 'SENT') notes.push('The wording is locked while it is with the client.');
  return {
    title: `${c.kind === 'STUDIO_SESSION' ? 'Session musician agreement' : 'Performance agreement'}${c.version > 1 ? ` (version ${c.version})` : ''}`,
    status: CONTRACT_STATUS[c.status],
    tone: c.status === 'SIGNED' ? 'ok' : c.status === 'DECLINED' ? 'warn' : 'plain',
    canEdit: open,
    canSend: (open || c.status === 'SENT') && !!c.signerPhone,
    canCancel: c.status === 'DRAFT' || c.status === 'SENT' || c.status === 'DECLINED',
    canStartAgain: c.status === 'DECLINED' || c.status === 'CANCELLED',
    schedule,
    money: `Fee ${formatINR(c.feePaise)}. Advance ${c.clauses.advancePercent}% (${formatINR(adv)}), balance ${c.clauses.balanceDueDays === 0 ? 'on the day' : `within ${c.clauses.balanceDueDays} days after`}.`,
    notes,
    advance: c.advanceInvoice ? `Make the advance invoice: ${c.advanceInvoice.percent}% (${formatINR(c.advanceInvoice.amountPaise)})` : null,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Home tiles, cash flow, payment speed, schedule load
// ---------------------------------------------------------------------------------------------------------

export interface Tile {
  key: 'pipeline' | 'holds' | 'unbilled' | 'overdue';
  title: string;
  big: string;
  lines: string[];
  tone: 'ok' | 'warn' | 'plain';
}

/** The four tiles, in the order they appear on the home screen (US-11.01). Crew get none: money stays hidden. */
export function snapshotTiles(s: Snapshot): Tile[] {
  if (!s.money || !s.pipeline || !s.holds || !s.unbilled || !s.overdue) return [];
  const p = s.pipeline;
  const change = p.changePercent === null ? 'New this month' : `${p.changePercent >= 0 ? '+' : ''}${p.changePercent}% on the last 30 days`;
  return [
    { key: 'pipeline', title: 'Next 30 days, confirmed', big: formatINR(p.grossPaise), lines: [`${p.count} gig${p.count === 1 ? '' : 's'}`, `About ${formatINR(p.netEstimatePaise)} after costs`, change], tone: 'ok' },
    {
      key: 'holds', title: 'Dates on hold', big: String(s.holds.count),
      lines: [formatINR(s.holds.valuePaise), s.holds.soonestExpiry ? `First hold ends ${formatDateIN(s.holds.soonestExpiry)}` : 'No time limit set'], tone: s.holds.count ? 'warn' : 'plain',
    },
    { key: 'unbilled', title: 'Expenses not yet billed', big: formatINR(s.unbilled.totalPaise), lines: [`${s.unbilled.count} approved expense${s.unbilled.count === 1 ? '' : 's'}`], tone: s.unbilled.count ? 'warn' : 'plain' },
    {
      key: 'overdue', title: 'Overdue MSME invoices', big: String(s.overdue.count),
      lines: [`${formatINR(s.overdue.principalPaise)} owed`, `Interest so far ${formatINR(s.overdue.interestPaise)}`], tone: s.overdue.count ? 'warn' : 'plain',
    },
  ];
}

export function cashflowRows(c: Cashflow): { days: number; lines: string[] }[] {
  return c.horizons.map((h) => ({
    days: h.days,
    lines: [
      `Confirmed to come: ${formatINR(h.confirmedPipelinePaise)}`,
      `Invoiced, due: ${formatINR(h.invoicedReceivablesPaise)}`,
      `Overdue over 15 days: ${formatINR(h.overdueOver15Paise)}`,
      `Past the 45-day limit: ${formatINR(h.overdueMsmeBreachPaise)}`,
      `Cash received: ${formatINR(h.realizedCashPaise)}`,
    ],
  }));
}

const CATEGORY_WORDS: Record<string, string> = { CORPORATE: 'Corporate', WEDDING: 'Wedding', FESTIVAL: 'Festival', CLUB: 'Club', COLLEGE: 'College', STUDIO_SESSION: 'Studio', TEACHING: 'Teaching', OTHER: 'Other' };
export const yieldLines = (c: Cashflow): string[] => c.yieldByCategory.map((y) => `${CATEGORY_WORDS[y.category] ?? y.category}: ${formatINR(y.netPerGigPaise)} a gig after costs (${y.marginPercent}% of the fee, ${y.gigs} gig${y.gigs === 1 ? '' : 's'})`);
export const troughLines = (c: Cashflow): string[] => c.weeks.filter((w) => w.trough).map((w) => `Week of ${formatDateIN(w.start)}: only ${formatINR(w.inflowPaise)} expected`);

export const speedLines = (s: ClientSpeed): string[] =>
  s.clients.map((c) => `${c.name}: ${c.avgDays === null ? 'no paid invoices yet' : `pays in ${c.avgDays} days${c.avgDays > s.thresholdDays ? ', ask for an advance' : ''}`}`);

export const loadLine = (w: LoadSpan | null): string | null => (w ? `Heavy stretch: ${w.days} show days in a row from ${formatDateIN(w.from)} to ${formatDateIN(w.to)}, with no rest day.` : null);

// ---- EP-06: commission and band payouts ------------------------------------------------------------------------

export const SPLIT_MODES: { value: SplitMode; label: string }[] = [
  { value: 'EQUAL', label: 'Equal' },
  { value: 'FIXED_FEE', label: 'Fixed fee' },
  { value: 'PERCENT_AFTER_FUND', label: 'Percentage' },
];

const ROLE_WORDS: Record<string, string> = { BOOKING_AGENT: 'booking agent', MANAGER: 'manager', COMBINED: 'manager and agent' };

export function ruleLine(r: CommissionRule): string {
  const scope = r.categories?.length ? r.categories.map((c) => c.toLowerCase()).join(', ') : 'all gigs';
  const base = r.base === 'GROSS_FEE' ? 'the gross fee' : 'the fee after agreed expenses';
  const sunset = r.termEndsOn ? `. Term ends ${formatDateIN(r.termEndsOn)}${r.sunset.length ? `, then ${r.sunset.map((s) => `${s.percentOfRate}% from month ${s.fromMonth}`).join(', ')}` : ', then nothing'}` : '';
  return `${r.payee} (${ROLE_WORDS[r.role] ?? r.role}): ${r.bps / 100}% of ${base}, ${scope}${sunset}`;
}

export function gigCommissionLines(c: GigCommission): string[] {
  if (!c.lines.length) return ['No commission rules apply to this gig.'];
  const out = c.lines.map((l) => (l.applies ? `${l.payee}: ${formatINR(l.amountPaise)} (${l.rateBps / 100}% of ${formatINR(l.basePaise)}). ${l.tier}` : `${l.payee}: nothing on this kind of gig`));
  out.push(`Total commission: ${formatINR(c.totalPaise)}${c.stored ? '' : ' (estimate until the gig is completed)'}`);
  return out;
}

export const PAYOUT_WORDS: Record<string, string> = { OWED: 'Owed', PARTIALLY_PAID: 'Partly paid', SETTLED: 'Settled' };

export function payoutRow(l: PayoutLine): { title: string; lines: string[]; tone: 'plain' | 'warn' | 'ok' } {
  const lines = [`${PAYOUT_WORDS[l.status]}: ${formatINR(l.paidPaise)} of ${formatINR(l.amountPaise)}`];
  for (const p of l.payments ?? []) lines.push(`Paid ${formatINR(p.amountPaise)} on ${formatDateIN(p.paidOn)}, UTR ${p.utr}`);
  return { title: `${l.name ?? 'Member'}, ${l.roleLabel}`, lines, tone: l.status === 'SETTLED' ? 'ok' : l.status === 'PARTIALLY_PAID' ? 'warn' : 'plain' };
}

export function runLine(r: NonNullable<GigPayouts['run']>): string[] {
  const out = [`Shared out: ${formatINR(r.poolPaise)}`, `Band fund: ${formatINR(r.fundPaise)}${r.fundBps ? ` (${r.fundBps / 100}% plus any rounding)` : ''}`];
  if (r.shortfallPaise > 0) out.push(`Short by ${formatINR(r.shortfallPaise)}: the fees agreed are more than the gig earned`);
  return out;
}

export function myPayoutRow(p: MyPayout): { title: string; lines: string[] } {
  const lines = [`${PAYOUT_WORDS[p.status]}: ${formatINR(p.paidPaise)} of ${formatINR(p.amountPaise)}`];
  for (const x of p.payments) lines.push(`Paid ${formatINR(x.amountPaise)} on ${formatDateIN(x.paidOn)}, UTR ${x.utr}`);
  return { title: `${p.title}, ${formatDateIN(p.date)} (${p.roleLabel})`, lines };
}
