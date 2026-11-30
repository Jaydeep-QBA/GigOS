import { type Paise } from './money.js';
import { addDays, addMonths, compareDates, daysBetween } from './dates.js';

/**
 * MSMED Act 2006 s.15/16 helpers (US-07.11, US-08.05, US-08.06, US-08.07).
 * Interest convention (start date, part-month handling) is pending legal/CA confirmation — OQ-20.
 */

export const MSME_MAX_CREDIT_DAYS = 45;
export const MSME_NO_AGREEMENT_DAYS = 15;

/** Due date: earlier of agreed credit term and 45 days; 15 days when there is no written term. */
export function msmeDueDate(invoiceDate: string, agreedCreditDays?: number | null): string {
  const days =
    agreedCreditDays === undefined || agreedCreditDays === null
      ? MSME_NO_AGREEMENT_DAYS
      : Math.min(agreedCreditDays, MSME_MAX_CREDIT_DAYS);
  return addDays(invoiceDate, days);
}

export interface MsmeEligibilityInput {
  udyamRegistrationDate?: string | null;
  /** Contract date, or the invoice date when there is no contract. */
  contractOrInvoiceDate: string;
  buyerCountry?: string;
}

export function msmeEligibility(input: MsmeEligibilityInput): { eligible: boolean; reason?: string } {
  if (!input.udyamRegistrationDate) return { eligible: false, reason: 'No Udyam registration on profile' };
  if (compareDates(input.udyamRegistrationDate, input.contractOrInvoiceDate) > 0) {
    return { eligible: false, reason: 'Udyam registration is dated after the contract/invoice' };
  }
  if ((input.buyerCountry ?? 'IN') !== 'IN') return { eligible: false, reason: 'Buyer is outside India' };
  return { eligible: true };
}

export type OverdueState = 'NOT_DUE' | 'OVERDUE' | 'MSME_BREACH';

/**
 * Invoice state for the 45-day monitor (US-08.06): NOT_DUE until the due date; OVERDUE once past it;
 * MSME_BREACH once more than 45 days have passed since the invoice date (the statutory ceiling).
 */
export function overdueState(
  invoiceDate: string,
  dueDate: string,
  asOf: string,
): { state: OverdueState; daysOverdue: number; daysSinceInvoice: number } {
  const daysOverdue = Math.max(0, daysBetween(dueDate, asOf));
  const daysSinceInvoice = daysBetween(invoiceDate, asOf);
  if (daysOverdue === 0) return { state: 'NOT_DUE', daysOverdue, daysSinceInvoice };
  const state = daysSinceInvoice > MSME_MAX_CREDIT_DAYS ? 'MSME_BREACH' : 'OVERDUE';
  return { state, daysOverdue, daysSinceInvoice };
}

export interface InterestRest {
  from: string;
  to: string;
  kind: 'MONTH' | 'PART_MONTH';
  openingBalance: Paise;
  interest: Paise;
  closingBalance: Paise;
}

export interface MsmeInterestInput {
  principal: Paise;
  /** Appointed/agreed due date; interest accrues from the following day. */
  dueDate: string;
  /** Payment date or today. */
  asOf: string;
  /** 3 × RBI Bank Rate, in basis points per annum. Default 17.25% (FRD, Oct 2026). */
  annualRateBps?: number;
}

/**
 * Compound interest with monthly rests at annualRate/12, from the day after the due date. A trailing part-month
 * accrues simple interest pro rata by days/365 on the compounded balance (assumption — OQ-20).
 * Each rest is rounded to the paisa.
 */
export function msmeInterest(input: MsmeInterestInput): { interest: Paise; months: number; extraDays: number; schedule: InterestRest[] } {
  const rate = (input.annualRateBps ?? 1725) / 10_000;
  const start = addDays(input.dueDate, 1);
  const schedule: InterestRest[] = [];
  if (compareDates(input.asOf, input.dueDate) <= 0) return { interest: 0, months: 0, extraDays: 0, schedule };

  let balance = input.principal;
  let cursor = start;
  let months = 0;
  // asOf is inclusive: interest is owed through the end of that day.
  const endExclusive = addDays(input.asOf, 1);
  while (compareDates(addMonths(cursor, 1), endExclusive) <= 0) {
    const next = addMonths(cursor, 1);
    const interest = Math.round((balance * rate) / 12);
    schedule.push({ from: cursor, to: addDays(next, -1), kind: 'MONTH', openingBalance: balance, interest, closingBalance: balance + interest });
    balance += interest;
    cursor = next;
    months++;
  }
  const extraDays = daysBetween(cursor, endExclusive);
  if (extraDays > 0) {
    const interest = Math.round((balance * rate * extraDays) / 365);
    schedule.push({ from: cursor, to: input.asOf, kind: 'PART_MONTH', openingBalance: balance, interest, closingBalance: balance + interest });
    balance += interest;
  }
  return { interest: balance - input.principal, months, extraDays, schedule };
}
