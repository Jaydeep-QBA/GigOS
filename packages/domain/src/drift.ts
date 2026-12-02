/**
 * Show-day drift (US-04.09): a late soundcheck or an earlier act running over eats into the set before the curfew.
 * Pure: the API supplies the times and the delay on record.
 */

export type DelayKind = 'SOUNDCHECK_LATE' | 'EARLIER_ACT_LATE' | 'OTHER';

export const DELAY_LABEL: Record<DelayKind, string> = {
  SOUNDCHECK_LATE: 'Soundcheck started late',
  EARLIER_ACT_LATE: 'An earlier act is running late',
  OTHER: 'Running late',
};

export interface DriftInput {
  setStartAt: string | null;
  setEndAt: string | null;
  curfewAt: string | null;
  /** How far behind the schedule the show is right now, in minutes. The latest report replaces the one before. */
  delayMinutes: number;
  /** Time the band needs after the last note before the curfew (stage clear, sound off). Default 5. */
  wrapBufferMinutes?: number;
  /** A set shorter than this is not worth playing; the plan says so instead. Default 20. */
  minSetMinutes?: number;
}

export interface DriftOption { startAt: string; endAt: string; lengthMinutes: number; cutMinutes: number }

export interface DriftPlan {
  delayMinutes: number;
  planned: { startAt: string; endAt: string; lengthMinutes: number } | null;
  /** Play the full set from the new start. */
  keepLength: (DriftOption & { overrunMinutes: number }) | null;
  /** The longest set that still finishes before the curfew and the wrap-up buffer. */
  shortened: DriftOption | null;
  /** Minutes left between the end of the set and the curfew if nothing is changed (negative: past it). */
  bufferMinutes: number | null;
  recommended: 'ON_TIME' | 'KEEP_LENGTH' | 'SHORTEN' | 'TOO_LATE' | 'UNKNOWN';
  /** When the band has to start winding up, for the countdown cues. */
  wrapUpAt: string | null;
  message: string;
}

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

export function driftPlan(i: DriftInput): DriftPlan {
  const buffer = i.wrapBufferMinutes ?? 5;
  const minSet = i.minSetMinutes ?? 20;
  const s = i.setStartAt ? Date.parse(i.setStartAt) : NaN;
  const e = i.setEndAt ? Date.parse(i.setEndAt) : NaN;
  const c = i.curfewAt ? Date.parse(i.curfewAt) : NaN;
  const delay = Math.max(0, Math.round(i.delayMinutes));
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) {
    return { delayMinutes: delay, planned: null, keepLength: null, shortened: null, bufferMinutes: null, recommended: 'UNKNOWN', wrapUpAt: null, message: 'Set the set start and end times first, so the delay can be worked out.' };
  }
  const len = Math.round((e - s) / MIN);
  const planned = { startAt: iso(s), endAt: iso(e), lengthMinutes: len };
  const newStart = s + delay * MIN;
  const keepEnd = newStart + len * MIN;
  if (Number.isNaN(c)) {
    return { delayMinutes: delay, planned, keepLength: { startAt: iso(newStart), endAt: iso(keepEnd), lengthMinutes: len, cutMinutes: 0, overrunMinutes: 0 }, shortened: null, bufferMinutes: null, recommended: delay ? 'KEEP_LENGTH' : 'ON_TIME', wrapUpAt: iso(keepEnd), message: delay ? `The set moves ${delay} minutes later. There is no curfew on this gig to check against.` : 'On time.' };
  }
  const latestEnd = c - buffer * MIN;
  const overrun = Math.max(0, Math.round((keepEnd - latestEnd) / MIN));
  const bufferMinutes = Math.round((c - keepEnd) / MIN);
  const keep = { startAt: iso(newStart), endAt: iso(keepEnd), lengthMinutes: len, cutMinutes: 0, overrunMinutes: overrun };
  if (!delay && !overrun) return { delayMinutes: 0, planned, keepLength: keep, shortened: null, bufferMinutes, recommended: 'ON_TIME', wrapUpAt: iso(keepEnd), message: `On time. ${bufferMinutes} minutes between the end of the set and the curfew.` };
  if (!overrun) return { delayMinutes: delay, planned, keepLength: keep, shortened: null, bufferMinutes, recommended: 'KEEP_LENGTH', wrapUpAt: iso(keepEnd), message: `${delay} minutes behind, and the full set still fits: ${bufferMinutes} minutes to spare before the curfew.` };
  const shortLen = Math.floor((latestEnd - newStart) / MIN);
  if (shortLen < minSet) {
    return { delayMinutes: delay, planned, keepLength: keep, shortened: null, bufferMinutes, recommended: 'TOO_LATE', wrapUpAt: null, message: `${delay} minutes behind leaves ${Math.max(0, shortLen)} minutes before the curfew. That is not enough for a set: talk to the organiser now.` };
  }
  return {
    delayMinutes: delay, planned, keepLength: keep, bufferMinutes, recommended: 'SHORTEN', wrapUpAt: iso(latestEnd),
    shortened: { startAt: iso(newStart), endAt: iso(latestEnd), lengthMinutes: shortLen, cutMinutes: len - shortLen },
    message: `${delay} minutes behind. The full set would run ${overrun} minutes past the curfew. Play ${shortLen} minutes instead (${len - shortLen} fewer) to finish before it.`,
  };
}

export interface Cue { minutesBefore: 10 | 5 | 2; at: string; fired: boolean }
export const CUE_MINUTES = [10, 5, 2] as const;

/** Countdown cues before the wrap-up: 10, 5 and 2 minutes ahead. */
export function countdownCues(wrapUpAt: string | null, now: Date): { cues: Cue[]; next: Cue | null; minutesLeft: number | null } {
  if (!wrapUpAt) return { cues: [], next: null, minutesLeft: null };
  const w = Date.parse(wrapUpAt);
  const cues = CUE_MINUTES.map((m) => ({ minutesBefore: m, at: iso(w - m * MIN), fired: w - m * MIN <= now.getTime() }));
  return { cues, next: cues.find((c) => !c.fired) ?? null, minutesLeft: Math.ceil((w - now.getTime()) / MIN) };
}

/** The written schedule update that goes to artist management. */
export function scheduleUpdateText(title: string, plan: DriftPlan, fmt: (iso: string) => string): string {
  if (plan.recommended === 'UNKNOWN') return `${title}: schedule update. Times are not set yet.`;
  const head = `${title}: schedule update. Running ${plan.delayMinutes} minute${plan.delayMinutes === 1 ? '' : 's'} behind.`;
  if (plan.recommended === 'TOO_LATE') return `${head} The set may not fit before the curfew. Please call the stage manager.`;
  const opt = plan.recommended === 'SHORTEN' && plan.shortened ? plan.shortened : plan.keepLength;
  return opt ? `${head} New set: ${fmt(opt.startAt)} to ${fmt(opt.endAt)}${plan.recommended === 'SHORTEN' ? ` (${opt.cutMinutes} minutes shorter)` : ''}.` : head;
}
