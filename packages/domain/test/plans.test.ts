import { describe, expect, it } from 'vitest';
import { aiQuota, entitlements, gigLimit } from '../src/index.js';

describe('plan limits (US-00.13)', () => {
  it('lets a Free workspace add five gigs a month and stops the sixth with an upgrade message', () => {
    expect(gigLimit('FREE', 4)).toEqual({ allowed: true, used: 4, limit: 5, message: null });
    const g = gigLimit('FREE', 5);
    expect(g.allowed).toBe(false);
    expect(g.message).toContain('allows 5 gigs a month');
    expect(g.message).toContain('Nothing you typed is lost');
  });

  it('puts no gig limit on the paid plans', () => {
    expect(gigLimit('SOLO_PRO', 400).allowed).toBe(true);
    expect(entitlements('ADMIN_SEAT').gigsPerMonth).toBeNull();
  });

  it('warns at 80% of the AI cap and reports over it', () => {
    expect(aiQuota('SOLO_PRO', 100)).toMatchObject({ state: 'OK', cap: 150, remaining: 50, message: null });
    expect(aiQuota('SOLO_PRO', 120)).toMatchObject({ state: 'WARN', remaining: 30 });
    const over = aiQuota('SOLO_PRO', 150);
    expect(over).toMatchObject({ state: 'OVER', remaining: 0 });
    expect(over.message).toContain('wait for you to read them');
  });

  it('takes the cap from configuration', () => {
    expect(aiQuota('SOLO_PRO', 9, { aiDocCap: 10 }).state).toBe('WARN');
    expect(aiQuota('FREE', 24, { freeAiDocCap: 30 }).state).toBe('WARN');
    expect(aiQuota('FREE', 0).cap).toBe(20);
  });
});
