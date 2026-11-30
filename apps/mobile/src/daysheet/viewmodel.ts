import { formatDateIN, formatINR, formatTimeIST } from '@stageledger/domain';
import type { CriticalField, DaySheet, Gig } from '../calendar/gigs-api';

/** Pure view-model for the Day Sheet (US-04.01, 04.04, 04.05, 04.06). Runs offline on whatever sheet was last synced. */

const TIME_FIELDS: ReadonlySet<CriticalField> = new Set(['LOAD_IN', 'SOUNDCHECK', 'SET_START', 'SET_END', 'CURFEW']);
const STATUS_WORDS: Record<string, string> = { CONFIRMED: 'Confirmed', CANCELLED: 'Cancelled', COMPLETED: 'Completed', FIRST_HOLD: '1st hold', SECOND_HOLD: '2nd hold', INQUIRY: 'Inquiry' };

const hhmm = (iso: string) => formatTimeIST(iso).replace(' IST', '');

/** A stored change value in the words a person reads: "16:15", "14 Dec 2026", "Cancelled". */
export function formatChangeValue(field: CriticalField, v: string | null): string {
  if (v === null || v === '') return '—';
  if (TIME_FIELDS.has(field)) return hhmm(v);
  if (field === 'DATE') return formatDateIN(v);
  if (field === 'STATUS') return STATUS_WORDS[v] ?? v;
  return v;
}

/** "Soundcheck 17:00 → 16:15" */
export function describeChange(p: DaySheet['pending'][number]): string {
  return `${p.label} ${formatChangeValue(p.field, p.was)} → ${formatChangeValue(p.field, p.now)}`;
}

export interface Row {
  time: string; // "16:15"
  label: string;
  detail?: string;
  kind: DaySheet['timeline'][number]['kind'];
  /** What the viewer last knew, when this row changed since they last acknowledged (CHANGED badge, US-04.05 AC-3). */
  was?: string;
}

export function rows(sheet: DaySheet): Row[] {
  const changed = new Map(sheet.pending.map((p) => [p.field, p]));
  return sheet.timeline.map((e) => {
    const p = e.field ? changed.get(e.field) : undefined;
    return { time: hhmm(e.at), label: e.label, detail: e.detail, kind: e.kind, was: p ? formatChangeValue(p.field, p.was) : undefined };
  });
}

/** "01h 30m" */
export function windowLabel(minutes: number): string {
  const sign = minutes < 0 ? '-' : '';
  const m = Math.abs(minutes);
  return `${sign}${String(Math.floor(m / 60)).padStart(2, '0')}h ${String(m % 60).padStart(2, '0')}m`;
}

export interface CurfewView {
  time: string | null;
  window: string | null;
  wrapUp: string | null;
  warning: string | null;
}

export function curfewView(sheet: DaySheet): CurfewView {
  const c = sheet.curfew;
  return {
    time: c.curfewAt ? formatTimeIST(c.curfewAt) : null,
    window: c.setWindowMinutes === null ? null : windowLabel(c.setWindowMinutes),
    wrapUp: c.wrapUpCueAt ? formatTimeIST(c.wrapUpCueAt) : null,
    warning: c.overruns ? 'The set is scheduled to run past the curfew' : null,
  };
}

/** Bandleader's acknowledgement counter: "4 / 5 acknowledged", and who is still outstanding. */
export function ackSummary(crew: NonNullable<DaySheet['crew']>): { done: number; total: number; label: string; waiting: string[] } {
  const done = crew.filter((c) => c.acknowledged).length;
  return {
    done,
    total: crew.length,
    label: `${done} / ${crew.length} acknowledged`,
    waiting: crew.filter((c) => !c.acknowledged).map((c) => c.name ?? 'Unknown'),
  };
}

/** Upcoming confirmed gigs (from yesterday on), soonest first — the choices on the Day Sheet tab. */
export function upcomingConfirmed(gigs: Gig[], today: string): Gig[] {
  const y = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return gigs.filter((g) => g.status === 'CONFIRMED' && g.eventDate >= y).sort((a, b) => (a.eventDate < b.eventDate ? -1 : a.eventDate > b.eventDate ? 1 : 0));
}

export function feeText(g: Gig): string | null {
  return g.grossFeePaise === null ? null : formatINR(g.grossFeePaise);
}

export function subtitle(g: Gig): string {
  return [formatDateIN(g.eventDate), g.venueName].filter(Boolean).join(' · ');
}
