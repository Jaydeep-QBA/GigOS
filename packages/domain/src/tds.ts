import { applyBps, rupees, type Paise } from './money.js';

/**
 * TDS expectations and bank-credit checks (US-08.01, US-08.02).
 * Base excludes GST (CBDT Circular 23/2017). Section labels follow the Income-tax Act 2025 numbering with the
 * legacy section in brackets. All values are FRD values pending CA sign-off (gate G6, OQ-03).
 */

export type TdsNature = 'PROFESSIONAL' | 'TECHNICAL' | 'CONTRACT_INDIVIDUAL' | 'CONTRACT_OTHER';

export interface TdsRule {
  label: string;
  rateBps: number;
  /** Annual threshold per deductor (194J/393(1)) or aggregate threshold (194C). */
  annualThreshold: Paise;
  /** 194C only: a single payment above this attracts TDS regardless of the aggregate. */
  singlePaymentThreshold?: Paise;
}

export interface TdsRules {
  effectiveFrom: string;
  byNature: Record<TdsNature, TdsRule>;
  /** s.206AA rate when the deductee's PAN is not available. */
  noPanRateBps: number;
}

export const DEFAULT_TDS_RULES: TdsRules = {
  effectiveFrom: '2026-04-01',
  byNature: {
    PROFESSIONAL: { label: 'Sec 393(1) [194J] — professional', rateBps: 1000, annualThreshold: rupees(50_000) },
    TECHNICAL: { label: 'Sec 393(1) [194J] — technical', rateBps: 200, annualThreshold: rupees(50_000) },
    CONTRACT_INDIVIDUAL: {
      label: 'Sec 194C — individual/HUF',
      rateBps: 100,
      annualThreshold: rupees(1_00_000),
      singlePaymentThreshold: rupees(30_000),
    },
    CONTRACT_OTHER: {
      label: 'Sec 194C — others',
      rateBps: 200,
      annualThreshold: rupees(1_00_000),
      singlePaymentThreshold: rupees(30_000),
    },
  },
  noPanRateBps: 2000,
};

export interface ExpectedTdsInput {
  nature: TdsNature | 'NONE';
  /** Clients without a TAN (e.g. B2C weddings) are not expected to deduct. */
  clientHasTan: boolean;
  /** Pre-GST base of this invoice (fee; reimbursements excluded by default — OQ-03). */
  base: Paise;
  /** Amount already billed to this deductor TAN earlier in the same FY (pre-GST). */
  priorFyBilledToClient: Paise;
  rules?: TdsRules;
}

export interface ExpectedTds {
  applies: boolean;
  amount: Paise;
  rateBps: number;
  label: string;
  reason: string;
}

export function expectedTds(input: ExpectedTdsInput): ExpectedTds {
  const rules = input.rules ?? DEFAULT_TDS_RULES;
  if (input.nature === 'NONE') return { applies: false, amount: 0, rateBps: 0, label: 'No TDS', reason: 'No TDS section applies' };
  if (!input.clientHasTan) {
    return { applies: false, amount: 0, rateBps: 0, label: 'No TDS', reason: 'Client has no TAN (B2C) — no TDS expected' };
  }
  const rule = rules.byNature[input.nature];
  const cumulative = input.priorFyBilledToClient + input.base;
  const overAggregate = cumulative > rule.annualThreshold;
  const overSingle = rule.singlePaymentThreshold !== undefined && input.base > rule.singlePaymentThreshold;
  if (!overAggregate && !overSingle) {
    return {
      applies: false,
      amount: 0,
      rateBps: rule.rateBps,
      label: rule.label,
      reason: 'Below threshold for this client this FY — no TDS expected',
    };
  }
  return {
    applies: true,
    amount: applyBps(input.base, rule.rateBps),
    rateBps: rule.rateBps,
    label: rule.label,
    reason: overSingle && !overAggregate ? 'Single payment above threshold' : 'FY billing to this client above threshold',
  };
}

export type CreditCheckStatus = 'MATCH' | 'TDS_ON_GST' | 'NO_PAN_206AA' | 'SHORT_PAID' | 'LESS_TDS_THAN_EXPECTED';

export interface CreditCheckInput {
  invoiceTotal: Paise;
  /** Pre-GST base used for TDS. */
  tdsBase: Paise;
  gst: Paise;
  expectedTds: Paise;
  expectedRateBps: number;
  netCredit: Paise;
  rules?: TdsRules;
  /** Tolerance for bank rounding; default ₹1. */
  tolerance?: Paise;
}

export interface CreditCheck {
  status: CreditCheckStatus;
  impliedTds: Paise;
  /** For TDS_ON_GST / NO_PAN_206AA: the excess deducted. For SHORT_PAID: the shortfall beyond expected TDS. */
  difference: Paise;
  message: string;
}

/**
 * Derive the TDS a client actually deducted from the net bank credit and classify it.
 * Worked cases (US-08.02): invoice ₹1,00,000 + ₹18,000 GST, expected TDS ₹10,000 —
 * credit ₹1,08,000 → MATCH; ₹1,06,200 → TDS_ON_GST (₹1,800); ₹98,000 → NO_PAN_206AA; ₹90,000 → SHORT_PAID (₹18,000).
 */
export function checkCredit(input: CreditCheckInput): CreditCheck {
  const rules = input.rules ?? DEFAULT_TDS_RULES;
  const tol = input.tolerance ?? 100;
  const implied = input.invoiceTotal - input.netCredit;
  const near = (a: Paise, b: Paise) => Math.abs(a - b) <= tol;

  if (near(implied, input.expectedTds)) {
    return { status: 'MATCH', impliedTds: implied, difference: 0, message: 'TDS matches expected' };
  }
  const onGst = input.expectedTds + applyBps(input.gst, input.expectedRateBps);
  if (input.gst > 0 && input.expectedRateBps > 0 && near(implied, onGst)) {
    const excess = implied - input.expectedTds;
    return {
      status: 'TDS_ON_GST',
      impliedTds: implied,
      difference: excess,
      message: 'TDS deducted on the GST component — ask the client to correct it (CBDT Circular 23/2017)',
    };
  }
  if (near(implied, applyBps(input.tdsBase, rules.noPanRateBps))) {
    return {
      status: 'NO_PAN_206AA',
      impliedTds: implied,
      difference: implied - input.expectedTds,
      message: 'Possible s.206AA no-PAN deduction — share your PAN with the client and request a correction',
    };
  }
  if (implied > input.expectedTds) {
    return {
      status: 'SHORT_PAID',
      impliedTds: implied,
      difference: implied - input.expectedTds,
      message: 'Short-paid beyond expected TDS — treat the difference as outstanding',
    };
  }
  return {
    status: 'LESS_TDS_THAN_EXPECTED',
    impliedTds: implied,
    difference: input.expectedTds - implied,
    message: 'Client deducted less TDS than expected — confirm with the client before filing',
  };
}
