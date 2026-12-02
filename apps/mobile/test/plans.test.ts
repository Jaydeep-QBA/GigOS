import { describe, expect, it } from 'vitest';
import { monthName, planFooter, planHeadline, usageRows, type PlanSummary } from '../src/plans/viewmodel';

const free: PlanSummary = {
  plan: 'FREE', planLabel: 'Free', period: '2027-02', freeSeats: ['Crew', 'Guest promoter', 'Accountant (read-only)'],
  gigs: { allowed: false, used: 5, limit: 5, message: 'The Free plan allows 5 gigs a month and you have added 5.' },
  ai: { state: 'WARN', used: 17, cap: 20, remaining: 3, message: '17 of 20 automatic document reads used this month.' },
};

describe('plan and usage screen (US-00.13)', () => {
  it('shows a Free workspace at its limit, with the reason', () => {
    expect(planHeadline(free)).toBe('Free plan · February 2027');
    const [g, a] = usageRows(free);
    expect(g).toEqual({ label: 'Gigs this month', value: '5 of 5', fill: 1, tone: 'over', note: 'The Free plan allows 5 gigs a month and you have added 5.' });
    expect(a).toMatchObject({ value: '17 of 20', tone: 'warn', fill: 0.85 });
  });

  it('shows a paid plan with no gig limit', () => {
    const [g, a] = usageRows({ ...free, plan: 'SOLO_PRO', planLabel: 'Solo Pro', gigs: { allowed: true, used: 12, limit: null, message: null }, ai: { state: 'OK', used: 3, cap: 150, remaining: 147, message: null } });
    expect(g).toEqual({ label: 'Gigs this month', value: '12 added, no limit', fill: 0, tone: 'ok', note: null });
    expect(a).toMatchObject({ value: '3 of 150', tone: 'ok' });
  });

  it('warns from 80% of the gig limit and never divides by zero', () => {
    expect(usageRows({ ...free, gigs: { allowed: true, used: 4, limit: 5, message: null } })[0]).toMatchObject({ tone: 'warn', fill: 0.8 });
    expect(usageRows({ ...free, ai: { state: 'OK', used: 0, cap: 0, remaining: 0, message: null } })[1]!.fill).toBe(0);
  });

  it('tells a Free workspace the truth about upgrading, and a paid one nothing extra', () => {
    expect(planFooter(free)).toEqual(['Always free: Crew, Guest promoter, Accountant (read-only).', 'To add more than the monthly limit, ask us to move this workspace to Solo Pro. Payments inside the app are not available yet.']);
    expect(planFooter({ ...free, plan: 'SOLO_PRO' })).toHaveLength(1);
    expect(monthName('2026-12')).toBe('December 2026');
  });
});
