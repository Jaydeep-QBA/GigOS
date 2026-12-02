import { describe, expect, it } from 'vitest';
import type { SubEvent, SubSlot } from '../src/subs/types';
import { eventLine, offerWord, slotHeadline } from '../src/subs/viewmodel';

const slot = (o: Partial<SubSlot> = {}): SubSlot => ({
  slotId: 's', gigId: 'g', roleLabel: 'Guitar', mode: 'AUTO', status: 'OPEN', timerMinutes: 60, payoutPaise: 800000, onboarding: null, filledBy: null, suggestShotgun: false,
  offers: [{ offerId: 'o1', subName: 'Karan', step: 1, status: 'PENDING', sentAt: '2027-02-10T08:00:00.000Z', expiresAt: '2027-02-10T09:00:00.000Z', respondedAt: null }, { offerId: 'o2', subName: 'Dev', step: 2, status: 'QUEUED', sentAt: null, expiresAt: null, respondedAt: null }],
  events: [], ...o,
});

describe('sub cascade wording', () => {
  it('says who is being asked and when they must answer', () => {
    const h = slotHeadline(slot());
    expect(h.title).toBe('Asking Karan for Guitar');
    expect(h.detail[0]).toMatch(/^Answer due by /);
    expect(slotHeadline(slot({ mode: 'SHOTGUN', offers: slot().offers.map((o) => ({ ...o, status: 'PENDING' as const })) })).title).toBe('Asked 2 subs for Guitar at once');
  });

  it('reports a filled slot, a registered sub or one who still has to join', () => {
    expect(slotHeadline(slot({ status: 'FILLED', filledBy: 'Tara', onboarding: 'ADDED' }))).toMatchObject({ title: 'Guitar filled by Tara', tone: 'ok' });
    expect(slotHeadline(slot({ status: 'FILLED', filledBy: 'Karan', onboarding: 'INVITED' })).detail[0]).toContain('add them to the lineup once they join');
  });

  it('suggests Shotgun when Auto-Book runs out', () => {
    const h = slotHeadline(slot({ status: 'EXHAUSTED', suggestShotgun: true }));
    expect(h.tone).toBe('bad');
    expect(h.detail).toEqual(['Try Shotgun to ask everyone at once.']);
    expect(slotHeadline(slot({ status: 'EXHAUSTED', mode: 'SHOTGUN' })).detail).toEqual([]);
    expect(slotHeadline(slot({ status: 'CANCELLED' })).title).toBe('Guitar call cancelled');
  });

  it('words the feed and each answer', () => {
    const e: SubEvent = { seq: 1, at: '2027-02-10T08:00:00.000Z', kind: 'TIMEOUT', subName: 'Dev', detail: 'No answer in time' };
    expect(eventLine(e)).toContain('No answer: Dev. No answer in time');
    expect(eventLine({ ...e, kind: 'LATE_ACCEPT', subName: null, detail: null })).toContain('Too late');
    expect(offerWord('ACCEPTED')).toBe('Said yes');
    expect(offerWord('QUEUED')).toBe('Waiting their turn');
  });
});
