import { addDays, daysBetween } from './dates.js';

/** Pure helpers behind the home tiles, the cash-flow view and the schedule-load warning (EP-11). */

/** Change from `prev` to `cur`, in percent with one decimal. `null` when there is nothing to compare against. */
export function pctChange(cur: number, prev: number): number | null {
  if (prev === 0) return cur === 0 ? 0 : null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

/** Monday of the week that holds `date` (YYYY-MM-DD). */
export function weekStart(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}

export interface InflowItem {
  date: string;
  paise: number;
}
export interface Week {
  start: string;
  inflowPaise: number;
  trough: boolean;
}

/** Projected inflow per week for `weeks` weeks from `from`, with the weeks below the threshold marked as troughs (US-11.03 AC-3). */
export function weeklyInflow(items: readonly InflowItem[], from: string, weeks: number, thresholdPaise: number): Week[] {
  const first = weekStart(from);
  const out: Week[] = [];
  for (let i = 0; i < weeks; i++) {
    const start = addDays(first, i * 7);
    const end = addDays(start, 6);
    const inflowPaise = items.filter((x) => x.date >= start && x.date <= end).reduce((a, x) => a + x.paise, 0);
    out.push({ start, inflowPaise, trough: inflowPaise < thresholdPaise });
  }
  return out;
}

export interface LoadSpan {
  from: string;
  to: string;
  days: number;
}

/** Runs of more than `maxRun` consecutive show days with no rest day (US-11.05). */
export function loadSpans(showDays: readonly string[], maxRun = 5): LoadSpan[] {
  const days = [...new Set(showDays)].sort();
  const spans: LoadSpan[] = [];
  let start = 0;
  for (let i = 1; i <= days.length; i++) {
    const broken = i === days.length || daysBetween(days[i - 1]!, days[i]!) !== 1;
    if (broken) {
      const n = i - start;
      if (n > maxRun) spans.push({ from: days[start]!, to: days[i - 1]!, days: n });
      start = i;
    }
  }
  return spans;
}

export const DEFAULT_SLOW_PAYER_DAYS = 45;

/** The advance prompt for a client who pays slowly (US-11.04). */
export function advancePrompt(avgDaysToPay: number | null, thresholdDays = DEFAULT_SLOW_PAYER_DAYS): { show: boolean; text: string | null } {
  if (avgDaysToPay === null || avgDaysToPay <= thresholdDays) return { show: false, text: null };
  return { show: true, text: `This client usually pays in ${Math.round(avgDaysToPay)} days. Ask for a 50 to 100% advance before you hold the date.` };
}
