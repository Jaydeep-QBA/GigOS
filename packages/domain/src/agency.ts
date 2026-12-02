/**
 * Agency suite (US-11.07): roster availability across acts, tour routing with transit buffers, and multi-stage festival
 * curfew interlocking. All pure; the API supplies the rows.
 */
import {
  detectConflicts, gigWindow, transitMinutes, DEFAULT_TRANSIT_BUFFERS,
  type Commitment, type Conflict, type GigStatus, type TransitBuffers,
} from './schedule.js';

// ---- roster ---------------------------------------------------------------------------------------------------

export type DayState = 'FREE' | 'HELD' | 'BOOKED';

export interface RosterGig { gigId: string; title: string; status: GigStatus; eventDate: string; cityIata: string | null }
export interface RosterDay { date: string; state: DayState; gigs: RosterGig[] }

/** A date is booked when any confirmed or completed gig is on it, held when only holds are, otherwise free. Inquiries and cancellations do not block. */
export function dayState(gigs: readonly RosterGig[]): DayState {
  if (gigs.some((g) => g.status === 'CONFIRMED' || g.status === 'COMPLETED')) return 'BOOKED';
  if (gigs.some((g) => g.status === 'FIRST_HOLD' || g.status === 'SECOND_HOLD')) return 'HELD';
  return 'FREE';
}

/** Only the dates that have something on them; the caller treats every other date in the range as free. */
export function rosterDays(gigs: readonly RosterGig[]): RosterDay[] {
  const by = new Map<string, RosterGig[]>();
  for (const g of gigs) {
    if (g.status === 'CANCELLED') continue;
    const list = by.get(g.eventDate) ?? [];
    list.push(g);
    by.set(g.eventDate, list);
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, list]) => ({ date, state: dayState(list), gigs: list }))
    .filter((d) => d.state !== 'FREE' || d.gigs.length > 0);
}

/** Acts that are completely free on a date, for "who can play on the 14th?". */
export function freeActsOn(date: string, acts: readonly { actId: string; days: readonly RosterDay[] }[]): string[] {
  return acts.filter((a) => (a.days.find((d) => d.date === date)?.state ?? 'FREE') === 'FREE').map((a) => a.actId);
}

// ---- tour routing ---------------------------------------------------------------------------------------------

export interface TourStop {
  id: string;
  eventDate: string;
  cityIata: string;
  loadInAt?: string | null;
  setStartAt?: string | null;
  setEndAt?: string | null;
}

export interface RouteLeg {
  fromId: string;
  toId: string;
  fromCity: string;
  toCity: string;
  gapMinutes: number;
  requiredMinutes: number;
  shortfallMinutes: number;
  ok: boolean;
}

export interface RouteCheck {
  legs: RouteLeg[];
  /** Hard overlaps and impossible transits that involve at least one stop of this tour (including against the act's other gigs). */
  conflicts: Conflict[];
  ok: boolean;
}

const stopCommitment = (actId: string, s: TourStop): Commitment => ({
  id: s.id,
  personId: actId,
  kind: 'GIG',
  status: 'FIRST_HOLD',
  city: s.cityIata,
  title: s.cityIata,
  ...gigWindow({ eventDate: s.eventDate, loadInAt: s.loadInAt ?? null, setStartAt: s.setStartAt ?? null, setEndAt: s.setEndAt ?? null }),
});

/**
 * Checks a planned run of dates against transit buffers (US-03.07) and against what the act already has booked.
 * `existing` are the act's other gigs as commitments with personId = the act.
 */
export function checkRoute(actId: string, stops: readonly TourStop[], existing: readonly Commitment[] = [], buffers: TransitBuffers = DEFAULT_TRANSIT_BUFFERS): RouteCheck {
  const ordered = [...stops].sort((a, b) => (a.eventDate === b.eventDate ? 0 : a.eventDate < b.eventDate ? -1 : 1));
  const commits = ordered.map((s) => stopCommitment(actId, s));
  const legs: RouteLeg[] = [];
  for (let i = 0; i + 1 < commits.length; i++) {
    const a = commits[i] as Commitment;
    const b = commits[i + 1] as Commitment;
    const gap = Math.round((Date.parse(b.start) - Date.parse(a.end)) / 60_000);
    const required = transitMinutes(a.city ?? '', b.city ?? '', buffers);
    const same = a.city === b.city;
    const shortfall = same ? Math.max(0, -gap) : Math.max(0, required - gap);
    legs.push({ fromId: a.id, toId: b.id, fromCity: a.city ?? '', toCity: b.city ?? '', gapMinutes: gap, requiredMinutes: same ? 0 : required, shortfallMinutes: shortfall, ok: shortfall === 0 });
  }
  const ids = new Set(stops.map((s) => s.id));
  const others = existing.filter((e) => !ids.has(e.id)).map((e) => ({ ...e, personId: actId }));
  const conflicts = detectConflicts([...commits, ...others], buffers).filter((c) => ids.has(c.a.id) || ids.has(c.b.id));
  return { legs, conflicts, ok: legs.every((l) => l.ok) && conflicts.length === 0 };
}

// ---- festival curfew interlocking -----------------------------------------------------------------------------

export interface FestivalSlot { id: string; stage: string; act: string; startAt: string; endAt: string }
export interface FestivalRules {
  /** The one curfew every stage shares. */
  curfewAt: string;
  /** Minimum minutes between two sets on the same stage. */
  changeoverMinutes: number;
  /** Minimum minutes an act needs to get from one stage to another when it plays both. */
  actTravelMinutes: number;
}

export type SlotIssue =
  | { kind: 'CURFEW_BREACH'; overByMinutes: number }
  | { kind: 'CHANGEOVER_SHORT'; shortfallMinutes: number; afterSlotId: string }
  | { kind: 'ACT_CLASH'; shortfallMinutes: number; otherSlotId: string };

export interface SlotResult extends FestivalSlot {
  /** How far the slot has moved from its published time (minutes), through the slip or the knock-on push. */
  shiftMinutes: number;
  newStartAt: string;
  newEndAt: string;
  issues: SlotIssue[];
}

export interface FestivalCheck {
  slots: SlotResult[];
  ok: boolean;
  /** Per stage, the minutes that would have to come out of the running order to finish at the curfew. */
  trimByStage: { stage: string; minutes: number }[];
}

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Applies a delay to one slot (`slip`, null for none), pushes the later sets on that stage only as far as the changeover
 * requires, then checks every stage against the shared curfew and any act that plays on two stages against its travel time.
 */
export function festivalCheck(slots: readonly FestivalSlot[], rules: FestivalRules, slip: { slotId: string; minutes: number } | null = null): FestivalCheck {
  const curfew = Date.parse(rules.curfewAt);
  const byStage = new Map<string, FestivalSlot[]>();
  for (const s of slots) {
    const list = byStage.get(s.stage) ?? [];
    list.push(s);
    byStage.set(s.stage, list);
  }
  const out: SlotResult[] = [];
  for (const list of byStage.values()) {
    const sorted = [...list].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
    let prev: SlotResult | null = null;
    for (const s of sorted) {
      const delay = slip && slip.slotId === s.id ? slip.minutes : 0;
      const dur = Date.parse(s.endAt) - Date.parse(s.startAt);
      let start = Date.parse(s.startAt) + delay * MIN;
      const issues: SlotIssue[] = [];
      if (prev) {
        const minStart = Date.parse(prev.newEndAt) + rules.changeoverMinutes * MIN;
        if (start < minStart) {
          if (prev.shiftMinutes > 0) start = minStart; // a late set pushes the next one, but never earlier than it was published
          else issues.push({ kind: 'CHANGEOVER_SHORT', shortfallMinutes: Math.round((minStart - start) / MIN), afterSlotId: prev.id });
        }
      }
      const end = start + dur;
      const r: SlotResult = { ...s, shiftMinutes: Math.round((start - Date.parse(s.startAt)) / MIN), newStartAt: iso(start), newEndAt: iso(end), issues };
      if (end > curfew) issues.push({ kind: 'CURFEW_BREACH', overByMinutes: Math.round((end - curfew) / MIN) });
      out.push(r);
      prev = r;
    }
  }
  // An act on two stages needs time to cross the site.
  const byAct = new Map<string, SlotResult[]>();
  for (const r of out) {
    const key = r.act.trim().toLowerCase();
    byAct.set(key, [...(byAct.get(key) ?? []), r]);
  }
  for (const list of byAct.values()) {
    const sorted = [...list].sort((a, b) => Date.parse(a.newStartAt) - Date.parse(b.newStartAt));
    for (let i = 0; i + 1 < sorted.length; i++) {
      const a = sorted[i] as SlotResult;
      const b = sorted[i + 1] as SlotResult;
      if (a.stage === b.stage) continue;
      const gap = Math.round((Date.parse(b.newStartAt) - Date.parse(a.newEndAt)) / MIN);
      if (gap < rules.actTravelMinutes) {
        const shortfallMinutes = rules.actTravelMinutes - gap;
        a.issues.push({ kind: 'ACT_CLASH', shortfallMinutes, otherSlotId: b.id });
        b.issues.push({ kind: 'ACT_CLASH', shortfallMinutes, otherSlotId: a.id });
      }
    }
  }
  out.sort((x, y) => (x.stage === y.stage ? Date.parse(x.newStartAt) - Date.parse(y.newStartAt) : x.stage < y.stage ? -1 : 1));
  const trim = new Map<string, number>();
  for (const r of out) for (const i of r.issues) if (i.kind === 'CURFEW_BREACH') trim.set(r.stage, Math.max(trim.get(r.stage) ?? 0, i.overByMinutes));
  return { slots: out, ok: out.every((r) => r.issues.length === 0), trimByStage: [...trim.entries()].map(([stage, minutes]) => ({ stage, minutes })) };
}

// ---- agency reporting -----------------------------------------------------------------------------------------

export interface ActReport {
  actId: string;
  name: string;
  gigs: number;
  grossPaise: number;
  commissionPaise: number;
  payoutOwedPaise: number;
  payoutPaidPaise: number;
}

export interface AgencyTotals { gigs: number; grossPaise: number; commissionPaise: number; payoutOwedPaise: number; payoutPaidPaise: number; payoutOutstandingPaise: number }

export function agencyTotals(rows: readonly ActReport[]): AgencyTotals {
  const t = rows.reduce(
    (a, r) => ({ gigs: a.gigs + r.gigs, grossPaise: a.grossPaise + r.grossPaise, commissionPaise: a.commissionPaise + r.commissionPaise, payoutOwedPaise: a.payoutOwedPaise + r.payoutOwedPaise, payoutPaidPaise: a.payoutPaidPaise + r.payoutPaidPaise }),
    { gigs: 0, grossPaise: 0, commissionPaise: 0, payoutOwedPaise: 0, payoutPaidPaise: 0 },
  );
  return { ...t, payoutOutstandingPaise: Math.max(0, t.payoutOwedPaise - t.payoutPaidPaise) };
}
