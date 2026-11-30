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
  crewPayouts: Paise;
  commissionBps: number;
  commissionBase: CommissionBase;
  /** PLUS_TRAVEL only: travel billed back to the client (passed through, not a cost). */
  travelReimbursedByClient?: Paise;
  /** Landed-deal warning threshold for travel ÷ gross, in basis points. Default 35%. */
  travelThresholdBps?: number;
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
  const travelCost = Math.max(0, input.travelStay + input.baggageCab - reimbursed);
  const commissionBasis = input.commissionBase === 'GROSS_FEE' ? input.grossFee : Math.max(0, input.grossFee - travelCost);
  const commission = applyBps(commissionBasis, input.commissionBps);
  const net = input.grossFee - travelCost - input.crewPayouts - commission;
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
