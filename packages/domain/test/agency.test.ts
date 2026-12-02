import { describe, expect, it } from 'vitest';
import { agencyTotals, checkRoute, dayState, festivalCheck, freeActsOn, rosterDays, type FestivalSlot, type RosterGig } from '../src/index.js';

const rg = (date: string, status: RosterGig['status'], id = date + status): RosterGig => ({ gigId: id, title: id, status, eventDate: date, cityIata: 'BOM' });

describe('roster', () => {
  it('books a date for confirmed gigs, holds it for holds, ignores inquiries and cancellations', () => {
    expect(dayState([rg('2027-01-10', 'CONFIRMED'), rg('2027-01-10', 'FIRST_HOLD')])).toBe('BOOKED');
    expect(dayState([rg('2027-01-10', 'SECOND_HOLD')])).toBe('HELD');
    expect(dayState([rg('2027-01-10', 'INQUIRY')])).toBe('FREE');
    const days = rosterDays([rg('2027-01-11', 'FIRST_HOLD'), rg('2027-01-10', 'CONFIRMED'), rg('2027-01-12', 'CANCELLED')]);
    expect(days.map((d) => [d.date, d.state])).toEqual([['2027-01-10', 'BOOKED'], ['2027-01-11', 'HELD']]);
  });

  it('lists the acts that are free on a date', () => {
    const acts = [{ actId: 'a', days: rosterDays([rg('2027-01-10', 'CONFIRMED')]) }, { actId: 'b', days: rosterDays([rg('2027-01-10', 'FIRST_HOLD')]) }, { actId: 'c', days: [] }];
    expect(freeActsOn('2027-01-10', acts)).toEqual(['c']);
    expect(freeActsOn('2027-01-11', acts)).toEqual(['a', 'b', 'c']);
  });
});

describe('tour routing', () => {
  it('passes a sensible run and fails a same-day Mumbai to Bengaluru hop', () => {
    const ok = checkRoute('act', [
      { id: 's1', eventDate: '2027-02-01', cityIata: 'BOM' },
      { id: 's2', eventDate: '2027-02-03', cityIata: 'BLR' },
    ]);
    expect(ok.ok).toBe(true);
    expect(ok.legs[0]).toMatchObject({ fromCity: 'BOM', toCity: 'BLR', requiredMinutes: 270, shortfallMinutes: 0 });

    const bad = checkRoute('act', [
      { id: 's1', eventDate: '2027-02-01', cityIata: 'BOM', setEndAt: '2027-02-01T11:30:00Z' }, // 17:00 IST
      { id: 's2', eventDate: '2027-02-01', cityIata: 'BLR', loadInAt: '2027-02-01T14:00:00Z' }, // 19:30 IST
    ]);
    expect(bad.ok).toBe(false);
    expect(bad.legs[0]).toMatchObject({ gapMinutes: 150, requiredMinutes: 270, shortfallMinutes: 120, ok: false });
    expect(bad.conflicts[0]?.type).toBe('IMPOSSIBLE_TRANSIT');
  });

  it('sorts stops by date and flags a clash with a gig the act already has', () => {
    const r = checkRoute(
      'act',
      [{ id: 's2', eventDate: '2027-02-05', cityIata: 'DEL' }, { id: 's1', eventDate: '2027-02-04', cityIata: 'DEL' }],
      [{ id: 'booked', personId: 'whoever', kind: 'GIG', status: 'CONFIRMED', city: 'GOI', start: '2027-02-05T06:30:00Z', end: '2027-02-05T10:30:00Z' }],
    );
    expect(r.legs.map((l) => l.fromId)).toEqual(['s1']);
    expect(r.ok).toBe(false);
    expect(r.conflicts.every((c) => [c.a.id, c.b.id].includes('s2'))).toBe(true);
  });
});

describe('festival curfew interlocking', () => {
  const rules = { curfewAt: '2027-03-06T18:30:00Z', changeoverMinutes: 15, actTravelMinutes: 30 }; // curfew midnight IST
  const t = (hhmm: string) => `2027-03-06T${hhmm}:00Z`;
  const slots: FestivalSlot[] = [
    { id: 'a1', stage: 'Main', act: 'Aarav', startAt: t('15:00'), endAt: t('16:00') },
    { id: 'a2', stage: 'Main', act: 'Beats', startAt: t('16:15'), endAt: t('17:15') },
    { id: 'a3', stage: 'Main', act: 'Closer', startAt: t('17:30'), endAt: t('18:15') },
    { id: 'b1', stage: 'Side', act: 'Beats', startAt: t('17:45'), endAt: t('18:15') },
  ];

  it('is clean as published', () => {
    const c = festivalCheck(slots, rules);
    expect(c.ok).toBe(true);
    expect(c.trimByStage).toEqual([]);
  });

  it('pushes later sets on the same stage and breaches the shared curfew', () => {
    const c = festivalCheck(slots, rules, { slotId: 'a1', minutes: 40 });
    const by = Object.fromEntries(c.slots.map((s) => [s.id, s]));
    expect(by['a2']).toMatchObject({ shiftMinutes: 40, newStartAt: '2027-03-06T16:55:00.000Z' });
    expect(by['a3']?.shiftMinutes).toBe(40);
    expect(by['a3']?.issues).toEqual([{ kind: 'CURFEW_BREACH', overByMinutes: 25 }]);
    expect(c.trimByStage).toEqual([{ stage: 'Main', minutes: 25 }]);
    expect(c.ok).toBe(false);
  });

  it('catches an act that has to be on two stages at once', () => {
    const c = festivalCheck(slots, rules, { slotId: 'a1', minutes: 40 });
    const clash = c.slots.find((s) => s.id === 'b1')?.issues.find((i) => i.kind === 'ACT_CLASH');
    expect(clash).toBeDefined();
    // Beats now finish on Main at 17:55 and start on Side at 17:45: 10 minutes overlap plus 30 minutes to cross the site.
    expect(clash).toMatchObject({ shortfallMinutes: 40, otherSlotId: 'a2' });
  });

  it('does not rewrite a short changeover that was already in the published order', () => {
    const tight: FestivalSlot[] = [
      { id: 'x', stage: 'Main', act: 'X', startAt: t('15:00'), endAt: t('16:00') },
      { id: 'y', stage: 'Main', act: 'Y', startAt: t('16:05'), endAt: t('17:00') },
    ];
    const c = festivalCheck(tight, rules);
    expect(c.slots[1]?.issues).toEqual([{ kind: 'CHANGEOVER_SHORT', shortfallMinutes: 10, afterSlotId: 'x' }]);
    expect(c.slots[1]?.shiftMinutes).toBe(0);
  });
});

describe('agency totals', () => {
  it('adds up the acts and never reports a negative outstanding amount', () => {
    const t = agencyTotals([
      { actId: 'a', name: 'A', gigs: 2, grossPaise: 100, commissionPaise: 10, payoutOwedPaise: 50, payoutPaidPaise: 20 },
      { actId: 'b', name: 'B', gigs: 1, grossPaise: 40, commissionPaise: 4, payoutOwedPaise: 10, payoutPaidPaise: 10 },
    ]);
    expect(t).toEqual({ gigs: 3, grossPaise: 140, commissionPaise: 14, payoutOwedPaise: 60, payoutPaidPaise: 30, payoutOutstandingPaise: 30 });
  });
});
