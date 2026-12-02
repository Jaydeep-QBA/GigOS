/**
 * Plan tiers and usage limits (US-00.13). Crew, guest promoter and accountant seats are always free, so they have no plan.
 * How a workspace pays for a plan is not specified (OQ-15): the plan is set by billing, never by the workspace itself.
 */
export type Plan = 'FREE' | 'SOLO_PRO' | 'ADMIN_SEAT';
export const PLANS: readonly Plan[] = ['FREE', 'SOLO_PRO', 'ADMIN_SEAT'];
export const PLAN_LABEL: Record<Plan, string> = { FREE: 'Free', SOLO_PRO: 'Solo Pro', ADMIN_SEAT: 'Admin Seat' };

export interface Entitlements {
  /** Gigs that can be created in a calendar month, or null for no limit. */
  gigsPerMonth: number | null;
  /** Documents the AI reads each month before the rest wait for a person (a soft cap: they are still stored). */
  aiDocsPerMonth: number;
}

/** The defaults. The AI cap is configurable per deployment; the Free-tier AI cap is a placeholder, as the FRD only sets a gig limit for Free. */
export function entitlements(plan: Plan, o: { aiDocCap?: number; freeAiDocCap?: number } = {}): Entitlements {
  if (plan === 'FREE') return { gigsPerMonth: 5, aiDocsPerMonth: o.freeAiDocCap ?? 20 };
  return { gigsPerMonth: null, aiDocsPerMonth: o.aiDocCap ?? 150 };
}

export interface GigLimit { allowed: boolean; used: number; limit: number | null; message: string | null }
export function gigLimit(plan: Plan, createdThisMonth: number, o: Parameters<typeof entitlements>[1] = {}): GigLimit {
  const limit = entitlements(plan, o).gigsPerMonth;
  if (limit === null || createdThisMonth < limit) return { allowed: true, used: createdThisMonth, limit, message: null };
  return {
    allowed: false, used: createdThisMonth, limit,
    message: `The ${PLAN_LABEL[plan]} plan allows ${limit} gigs a month and you have added ${createdThisMonth}. Upgrade to add more. Nothing you typed is lost.`,
  };
}

export type AiState = 'OK' | 'WARN' | 'OVER';
export interface AiQuota { state: AiState; used: number; cap: number; remaining: number; message: string | null }
/** Warn from 80% of the cap. Over the cap, new documents are still hashed and stored but wait for a person to read them. */
export function aiQuota(plan: Plan, used: number, o: Parameters<typeof entitlements>[1] = {}): AiQuota {
  const cap = entitlements(plan, o).aiDocsPerMonth;
  const remaining = Math.max(0, cap - used);
  if (used >= cap) return { state: 'OVER', used, cap, remaining: 0, message: `You have used all ${cap} automatic document reads this month. New documents are saved safely and wait for you to read them, until next month or an upgrade.` };
  if (used * 5 >= cap * 4) return { state: 'WARN', used, cap, remaining, message: `${used} of ${cap} automatic document reads used this month.` };
  return { state: 'OK', used, cap, remaining, message: null };
}
