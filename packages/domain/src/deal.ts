import { applyBps, percent, type Paise } from './money.js';

/** Landed-deal vs plus-travel P&L (US-06.01 – 06.03). */

export type DealStructure = 'LANDED' | 'PLUS_TRAVEL';
export type CommissionBase = 'GROSS_FEE' | 'NET_AFTER_AGREED_EXPENSES';

export interface DealInput {
  structure: DealStructure;
  grossFee: Paise;
  /** Out-of-pocket flights and stay. */
  travelStay: Paise;
  /** Excess baggage and local cabs. */
  baggageCab: Paise;
  /** Meals, backline rental and anything else paid out of pocket for this gig. */
  otherCosts?: Paise;
  crewPayouts: Paise;
  commissionBps: number;
  commissionBase: CommissionBase;
  /** PLUS_TRAVEL only: travel billed back to the client (passed through, not a cost). */
  travelReimbursedByClient?: Paise;
  /** Landed-deal warning threshold for travel ÷ gross, in basis points. Default 35%. */
  travelThresholdBps?: number;
  /** Total commission from computed rule lines; replaces the single rate when set. */
  commissionOverride?: Paise;
}

export type MarginBand = 'GREEN' | 'AMBER' | 'RED';

export interface DealResult {
  travelCost: Paise;
  commission: Paise;
  net: Paise;
  marginPercent: number;
  travelPercent: number;
  band: MarginBand;
  warning?: { travelPercent: number; thresholdPercent: number; counterOfferFee: Paise };
}

export function dealPnl(input: DealInput): DealResult {
  const reimbursed = input.structure === 'PLUS_TRAVEL' ? (input.travelReimbursedByClient ?? 0) : 0;
  const other = input.otherCosts ?? 0;
  const travelCost = Math.max(0, input.travelStay + input.baggageCab - reimbursed);
  const commissionBasis = input.commissionBase === 'GROSS_FEE' ? input.grossFee : Math.max(0, input.grossFee - travelCost);
  const commission = input.commissionOverride ?? applyBps(commissionBasis, input.commissionBps);
  const net = input.grossFee - travelCost - other - input.crewPayouts - commission;
  const marginPercent = percent(net, input.grossFee);
  const travelPercent = percent(travelCost, input.grossFee);
  // Bands from the prototype; make configurable per workspace when settings land.
  const band: MarginBand = marginPercent >= 40 ? 'GREEN' : marginPercent >= 20 ? 'AMBER' : 'RED';
  const thresholdBps = input.travelThresholdBps ?? 3500;
  const result: DealResult = { travelCost, commission, net, marginPercent, travelPercent, band };
  if (input.structure === 'LANDED' && input.grossFee > 0 && travelCost * 10_000 > input.grossFee * thresholdBps) {
    // Fee at which travel falls back to the threshold, rounded up to the next ₹100 (OQ-09 proposal).
    const raw = Math.ceil((travelCost * 10_000) / thresholdBps);
    const counterOfferFee = Math.ceil(raw / 10_000) * 10_000;
    result.warning = { travelPercent, thresholdPercent: thresholdBps / 100, counterOfferFee };
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------
// Expenses → P&L (FR-04.4, FR-05.1)
// ---------------------------------------------------------------------------------------------------------

export type ExpenseCategory = 'FLIGHT' | 'TRAIN' | 'HOTEL' | 'CAB_TOLL' | 'EXCESS_BAGGAGE' | 'MEALS' | 'BACKLINE' | 'OTHER';
export type ExpenseClassification = 'LANDED_COST' | 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33';
export type CostBucket = 'TRAVEL_STAY' | 'BAGGAGE_CAB' | 'OTHER';

export const EXPENSE_CATEGORIES: readonly ExpenseCategory[] = ['FLIGHT', 'TRAIN', 'HOTEL', 'CAB_TOLL', 'EXCESS_BAGGAGE', 'MEALS', 'BACKLINE', 'OTHER'];

export function expenseBucket(c: ExpenseCategory): CostBucket {
  if (c === 'FLIGHT' || c === 'TRAIN' || c === 'HOTEL') return 'TRAVEL_STAY';
  if (c === 'CAB_TOLL' || c === 'EXCESS_BAGGAGE') return 'BAGGAGE_CAB';
  return 'OTHER';
}

/** Reimbursable expenses are billed back to the client; a LANDED_COST expense is the artist's own cost on an all-in deal. */
export function isReimbursable(c: ExpenseClassification): boolean {
  return c === 'INCIDENTAL_TAXABLE' || c === 'PURE_AGENT_RULE33';
}

export interface ExpenseLite {
  category: ExpenseCategory;
  classification: ExpenseClassification;
  amount: Paise;
}

/**
 * Roll approved expenses into the three P&L cost buckets. On a plus-travel deal, expenses billed back to the client are
 * passed through and do not reduce the artist's margin; on a landed (all-in) deal every expense is the artist's cost.
 */
export function bucketExpenses(expenses: readonly ExpenseLite[], structure: DealStructure): { travelStay: Paise; baggageCab: Paise; other: Paise; reimbursedByClient: Paise } {
  const out = { travelStay: 0, baggageCab: 0, other: 0, reimbursedByClient: 0 };
  for (const e of expenses) {
    if (structure === 'PLUS_TRAVEL' && isReimbursable(e.classification)) {
      out.reimbursedByClient += e.amount;
      continue;
    }
    const b = expenseBucket(e.category);
    if (b === 'TRAVEL_STAY') out.travelStay += e.amount;
    else if (b === 'BAGGAGE_CAB') out.baggageCab += e.amount;
    else out.other += e.amount;
  }
  return out;
}
