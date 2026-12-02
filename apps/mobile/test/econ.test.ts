import { describe, expect, it } from 'vitest';
import type { CommissionRule, GigCommission, PayoutLine } from '../src/invoicing/api';
import { gigCommissionLines, myPayoutRow, payoutRow, ruleLine, runLine } from '../src/invoicing/viewmodel';

const rule = (o: Partial<CommissionRule> = {}): CommissionRule => ({ ruleId: 'r', gigId: null, payee: 'Asha Menon', role: 'MANAGER', bps: 1500, base: 'GROSS_FEE', categories: null, termEndsOn: null, sunset: [], ...o });

describe('commission wording', () => {
  it('describes a rule in plain words', () => {
    expect(ruleLine(rule())).toBe('Asha Menon (manager): 15% of the gross fee, all gigs');
    expect(ruleLine(rule({ role: 'BOOKING_AGENT', bps: 1000, base: 'NET_AFTER_AGREED_EXPENSES', categories: ['WEDDING'], termEndsOn: '2026-01-31', sunset: [{ fromMonth: 12, percentOfRate: 50 }] }))).toContain('50% from month 12');
  });
  it('says when the figure is only an estimate', () => {
    const c: GigCommission = { stored: false, rulesFrom: 'SNAPSHOT', totalPaise: 1_500_000, lines: [{ payee: 'Asha', role: 'MANAGER', base: 'GROSS_FEE', basePaise: 10_000_000, rateBps: 1500, amountPaise: 1_500_000, tier: 'In term', applies: true }] };
    expect(gigCommissionLines(c).at(-1)).toContain('estimate');
    expect(gigCommissionLines({ ...c, stored: true }).at(-1)).not.toContain('estimate');
    expect(gigCommissionLines({ ...c, lines: [], totalPaise: 0 })).toEqual(['No commission rules apply to this gig.']);
  });
});

describe('payout wording', () => {
  const line = (o: Partial<PayoutLine> = {}): PayoutLine => ({ lineId: 'l', userId: 'u', name: 'Rohan', roleLabel: 'Drums', amountPaise: 1_000_000, paidPaise: 0, remainingPaise: 1_000_000, status: 'OWED', ...o });
  it('shows owed, partly paid and settled lines with their UTRs', () => {
    expect(payoutRow(line()).lines[0]).toContain('Owed');
    const part = payoutRow(line({ paidPaise: 400_000, remainingPaise: 600_000, status: 'PARTIALLY_PAID', payments: [{ amountPaise: 400_000, utr: 'UTR100001', paidOn: '2026-12-12' }] }));
    expect(part.tone).toBe('warn');
    expect(part.lines[1]).toContain('UTR100001');
    expect(payoutRow(line({ status: 'SETTLED', paidPaise: 1_000_000, remainingPaise: 0 })).tone).toBe('ok');
  });
  it('explains the fund and any shortfall', () => {
    const out = runLine({ mode: 'EQUAL', fundBps: 1000, poolPaise: 10_000_000, fundPaise: 1_000_000, shortfallPaise: 0 });
    expect(out[1]).toContain('10% plus any rounding');
    expect(runLine({ mode: 'FIXED_FEE', fundBps: 0, poolPaise: 500_000, fundPaise: 0, shortfallPaise: 100_000 }).at(-1)).toContain('Short by');
  });
  it('titles a member’s own row with the gig', () => {
    expect(myPayoutRow({ lineId: 'l', gigId: 'g', title: 'Festival', date: '2026-12-10', roleLabel: 'Drums', amountPaise: 100, paidPaise: 0, status: 'OWED', payments: [] }).title).toContain('Festival');
  });
});
