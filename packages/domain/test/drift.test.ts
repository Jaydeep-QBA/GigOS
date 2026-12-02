import { describe, expect, it } from 'vitest';
import { countdownCues, driftPlan, locationShareText, mapsLink, scheduleUpdateText } from '../src/index.js';

const base = { setStartAt: '2027-02-20T15:00:00.000Z', setEndAt: '2027-02-20T16:30:00.000Z', curfewAt: '2027-02-20T17:00:00.000Z' }; // a 90 minute set, 30 minutes of room

describe('drift plan', () => {
  it('is fine on time', () => {
    const p = driftPlan({ ...base, delayMinutes: 0 });
    expect(p).toMatchObject({ recommended: 'ON_TIME', bufferMinutes: 30, wrapUpAt: base.setEndAt });
  });

  it('moves the set when the full length still fits', () => {
    const p = driftPlan({ ...base, delayMinutes: 20 });
    expect(p.recommended).toBe('KEEP_LENGTH');
    expect(p.keepLength).toMatchObject({ startAt: '2027-02-20T15:20:00.000Z', endAt: '2027-02-20T16:50:00.000Z', overrunMinutes: 0 });
    expect(p.bufferMinutes).toBe(10);
  });

  it('shortens the set to finish before the curfew and the wrap-up buffer', () => {
    const p = driftPlan({ ...base, delayMinutes: 45 });
    expect(p.recommended).toBe('SHORTEN');
    expect(p.keepLength?.overrunMinutes).toBe(20); // 15:45 + 90 = 17:15, curfew 17:00 less 5 buffer = 16:55
    expect(p.shortened).toMatchObject({ startAt: '2027-02-20T15:45:00.000Z', endAt: '2027-02-20T16:55:00.000Z', lengthMinutes: 70, cutMinutes: 20 });
    expect(p.wrapUpAt).toBe('2027-02-20T16:55:00.000Z');
    expect(p.message).toContain('Play 70 minutes');
  });

  it('says so when there is no set left to play', () => {
    const p = driftPlan({ ...base, delayMinutes: 100 });
    expect(p.recommended).toBe('TOO_LATE');
    expect(p.shortened).toBeNull();
    expect(p.wrapUpAt).toBeNull();
  });

  it('asks for set times first, and copes with no curfew', () => {
    expect(driftPlan({ setStartAt: null, setEndAt: null, curfewAt: null, delayMinutes: 10 }).recommended).toBe('UNKNOWN');
    expect(driftPlan({ ...base, curfewAt: null, delayMinutes: 10 }).recommended).toBe('KEEP_LENGTH');
    expect(driftPlan({ ...base, delayMinutes: -5 }).delayMinutes).toBe(0);
  });
  it('speaks in the first person when no name is given', () => {
    expect(locationShareText({ name: null, gigTitle: null, venue: null, lat: 18.5204, lng: 73.8567, at: new Date() })).toBe('I am sharing my location with you. Right now: https://maps.google.com/?q=18.520400,73.856700');
  });
});

describe('countdown cues', () => {
  it('fires at 10, 5 and 2 minutes before the wrap-up', () => {
    const wrap = '2027-02-20T16:55:00.000Z';
    const c = countdownCues(wrap, new Date('2027-02-20T16:47:00.000Z'));
    expect(c.cues.map((x) => [x.minutesBefore, x.at, x.fired])).toEqual([[10, '2027-02-20T16:45:00.000Z', true], [5, '2027-02-20T16:50:00.000Z', false], [2, '2027-02-20T16:53:00.000Z', false]]);
    expect(c.next?.minutesBefore).toBe(5);
    expect(c.minutesLeft).toBe(8);
    expect(countdownCues(null, new Date()).next).toBeNull();
    expect(countdownCues(wrap, new Date('2027-02-20T17:00:00.000Z')).next).toBeNull();
  });
});

describe('written update and safety text', () => {
  it('writes the schedule update for management', () => {
    const fmt = (i: string) => i.slice(11, 16);
    expect(scheduleUpdateText('Pune show', driftPlan({ ...base, delayMinutes: 45 }), fmt)).toBe('Pune show: schedule update. Running 45 minutes behind. New set: 15:45 to 16:55 (20 minutes shorter).');
    expect(scheduleUpdateText('Pune show', driftPlan({ ...base, delayMinutes: 100 }), fmt)).toContain('call the stage manager');
  });
  it('builds a map link and a message for the trusted contact', () => {
    expect(mapsLink(18.5204, 73.8567)).toBe('https://maps.google.com/?q=18.520400,73.856700');
    expect(locationShareText({ name: 'Meera', gigTitle: 'Pune show', venue: 'Pune Arena', lat: 18.5204, lng: 73.8567, at: new Date() })).toBe('Meera is sharing their location with you (Pune show at Pune Arena). Right now: https://maps.google.com/?q=18.520400,73.856700');
  });
});
