import { formatDateIN, formatINR } from '@stageledger/domain';
import type { BaggageCheck, BaggageReport, Category, Classification, Expense, Pnl } from './api';

/** Plain-language wording for expenses, baggage and the profit card. */

export const CATEGORY_TEXT: Record<Category, string> = {
  FLIGHT: 'Flight', TRAIN: 'Train', HOTEL: 'Hotel', CAB_TOLL: 'Cab / toll', EXCESS_BAGGAGE: 'Excess baggage', MEALS: 'Meals', BACKLINE: 'Backline rental', OTHER: 'Other',
};

export const CLASSIFICATION_TEXT: Record<Classification, { title: string; help: string }> = {
  LANDED_COST: { title: 'My own cost', help: 'Not billed to the client — comes out of my fee (all-in deals).' },
  INCIDENTAL_TAXABLE: { title: 'Bill to client', help: 'Recovered from the client on my invoice. GST applies (Sec 15(2)(c)).' },
  PURE_AGENT_RULE33: { title: 'Pure agent (client’s GSTIN)', help: 'Bill is in the client’s name and GSTIN, at exact cost with no markup. No GST on the recovery (Rule 33).' },
};

export function expenseLine(e: Expense): string {
  const who = e.paidBy.name ?? 'Unknown';
  return `${CATEGORY_TEXT[e.category]}${e.merchant ? ` — ${e.merchant}` : ''} · ${who}${e.date ? ` · ${formatDateIN(e.date)}` : ''}`;
}

export const STATUS_TEXT = { SUBMITTED: 'Waiting for approval', APPROVED: 'Approved', REJECTED: 'Rejected' } as const;

export function amountText(e: Expense): string {
  return e.gstPaise ? `${formatINR(e.amountPaise)} (incl. ${formatINR(e.gstPaise)} GST)` : formatINR(e.amountPaise);
}

/** The bandleader can approve/reject anything not yet decided or on an invoice; the owner can withdraw their own submitted expense. */
export function expenseActions(e: Expense, viewer: { userId: string; canManage: boolean }): ('APPROVE' | 'REJECT' | 'WITHDRAW')[] {
  if (e.billed) return [];
  const out: ('APPROVE' | 'REJECT' | 'WITHDRAW')[] = [];
  if (viewer.canManage && e.approvalStatus !== 'APPROVED') out.push('APPROVE');
  if (viewer.canManage && e.approvalStatus === 'SUBMITTED') out.push('REJECT');
  if (!viewer.canManage && e.paidBy.userId === viewer.userId && e.approvalStatus === 'SUBMITTED') out.push('WITHDRAW');
  return out;
}

export const formatKg = (grams: number) => `${(grams / 1000).toFixed(1)} kg`;

const ALERT_TEXT = {
  LITHIUM_ITEM: 'Carry lithium batteries and pedalboards in the cabin and tell the airline.',
  CABIN_EXCESS: 'Your cabin items are over the airline’s cabin allowance.',
  INSTRUMENT_FEE_WAIVER_AVAILABLE: 'This airline can waive the instrument fee — ask at booking.',
  CHECKIN_EXCESS: '',
} as const;

export interface BaggageView {
  label: string;
  headline: string;
  detail: string | null;
  tone: 'ok' | 'warn' | 'info';
  tips: string[];
  /** Suggested amount for "Log prepaid excess baggage" (paise), when there is excess. */
  prepayPaise: number | null;
  alertDue: boolean;
}

function checkView(c: BaggageCheck): Pick<BaggageView, 'headline' | 'detail' | 'tone' | 'tips' | 'prepayPaise'> {
  const tips = c.alerts.map((a) => ALERT_TEXT[a]).filter(Boolean);
  if (c.excessGrams > 0) {
    return {
      headline: `${formatKg(c.checkedGrams)} checked — ${formatKg(c.excessGrams)} over`,
      detail: `Pre-pay ${formatINR(c.prepaidCost)} online instead of ${formatINR(c.airportCost)} at the airport — save ${formatINR(c.saving)}.`,
      tone: 'warn',
      tips,
      prepayPaise: c.prepaidCost,
    };
  }
  return { headline: `${formatKg(c.checkedGrams)} checked — within the ${c.carrier} allowance`, detail: null, tone: 'ok', tips, prepayPaise: null };
}

export function baggageViews(r: BaggageReport): BaggageView[] {
  return r.flights.map((f) => {
    if (!f.check) return { label: f.label, headline: f.note ?? 'Nothing to check', detail: null, tone: 'info', tips: [], prepayPaise: null, alertDue: false };
    return { label: f.label, ...checkView(f.check), alertDue: f.alertDue };
  });
}

export interface PnlView {
  rows: { label: string; value: string; strong?: boolean; negative?: boolean }[];
  netLabel: string;
  marginLabel: string;
  band: Pnl['result']['band'];
  warning: string | null;
  notes: string[];
}

export function pnlView(p: Pnl): PnlView {
  const r = p.result;
  const rows: PnlView['rows'] = [{ label: 'Fee', value: formatINR(p.grossFeePaise), strong: true }];
  const cost = (label: string, v: number) => v > 0 && rows.push({ label, value: `− ${formatINR(v)}`, negative: true });
  cost('Flights & stay', p.travelStayPaise);
  cost('Baggage & cabs', p.baggageCabPaise);
  cost('Other costs', p.otherCostsPaise);
  cost('Crew & session payouts', p.crewPayoutsPaise);
  cost(`Commission (${p.commissionBps / 100}%)`, r.commission);
  const notes: string[] = [];
  if (p.reimbursedByClientPaise > 0) notes.push(`${formatINR(p.reimbursedByClientPaise)} of expenses is billed to the client and not counted as a cost.`);
  if (p.pendingApprovalPaise > 0) notes.push(`${formatINR(p.pendingApprovalPaise)} is waiting for approval and not counted yet.`);
  if (p.unbilledReimbursablePaise > 0) notes.push(`${formatINR(p.unbilledReimbursablePaise)} is ready to add to the invoice.`);
  return {
    rows,
    netLabel: formatINR(r.net),
    marginLabel: `${r.marginPercent.toFixed(1)}%`,
    band: r.band,
    warning: r.warning ? `Travel and baggage are ${r.warning.travelPercent.toFixed(1)}% of the fee — over your ${r.warning.thresholdPercent}% limit. Counter-offer ${formatINR(r.warning.counterOfferFee)} or ask for flights to be booked by the promoter.` : null,
    notes,
  };
}
