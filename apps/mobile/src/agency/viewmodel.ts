import { formatDateIN, formatINR, formatTimeIST } from '@stageledger/domain';
import type { ActReport, AgencyReport, FestivalCheck, RosterAct, RouteCheck, SlotIssue, SlotResult, Tour } from './types';

const hm = (min: number) => {
  const h = Math.floor(Math.abs(min) / 60);
  const m = Math.abs(min) % 60;
  return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
};

export const STATE_WORDS = { FREE: 'Free', HELD: 'On hold', BOOKED: 'Booked' } as const;

/** One line per act for the roster: what is on in the range, and whether the act is free on a chosen date. */
export function rosterRow(a: RosterAct, on: string | null): { title: string; lines: string[]; tone: 'ok' | 'warn' | 'plain' } {
  const booked = a.days.filter((d) => d.state === 'BOOKED').length;
  const held = a.days.filter((d) => d.state === 'HELD').length;
  const lines = [`${booked} booked, ${held} on hold`];
  let tone: 'ok' | 'warn' | 'plain' = 'plain';
  if (on) {
    const day = a.days.find((d) => d.date === on);
    const state = day?.state ?? 'FREE';
    lines.unshift(`${formatDateIN(on)}: ${STATE_WORDS[state]}${day?.gigs[0] ? `, ${day.gigs[0].title}` : ''}`);
    tone = state === 'FREE' ? 'ok' : 'warn';
  }
  if (a.gigsInConflict) { lines.push(`${a.gigsInConflict} gig${a.gigsInConflict === 1 ? '' : 's'} clash with another`); tone = 'warn'; }
  return { title: a.name, lines, tone };
}

export function routeLines(c: RouteCheck): string[] {
  const out: string[] = [];
  for (const l of c.legs) {
    if (l.fromCity === l.toCity) out.push(l.ok ? `${l.fromCity} to ${l.toCity}: fine` : `${l.fromCity} twice with the second starting before the first ends`);
    else out.push(l.ok ? `${l.fromCity} to ${l.toCity}: ${hm(l.gapMinutes)} between shows, needs ${hm(l.requiredMinutes)}` : `${l.fromCity} to ${l.toCity}: only ${hm(l.gapMinutes)} between shows, needs ${hm(l.requiredMinutes)} (short by ${hm(l.shortfallMinutes)})`);
  }
  for (const k of c.conflicts) {
    const what = `${k.a.title ?? k.a.city ?? 'a show'} and ${k.b.title ?? k.b.city ?? 'a show'}`;
    out.push(k.type === 'HARD_OVERLAP' ? `Overlap: ${what}` : `Not enough travel time between ${what}${k.shortfallMinutes ? ` (short by ${hm(k.shortfallMinutes)})` : ''}`);
  }
  if (!out.length) out.push('Add two or more stops to check the route.');
  return out;
}

export function tourRow(t: Tour): { title: string; lines: string[]; held: boolean } {
  const held = t.stops.filter((s) => s.gigId).length;
  return {
    title: `${t.name}, ${t.actName}`,
    lines: [
      `${t.stops.length} stop${t.stops.length === 1 ? '' : 's'}: ${t.stops.map((s) => `${formatDateIN(s.eventDate)} ${s.cityIata}`).join(', ')}`,
      held === t.stops.length && held > 0 ? 'Holds placed for every stop' : held ? `${held} of ${t.stops.length} holds placed` : 'No holds placed yet',
    ],
    held: held === t.stops.length && held > 0,
  };
}

export function slotIssueLine(i: SlotIssue, byId: Map<string, SlotResult>): string {
  if (i.kind === 'CURFEW_BREACH') return `Runs ${hm(i.overByMinutes)} past the curfew`;
  if (i.kind === 'CHANGEOVER_SHORT') return `Only a short changeover after ${byId.get(i.afterSlotId)?.act ?? 'the set before'} (short by ${hm(i.shortfallMinutes)})`;
  return `${byId.get(i.otherSlotId)?.act ?? 'This act'} is on another stage and needs ${hm(i.shortfallMinutes)} more to get there`;
}

export function festivalLines(c: FestivalCheck): { header: string; rows: { stage: string; line: string; issues: string[] }[]; trim: string[] } {
  const byId = new Map(c.slots.map((s) => [s.id, s]));
  return {
    header: c.ok ? 'Everything fits inside the curfew and the changeovers.' : 'This running order does not hold together.',
    rows: c.slots.map((s) => ({
      stage: s.stage,
      line: `${formatTimeIST(s.newStartAt)} to ${formatTimeIST(s.newEndAt)}  ${s.act}${s.shiftMinutes ? ` (moved ${hm(s.shiftMinutes)} later)` : ''}`,
      issues: s.issues.map((i) => slotIssueLine(i, byId)),
    })),
    trim: c.trimByStage.map((t) => `${t.stage}: cut ${hm(t.minutes)} from the running order to finish at the curfew`),
  };
}

export function reportRow(a: ActReport): { title: string; lines: string[] } {
  return {
    title: a.name,
    lines: [
      `${a.gigs} gig${a.gigs === 1 ? '' : 's'}, ${formatINR(a.grossPaise)} in fees`,
      `Commission ${formatINR(a.commissionPaise)}`,
      `Payouts: ${formatINR(a.payoutPaidPaise)} paid of ${formatINR(a.payoutOwedPaise)}${a.payoutOwedPaise > a.payoutPaidPaise ? `, ${formatINR(a.payoutOwedPaise - a.payoutPaidPaise)} still to pay` : ''}`,
    ],
  };
}

export function reportTotals(r: AgencyReport): string[] {
  const t = r.totals;
  const out = [`${t.gigs} gigs, ${formatINR(t.grossPaise)} in fees`, `Commission ${formatINR(t.commissionPaise)}`, `Payouts still to pay: ${formatINR(t.payoutOutstandingPaise)}`];
  if (r.unassignedGigs) out.push(`${r.unassignedGigs} gig${r.unassignedGigs === 1 ? ' is' : 's are'} not assigned to an act`);
  return out;
}
