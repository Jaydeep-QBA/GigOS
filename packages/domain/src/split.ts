import type { Paise } from './money.js';

/** Band payout rules (US-06.06). The split always adds up: members plus the band fund equal the pool, to the paisa. */

export type SplitMode = 'EQUAL' | 'FIXED_FEE' | 'PERCENT_AFTER_FUND';

export interface SplitMember {
  id: string;
  /** PERCENT_AFTER_FUND: this member's share of what is left after the band fund, in basis points. */
  shareBps?: number;
  /** FIXED_FEE: what this member is paid for the gig. */
  fixedPaise?: Paise;
}

export interface SplitResult {
  lines: { id: string; amountPaise: Paise }[];
  fundPaise: Paise;
  /** Rounding paise that went to the fund. */
  remainderPaise: Paise;
  /** FIXED_FEE only: fees the pool could not cover. */
  shortfallPaise: Paise;
}

export function computeSplit(p: { mode: SplitMode; poolPaise: Paise; fundBps: number; members: SplitMember[] }): SplitResult {
  const pool = Math.max(0, Math.trunc(p.poolPaise));
  const n = p.members.length;
  if (p.fundBps < 0 || p.fundBps > 10_000) throw new RangeError('The band fund must be between 0% and 100%');
  if (n === 0) return { lines: [], fundPaise: pool, remainderPaise: 0, shortfallPaise: 0 };

  if (p.mode === 'FIXED_FEE') {
    let left = pool;
    let short = 0;
    const lines = p.members.map((m) => {
      const want = m.fixedPaise ?? 0;
      const pay = Math.min(want, left);
      short += want - pay;
      left -= pay;
      return { id: m.id, amountPaise: pay };
    });
    return { lines, fundPaise: left, remainderPaise: 0, shortfallPaise: short };
  }

  const fund = Math.floor((pool * p.fundBps) / 10_000);
  const distributable = pool - fund;
  let lines: { id: string; amountPaise: Paise }[];
  if (p.mode === 'EQUAL') {
    const each = Math.floor(distributable / n);
    lines = p.members.map((m) => ({ id: m.id, amountPaise: each }));
  } else {
    const total = p.members.reduce((a, m) => a + (m.shareBps ?? 0), 0);
    if (total <= 0 || total > 10_000) throw new RangeError('Shares must add up to more than 0% and at most 100%');
    lines = p.members.map((m) => ({ id: m.id, amountPaise: Math.floor((distributable * (m.shareBps ?? 0)) / 10_000) }));
  }
  const paid = lines.reduce((a, l) => a + l.amountPaise, 0);
  const remainder = distributable - paid;
  return { lines, fundPaise: fund + remainder, remainderPaise: remainder, shortfallPaise: 0 };
}

export type PayoutStatus = 'OWED' | 'PARTIALLY_PAID' | 'SETTLED';

export function payoutStatus(owed: Paise, paid: Paise): PayoutStatus {
  if (paid <= 0) return 'OWED';
  return paid >= owed ? 'SETTLED' : 'PARTIALLY_PAID';
}
