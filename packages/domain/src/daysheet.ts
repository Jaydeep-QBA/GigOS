import { formatDateIN, formatTimeIST } from './dates.js';
/**
 * Day Sheet building blocks (US-04.01, 04.04, 04.05). Pure, so the phone builds the same sheet offline that the
 * server would — no network needed to render it.
 */

export type EntryKind = 'TRAVEL' | 'LOGISTICS' | 'SHOW' | 'CURFEW';

/** Critical fields: a change to any of these is shown as a before → after diff and must be acknowledged (US-04.05). */
export const CRITICAL_FIELDS = ['LOAD_IN', 'SOUNDCHECK', 'SET_START', 'SET_END', 'CURFEW', 'VENUE', 'DATE', 'STATUS'] as const;
export type CriticalField = (typeof CRITICAL_FIELDS)[number];

export const FIELD_LABEL: Record<CriticalField, string> = {
  LOAD_IN: 'Load-in',
  SOUNDCHECK: 'Soundcheck',
  SET_START: 'Set start',
  SET_END: 'Set end',
  CURFEW: 'Curfew',
  VENUE: 'Venue',
  DATE: 'Date',
  STATUS: 'Status',
};

export interface TravelLegLite {
  mode: 'FLIGHT' | 'TRAIN' | 'HOTEL' | 'CAB';
  depAt?: string | null;
  arrAt?: string | null;
  carrierCode?: string | null;
  flightNumber?: string | null;
  pnr?: string | null;
  originIata?: string | null;
  destIata?: string | null;
  hotelName?: string | null;
  confirmationNo?: string | null;
}

export interface DaySheetGig {
  venueName?: string | null;
  loadInAt?: string | null;
  soundcheckAt?: string | null;
  setStartAt?: string | null;
  setEndAt?: string | null;
  curfewAt?: string | null;
}

export interface TimelineEntry {
  at: string;
  label: string;
  detail?: string;
  kind: EntryKind;
  /** The gig field this entry reflects, so a CHANGED badge can be attached to it. */
  field?: CriticalField;
}

export function buildTimeline(g: DaySheetGig, legs: readonly TravelLegLite[] = []): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const l of legs) {
    if (l.mode === 'FLIGHT' && l.depAt) {
      const route = l.originIata && l.destIata ? ` ${l.originIata} → ${l.destIata}` : '';
      const flight = l.carrierCode && l.flightNumber ? `${l.carrierCode}-${l.flightNumber}` : 'Flight';
      out.push({ at: l.depAt, label: `${flight}${route}`, detail: l.pnr ? `PNR ${l.pnr}` : undefined, kind: 'TRAVEL' });
    } else if (l.mode === 'TRAIN' && l.depAt) {
      out.push({ at: l.depAt, label: `Train${l.originIata && l.destIata ? ` ${l.originIata} → ${l.destIata}` : ''}`, detail: l.pnr ? `PNR ${l.pnr}` : undefined, kind: 'TRAVEL' });
    } else if (l.mode === 'HOTEL') {
      if (l.depAt) out.push({ at: l.depAt, label: `Hotel check-in${l.hotelName ? ` — ${l.hotelName}` : ''}`, detail: l.confirmationNo ? `Conf ${l.confirmationNo}` : undefined, kind: 'TRAVEL' });
      if (l.arrAt) out.push({ at: l.arrAt, label: 'Hotel check-out', kind: 'TRAVEL' });
    } else if (l.mode === 'CAB' && l.depAt) {
      out.push({ at: l.depAt, label: 'Transfer', kind: 'TRAVEL' });
    }
  }
  if (g.loadInAt) out.push({ at: g.loadInAt, label: 'Load-in', detail: g.venueName ?? undefined, kind: 'LOGISTICS', field: 'LOAD_IN' });
  if (g.soundcheckAt) out.push({ at: g.soundcheckAt, label: 'Soundcheck', kind: 'LOGISTICS', field: 'SOUNDCHECK' });
  if (g.setStartAt) out.push({ at: g.setStartAt, label: 'Set start', kind: 'SHOW', field: 'SET_START' });
  if (g.setEndAt) out.push({ at: g.setEndAt, label: 'Set end', kind: 'SHOW', field: 'SET_END' });
  if (g.curfewAt) out.push({ at: g.curfewAt, label: 'Hard curfew', detail: 'Power down', kind: 'CURFEW', field: 'CURFEW' });
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export interface CurfewMeter {
  curfewAt: string | null;
  /** Minutes from set start to curfew, when both are known. */
  setWindowMinutes: number | null;
  /** 15 minutes before the set is due to end (US-04.04 AC-1: hard wrap-up cue). */
  wrapUpCueAt: string | null;
  /** The set is scheduled to run past the curfew — a red warning, and a blocker for confirmed gigs. */
  overruns: boolean;
}

export function curfewMeter(g: Pick<DaySheetGig, 'setStartAt' | 'setEndAt' | 'curfewAt'>): CurfewMeter {
  const ms = (s?: string | null) => (s ? Date.parse(s) : NaN);
  const curfew = ms(g.curfewAt);
  const start = ms(g.setStartAt);
  const end = ms(g.setEndAt);
  return {
    curfewAt: g.curfewAt ?? null,
    setWindowMinutes: !Number.isNaN(curfew) && !Number.isNaN(start) ? Math.round((curfew - start) / 60_000) : null,
    wrapUpCueAt: !Number.isNaN(end) ? new Date(end - 15 * 60_000).toISOString() : null,
    overruns: !Number.isNaN(curfew) && !Number.isNaN(end) && end > curfew,
  };
}

export interface FieldChange {
  version: number;
  field: CriticalField;
  oldValue: string | null;
  newValue: string | null;
}

/** Changes the viewer has not yet acknowledged: those with a version above their last acknowledged version. */
export function pendingChanges<T extends { version: number }>(changes: readonly T[], lastAckedVersion: number): T[] {
  return changes.filter((c) => c.version > lastAckedVersion);
}

/** Latest value per field among pending changes, so the sheet shows one badge per field even after several edits. */
export function changedFields<T extends { field: string; version: number; oldValue: string | null }>(pending: readonly T[]): Map<string, { was: string | null }> {
  const out = new Map<string, { was: string | null }>();
  // Oldest change per field gives the value the viewer last knew; newest value is on the sheet itself.
  for (const c of [...pending].sort((a, b) => a.version - b.version)) if (!out.has(c.field)) out.set(c.field, { was: c.oldValue });
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Wording of changes — shared so the phone, the push notification and the WhatsApp message all say the same thing.
// ---------------------------------------------------------------------------------------------------------

const TIME_FIELDS: ReadonlySet<string> = new Set(['LOAD_IN', 'SOUNDCHECK', 'SET_START', 'SET_END', 'CURFEW']);
const STATUS_WORDS: Record<string, string> = { CONFIRMED: 'Confirmed', CANCELLED: 'Cancelled', COMPLETED: 'Completed', FIRST_HOLD: '1st hold', SECOND_HOLD: '2nd hold', INQUIRY: 'Inquiry' };

/** A stored change value in the words a person reads: "16:15", "14 Dec 2026", "Cancelled". */
export function formatChangeValue(field: CriticalField, v: string | null): string {
  if (v === null || v === '') return '—';
  if (TIME_FIELDS.has(field)) return formatTimeIST(v).replace(' IST', '');
  if (field === 'DATE') return formatDateIN(v);
  if (field === 'STATUS') return STATUS_WORDS[v] ?? v;
  return v;
}

/** "Soundcheck 17:00 → 16:15" */
export function describeChange(p: { field: CriticalField; label?: string; was: string | null; now: string | null }): string {
  return `${p.label ?? FIELD_LABEL[p.field]} ${formatChangeValue(p.field, p.was)} → ${formatChangeValue(p.field, p.now)}`;
}

/**
 * Should the bandleader phone this person? Yes when the latest change is still unacknowledged after 30 minutes —
 * or after 15 minutes once the show is within 6 hours (US-04.06 AC-4; values are assumptions, OQ-17).
 */
export function needsCall(i: { acknowledged: boolean; latestChangeAt: string | null; eventStartAt: string | null; now: Date }): boolean {
  if (i.acknowledged || !i.latestChangeAt) return false;
  const soon = i.eventStartAt !== null && Date.parse(i.eventStartAt) - i.now.getTime() <= 6 * 3_600_000;
  const waitMs = (soon ? 15 : 30) * 60_000;
  return i.now.getTime() - Date.parse(i.latestChangeAt) >= waitMs;
}
