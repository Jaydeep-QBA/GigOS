import { describeChange, formatChangeValue, formatDateIN, formatINR, formatTimeIST } from '@stageledger/domain';
import type { ChannelStatus, DaySheet, Gig } from '../calendar/gigs-api';

/** Pure view-model for the Day Sheet (US-04.01, 04.04, 04.05, 04.06). Runs offline on whatever sheet was last synced. */

// Wording lives in the shared domain package so the app, the push notification and the WhatsApp message always agree.
export { describeChange, formatChangeValue };

const hhmm = (iso: string) => formatTimeIST(iso).replace(' IST', '');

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
export function ackSummary(crew: { name: string | null; acknowledged: boolean }[]): { done: number; total: number; label: string; waiting: string[] } {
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

const WHY: Record<string, string> = { NO_DEVICE: 'no app on a phone', NO_PHONE: 'no number', ALREADY_ACKED: 'already read', SUPERSEDED: 'replaced by a newer alert' };

/** "sent" / "sending…" / "failed: HTTP 503" / "not sent (no app on a phone)" */
export function channelText(c: ChannelStatus | undefined): string {
  if (!c) return 'not queued';
  if (c.status === 'SENT') return 'sent';
  if (c.status === 'PENDING') return 'sending…';
  if (c.status === 'FAILED') return `failed${c.reason ? `: ${c.reason}` : ''}`;
  return `not sent${c.reason ? ` (${WHY[c.reason] ?? c.reason.toLowerCase()})` : ''}`;
}

export interface CrewRow {
  name: string;
  role: string;
  state: 'ACKNOWLEDGED' | 'WAITING' | 'CALL';
  stateLabel: string;
  alerts: string;
}

/** One line per crew member for the bandleader: have they read it, how did our alerts go, and should I phone them. */
export function crewRows(crew: NonNullable<DaySheet['crew']>): CrewRow[] {
  return crew.map((c) => {
    const state = c.acknowledged ? 'ACKNOWLEDGED' : c.needsCall ? 'CALL' : 'WAITING';
    return {
      name: c.name ?? 'Unknown',
      role: c.role,
      state,
      stateLabel: state === 'ACKNOWLEDGED' ? '✓ Read' : state === 'CALL' ? 'Call now' : 'Waiting',
      alerts: `Push ${channelText(c.alerts.PUSH)} · WhatsApp ${channelText(c.alerts.WHATSAPP)}`,
    };
  });
}
