export interface PlanSummary {
  plan: 'FREE' | 'SOLO_PRO' | 'ADMIN_SEAT';
  planLabel: string;
  gigs: { allowed: boolean; used: number; limit: number | null; message: string | null };
  ai: { state: 'OK' | 'WARN' | 'OVER'; used: number; cap: number; remaining: number; message: string | null };
  freeSeats: string[];
  /** YYYY-MM, the IST month these counts are for. */
  period: string;
}

export interface UsageRow { label: string; value: string; fill: number; tone: 'ok' | 'warn' | 'over'; note: string | null }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (period: string): string => `${MONTHS[Number(period.slice(5, 7)) - 1] ?? ''} ${period.slice(0, 4)}`.trim();

/** The two things a plan limits, as rows a person can read at a glance. `fill` is 0 to 1 for the bar. */
export function usageRows(p: PlanSummary): UsageRow[] {
  const g = p.gigs;
  const gigRow: UsageRow = g.limit === null
    ? { label: 'Gigs this month', value: `${g.used} added, no limit`, fill: 0, tone: 'ok', note: null }
    : { label: 'Gigs this month', value: `${g.used} of ${g.limit}`, fill: Math.min(1, g.used / g.limit), tone: !g.allowed ? 'over' : g.used / g.limit >= 0.8 ? 'warn' : 'ok', note: g.message };
  const a = p.ai;
  const aiRow: UsageRow = { label: 'Automatic document reads', value: `${a.used} of ${a.cap}`, fill: Math.min(1, a.cap ? a.used / a.cap : 0), tone: a.state === 'OVER' ? 'over' : a.state === 'WARN' ? 'warn' : 'ok', note: a.message };
  return [gigRow, aiRow];
}

export function planHeadline(p: PlanSummary): string {
  return `${p.planLabel} plan · ${monthName(p.period)}`;
}

/** Free seats are always free, so say so. A Free workspace is told how to get more, without a button that does not exist yet. */
export function planFooter(p: PlanSummary): string[] {
  const out = [`Always free: ${p.freeSeats.join(', ')}.`];
  if (p.plan === 'FREE') out.push('To add more than the monthly limit, ask us to move this workspace to Solo Pro. Payments inside the app are not available yet.');
  return out;
}
