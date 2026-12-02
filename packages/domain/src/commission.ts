import type { CommissionBase } from './deal.js';
import { applyBps, type Paise } from './money.js';

/** Manager and booking-agent commission rules (US-06.04, US-06.05). */

export type CommissionRole = 'BOOKING_AGENT' | 'MANAGER' | 'COMBINED';

/** After the term ends, from `fromMonth` whole months on, only `percentOfRate` of the rate is payable. */
export interface SunsetStep {
  fromMonth: number;
  percentOfRate: number;
}

export interface CommissionRule {
  payee: string;
  role: CommissionRole;
  bps: number;
  base: CommissionBase;
  /** Gig categories the commission applies to; null means every category. */
  categories: string[] | null;
  termEndsOn: string | null;
  sunset: SunsetStep[];
}

export const MAX_COMMISSION_BPS: Record<CommissionRole, number> = { BOOKING_AGENT: 1500, MANAGER: 2000, COMBINED: 3500 };
const ROLE_WORDS: Record<CommissionRole, string> = { BOOKING_AGENT: 'booking agent', MANAGER: 'manager', COMBINED: 'combined manager and agent' };

export function validateRule(r: CommissionRule): string | null {
  if (!r.payee.trim()) return 'Who is this commission for?';
  if (!Number.isInteger(r.bps) || r.bps <= 0) return 'The rate must be more than 0%';
  if (r.bps > MAX_COMMISSION_BPS[r.role]) return `A ${ROLE_WORDS[r.role]} rate cannot be more than ${MAX_COMMISSION_BPS[r.role] / 100}%`;
  if (r.categories && r.categories.length === 0) return 'Pick at least one kind of gig, or leave it for all';
  if (r.sunset.length && !r.termEndsOn) return 'A sunset schedule needs the date the term ends';
  let last = -1;
  for (const s of r.sunset) {
    if (!Number.isInteger(s.fromMonth) || s.fromMonth < 0) return 'Sunset months must be 0 or more';
    if (s.fromMonth <= last) return 'Sunset steps must go in order of month';
    if (!Number.isInteger(s.percentOfRate) || s.percentOfRate < 0 || s.percentOfRate > 100) return 'Sunset share must be between 0 and 100';
    last = s.fromMonth;
  }
  return null;
}

/** Whole months from `from` to `to` (both YYYY-MM-DD), never negative. */
function monthsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  let m = (ty - fy) * 12 + (tm - fm);
  if (td < fd) m -= 1;
  return Math.max(0, m);
}

export interface SunsetTier {
  percentOfRate: number;
  label: string;
}

export function sunsetTier(rule: CommissionRule, eventDate: string): SunsetTier {
  if (!rule.termEndsOn || eventDate <= rule.termEndsOn) return { percentOfRate: 100, label: 'In term' };
  const months = monthsBetween(rule.termEndsOn, eventDate);
  let pct = 0;
  for (const s of rule.sunset) if (months >= s.fromMonth) pct = s.percentOfRate;
  return { percentOfRate: pct, label: `After term, month ${months + 1}: ${pct}% of the rate` };
}

export interface CommissionLineInput {
  grossFee: Paise;
  travelCost: Paise;
  category: string;
  eventDate: string;
}

export interface CommissionLine {
  payee: string;
  role: CommissionRole;
  base: CommissionBase;
  basePaise: Paise;
  rateBps: number;
  amountPaise: Paise;
  tier: string;
  applies: boolean;
}

export function commissionLine(rule: CommissionRule, g: CommissionLineInput): CommissionLine {
  const basePaise = rule.base === 'GROSS_FEE' ? g.grossFee : Math.max(0, g.grossFee - g.travelCost);
  if (rule.categories && !rule.categories.includes(g.category)) {
    return { payee: rule.payee, role: rule.role, base: rule.base, basePaise, rateBps: 0, amountPaise: 0, tier: 'Not on this kind of gig', applies: false };
  }
  const tier = sunsetTier(rule, g.eventDate);
  const rateBps = Math.round((rule.bps * tier.percentOfRate) / 100);
  return { payee: rule.payee, role: rule.role, base: rule.base, basePaise, rateBps, amountPaise: applyBps(basePaise, rateBps), tier: tier.label, applies: true };
}
