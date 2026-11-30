import { formatINR, formatTimeIST, holdCountdown, parseDmyForCalendar } from './util';
import type { Conflict, Gig, GigStatus } from './gigs-api';

/** Pure view-model helpers for the calendar (US-03.01). No React, so they run in plain unit tests. */

export const STATUS_LABEL: Record<GigStatus, string> = {
  INQUIRY: 'Inquiry',
  FIRST_HOLD: '1st hold',
  SECOND_HOLD: '2nd hold',
  CONFIRMED: 'Confirmed',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

export type StatusFilter = 'ALL' | 'HOLDS' | 'CONFIRMED';

export function matchesFilter(g: Gig, f: StatusFilter): boolean {
  if (g.status === 'CANCELLED') return false;
  if (f === 'HOLDS') return g.status === 'FIRST_HOLD' || g.status === 'SECOND_HOLD' || g.status === 'INQUIRY';
  if (f === 'CONFIRMED') return g.status === 'CONFIRMED' || g.status === 'COMPLETED';
  return true;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Sat, 12 Dec 2026" from YYYY-MM-DD. */
export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]}, ${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export interface DaySection {
  date: string;
  label: string;
  gigs: Gig[];
}

export function groupByDate(gigs: Gig[], filter: StatusFilter = 'ALL'): DaySection[] {
  const by = new Map<string, Gig[]>();
  for (const g of gigs.filter((x) => matchesFilter(x, filter))) {
    const list = by.get(g.eventDate) ?? [];
    list.push(g);
    by.set(g.eventDate, list);
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, list]) => ({ date, label: dayLabel(date), gigs: list.sort((a, b) => rank(a.status) - rank(b.status)) }));
}

const rank = (s: GigStatus) => ({ CONFIRMED: 0, FIRST_HOLD: 1, SECOND_HOLD: 2, INQUIRY: 3, COMPLETED: 4, CANCELLED: 5 })[s];

/** "Soundcheck 19:30 · Set 21:30 · Curfew 23:00" — only the times that are known. */
export function timeLine(g: Gig): string {
  const parts: string[] = [];
  if (g.loadInAt) parts.push(`Load-in ${formatTimeIST(g.loadInAt).replace(' IST', '')}`);
  if (g.soundcheckAt) parts.push(`Soundcheck ${formatTimeIST(g.soundcheckAt).replace(' IST', '')}`);
  if (g.setStartAt) parts.push(`Set ${formatTimeIST(g.setStartAt).replace(' IST', '')}`);
  if (g.curfewAt) parts.push(`Curfew ${formatTimeIST(g.curfewAt).replace(' IST', '')}`);
  return parts.join(' · ');
}

export function holdLabel(g: Gig, now: Date): string | null {
  if (!g.holdExpiresAt || (g.status !== 'FIRST_HOLD' && g.status !== 'SECOND_HOLD')) return null;
  return holdCountdown(g.holdExpiresAt, now).label;
}

export function feeLabel(g: Gig): string | null {
  return g.grossFeePaise === null ? null : formatINR(g.grossFeePaise);
}

/** gig id → short reasons, so a card can show "Clash" without the screen re-deriving anything. */
export function conflictIndex(conflicts: Conflict[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const c of conflicts) {
    const text = describeConflict(c);
    for (const id of [c.a.id, c.b.id]) m.set(id, [...(m.get(id) ?? []), text]);
  }
  return m;
}

const hm = (min: number) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;

export function describeConflict(c: Conflict): string {
  const names = `${c.a.title ?? 'Commitment'} and ${c.b.title ?? 'Commitment'}`;
  if (c.type === 'IMPOSSIBLE_TRANSIT' && c.requiredMinutes !== undefined && c.gapMinutes !== undefined) {
    const from = c.a.city && c.b.city ? `${c.a.city} → ${c.b.city}: ` : '';
    return `${from}needs ${hm(c.requiredMinutes)} between them, only ${hm(c.gapMinutes)} — ${names}`;
  }
  return `Overlap: ${names}`;
}

/** Calendar window shown by default: a week back to ~3 months ahead. */
export function defaultRange(today: string): { from: string; to: string } {
  const add = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  return { from: add(today, -7), to: add(today, 90) };
}

export { parseDmyForCalendar };
