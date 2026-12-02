import { describe, expect, it } from 'vitest';
import { istInstant, parseSlots, parseStops } from '../src/agency/form';
import type { AgencyReport, FestivalCheck, RosterAct, RouteCheck } from '../src/agency/types';
import { festivalLines, reportRow, reportTotals, rosterRow, routeLines } from '../src/agency/viewmodel';

describe('tour stop entry', () => {
  it('reads date, city, venue and an optional rupee fee', () => {
    const p = parseStops('2027-02-01 bom Blue Frog Rs 2,50,000\n\n2027-02-03 BLR');
    expect(p.error).toBeNull();
    expect(p.stops).toEqual([{ eventDate: '2027-02-01', cityIata: 'BOM', venueName: 'Blue Frog', feePaise: 25_000_000 }, { eventDate: '2027-02-03', cityIata: 'BLR' }]);
  });
  it('points at the bad line', () => {
    expect(parseStops('2027-02-01 BOM\nnext week Pune').error).toContain('Line 2');
    expect(parseStops('  ').error).toContain('at least one stop');
  });
});

describe('festival running order entry', () => {
  it('turns IST times into instants and carries a set past midnight into the next day', () => {
    const p = parseSlots('Main | Aarav | 15:00-16:00\nMain | Late Act | 23:00-00:30', '2027-03-06');
    expect(p.error).toBeNull();
    expect(p.slots[0]).toMatchObject({ startAt: '2027-03-06T09:30:00.000Z', endAt: '2027-03-06T10:30:00.000Z' });
    expect(p.slots[1]?.endAt).toBe('2027-03-06T19:00:00.000Z');
    expect(istInstant('2027-03-06', '25:00')).toBeNull();
    expect(parseSlots('Main | Aarav', '2027-03-06').error).toContain('Line 1');
  });
});

describe('agency wording', () => {
  const act: RosterAct = { actId: 'a', name: 'Aarav Band', gigsInConflict: 0, days: [{ date: '2027-02-10', state: 'BOOKED', gigs: [{ gigId: 'g', title: 'Wedding', status: 'CONFIRMED', eventDate: '2027-02-10', cityIata: 'BOM' }] }] };
  it('says whether an act is free on the chosen date', () => {
    expect(rosterRow(act, '2027-02-10')).toMatchObject({ tone: 'warn' });
    expect(rosterRow(act, '2027-02-11')).toMatchObject({ tone: 'ok' });
    expect(rosterRow(act, '2027-02-11').lines[0]).toContain('Free');
    expect(rosterRow({ ...act, gigsInConflict: 2 }, null).lines.at(-1)).toContain('2 gigs clash');
  });
  it('explains a route that is too tight', () => {
    const c: RouteCheck = { ok: false, conflicts: [], legs: [{ fromId: 'a', toId: 'b', fromCity: 'BOM', toCity: 'BLR', gapMinutes: 150, requiredMinutes: 270, shortfallMinutes: 120, ok: false }] };
    expect(routeLines(c)[0]).toBe('BOM to BLR: only 2h 30m between shows, needs 4h 30m (short by 2h)');
    expect(routeLines({ ok: true, conflicts: [], legs: [] })[0]).toContain('two or more stops');
  });
  it('lists curfew trims and clashes in plain words', () => {
    const c: FestivalCheck = {
      ok: false,
      trimByStage: [{ stage: 'Main', minutes: 25 }],
      slots: [
        { id: 'x', stage: 'Main', act: 'Closer', startAt: '2027-03-06T17:30:00Z', endAt: '2027-03-06T18:15:00Z', shiftMinutes: 40, newStartAt: '2027-03-06T18:10:00Z', newEndAt: '2027-03-06T18:55:00Z', issues: [{ kind: 'CURFEW_BREACH', overByMinutes: 25 }] },
      ],
    };
    const v = festivalLines(c);
    expect(v.rows[0]?.issues[0]).toBe('Runs 25m past the curfew');
    expect(v.rows[0]?.line).toContain('moved 40m later');
    expect(v.trim[0]).toBe('Main: cut 25m from the running order to finish at the curfew');
  });
  it('summarises the report', () => {
    const r: AgencyReport = { from: '2027-02-01', to: '2027-02-28', unassignedGigs: 1, acts: [{ actId: 'a', name: 'Aarav Band', gigs: 2, grossPaise: 15_000_000, commissionPaise: 1_000_000, payoutOwedPaise: 3_000_000, payoutPaidPaise: 1_000_000 }], totals: { gigs: 2, grossPaise: 15_000_000, commissionPaise: 1_000_000, payoutOwedPaise: 3_000_000, payoutPaidPaise: 1_000_000, payoutOutstandingPaise: 2_000_000 } };
    expect(reportRow(r.acts[0]!).lines[2]).toContain('to pay');
    expect(reportTotals(r).at(-1)).toContain('1 gig is not assigned');
  });
});
