import { describe, expect, it } from 'vitest';
import { commissionLine, type CommissionRule } from '../src/commission.js';
import { computeSplit, payoutStatus, type SplitMember } from '../src/split.js';
import { sunsetTier, validateRule } from '../src/commission.js';

const rule = (o: Partial<CommissionRule> = {}): CommissionRule => ({ payee: 'Asha', role: 'MANAGER', bps: 1500, base: 'GROSS_FEE', categories: null, termEndsOn: null, sunset: [], ...o });

describe('commission rules', () => {
  it('caps the rate by role', () => {
    expect(validateRule(rule())).toBeNull();
    expect(validateRule(rule({ role: 'BOOKING_AGENT', bps: 1600 }))).toContain('15%');
    expect(validateRule(rule({ bps: 0 }))).toContain('more than 0');
    expect(validateRule(rule({ sunset: [{ fromMonth: 0, percentOfRate: 100 }] }))).toContain('term ends');
    expect(validateRule(rule({ termEndsOn: '2026-01-01', sunset: [{ fromMonth: 12, percentOfRate: 50 }, { fromMonth: 6, percentOfRate: 0 }] }))).toContain('order');
  });
  it('steps down after the term ends', () => {
    const r = rule({ termEndsOn: '2026-01-31', sunset: [{ fromMonth: 0, percentOfRate: 100 }, { fromMonth: 12, percentOfRate: 50 }, { fromMonth: 24, percentOfRate: 0 }] });
    expect(sunsetTier(r, '2026-01-31').percentOfRate).toBe(100);
    expect(sunsetTier(r, '2026-12-30').percentOfRate).toBe(100);
    expect(sunsetTier(r, '2027-02-01').percentOfRate).toBe(50);
    expect(sunsetTier(r, '2028-03-01').percentOfRate).toBe(0);
  });
  it('pays nothing after the term when there is no sunset schedule', () => {
    expect(sunsetTier(rule({ termEndsOn: '2026-01-01' }), '2026-06-01').percentOfRate).toBe(0);
  });
  it('works out each line from the base, the scope and the tier', () => {
    const g = { grossFee: 10_000_000, travelCost: 2_000_000, category: 'WEDDING', eventDate: '2026-03-01' };
    expect(commissionLine(rule(), g).amountPaise).toBe(1_500_000);
    expect(commissionLine(rule({ base: 'NET_AFTER_AGREED_EXPENSES' }), g).amountPaise).toBe(1_200_000);
    const out = commissionLine(rule({ categories: ['CLUB'] }), g);
    expect(out.applies).toBe(false);
    expect(out.amountPaise).toBe(0);
    const half = commissionLine(rule({ termEndsOn: '2025-01-01', sunset: [{ fromMonth: 12, percentOfRate: 50 }] }), g);
    expect(half.rateBps).toBe(750);
    expect(half.amountPaise).toBe(750_000);
  });
});

describe('band splits', () => {
  const members = (n: number): SplitMember[] => Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));
  it('splits equally and sends the rounding paise to the fund', () => {
    const r = computeSplit({ mode: 'EQUAL', poolPaise: 1_000_001, fundBps: 1000, members: members(3) });
    expect(r.lines.map((l) => l.amountPaise)).toEqual([300_000, 300_000, 300_000]);
    expect(r.lines.reduce((a, l) => a + l.amountPaise, 0) + r.fundPaise).toBe(1_000_001);
    expect(r.remainderPaise).toBe(1);
  });
  it('splits by percentage after the band fund', () => {
    const r = computeSplit({ mode: 'PERCENT_AFTER_FUND', poolPaise: 1_000_000, fundBps: 2000, members: [{ id: 'a', shareBps: 6000 }, { id: 'b', shareBps: 4000 }] });
    expect(r.lines).toEqual([{ id: 'a', amountPaise: 480_000 }, { id: 'b', amountPaise: 320_000 }]);
    expect(r.fundPaise).toBe(200_000);
  });
  it('rejects shares that do not add up', () => {
    expect(() => computeSplit({ mode: 'PERCENT_AFTER_FUND', poolPaise: 100, fundBps: 0, members: [{ id: 'a', shareBps: 7000 }, { id: 'b', shareBps: 4000 }] })).toThrow();
    expect(() => computeSplit({ mode: 'EQUAL', poolPaise: 100, fundBps: 20_000, members: members(1) })).toThrow();
  });
  it('pays fixed fees in order and reports any shortfall', () => {
    const r = computeSplit({ mode: 'FIXED_FEE', poolPaise: 500_000, fundBps: 0, members: [{ id: 'a', fixedPaise: 300_000 }, { id: 'b', fixedPaise: 300_000 }] });
    expect(r.lines.map((l) => l.amountPaise)).toEqual([300_000, 200_000]);
    expect(r.shortfallPaise).toBe(100_000);
    expect(r.fundPaise).toBe(0);
  });
  it('labels what is owed', () => {
    expect(payoutStatus(100, 0)).toBe('OWED');
    expect(payoutStatus(100, 40)).toBe('PARTIALLY_PAID');
    expect(payoutStatus(100, 100)).toBe('SETTLED');
  });
});
