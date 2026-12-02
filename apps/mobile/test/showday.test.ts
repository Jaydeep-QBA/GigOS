import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DriftState, Incident } from '../src/showday/types';
import { fromB64, keyFromRecoveryCode, newKey, open, recoveryCode, seal, textBytes, bytesText, toB64, type VaultDeps } from '../src/showday/vault';
import { countdownText, cueNotifications, delayLine, incidentRow, stageHeadline } from '../src/showday/viewmodel';

const deps: VaultDeps = { randomBytes: (n) => new Uint8Array(randomBytes(n)), sha256Hex: (b) => createHash('sha256').update(b).digest('hex') };

describe('incident vault', () => {
  it('seals a note so the server cannot read it, and opens it again with the same key', async () => {
    const key = newKey(deps);
    const plain = 'He locked the green room door and kept my guitar';
    const sealed = await seal(key, textBytes(plain), deps);
    expect(Buffer.from(sealed.cipher).toString('utf8')).not.toContain('guitar');
    expect(sealed.plainSha256).toBe(createHash('sha256').update(plain).digest('hex'));
    expect(sealed.cipherSha256).toBe(createHash('sha256').update(sealed.cipher).digest('hex'));
    expect(sealed.cipher.length).toBe(textBytes(plain).length + 16); // the tag
    expect(bytesText(open(key, sealed.nonceB64, sealed.cipher))).toBe(plain);
  });

  it('refuses a wrong key, a changed byte and gives each entry a new nonce', async () => {
    const key = newKey(deps);
    const a = await seal(key, textBytes('same'), deps);
    const b = await seal(key, textBytes('same'), deps);
    expect(a.nonceB64).not.toBe(b.nonceB64);
    expect(() => open(newKey(deps), a.nonceB64, a.cipher)).toThrow();
    const bent = a.cipher.slice();
    bent[0] = bent[0]! ^ 1;
    expect(() => open(key, a.nonceB64, bent)).toThrow();
  });

  it('turns the key into a code to write down and back', () => {
    const key = newKey(deps);
    const code = recoveryCode(key);
    expect(code).toMatch(/^([0-9a-f]{4}-){15}[0-9a-f]{4}$/);
    expect(Array.from(keyFromRecoveryCode(code)!)).toEqual(Array.from(key));
    expect(Array.from(keyFromRecoveryCode(code.toUpperCase().replace(/-/g, ' '))!)).toEqual(Array.from(key));
    expect(keyFromRecoveryCode('abcd-1234')).toBeNull();
  });

  it('round-trips base64, including bytes the url-safe form changes', () => {
    const b = new Uint8Array([251, 255, 62, 63, 0, 1]);
    expect(Array.from(fromB64(toB64(b)))).toEqual(Array.from(b));
    expect(Array.from(fromB64(toB64(b).replace(/\+/g, '-').replace(/\//g, '_')))).toEqual(Array.from(b));
  });
});

const plan = (o: Partial<DriftState['plan']>): DriftState['plan'] => ({ recommended: 'ON_TIME', delayMinutes: 0, bufferMinutes: 30, wrapUpAt: '2027-02-20T16:55:00.000Z', message: '', keepLength: null, shortened: null, ...o });
const state = (p: DriftState['plan'], cues: DriftState['cues'] = []): DriftState => ({ gigId: 'g', title: 'Pune show', canManage: true, plan: p, delays: [], cues, nextCue: null, minutesLeft: null, update: '' });

describe('stage view wording', () => {
  it('reads out what to do', () => {
    expect(stageHeadline(state(plan({}))).title).toBe('On time');
    const sh = stageHeadline(state(plan({ recommended: 'SHORTEN', delayMinutes: 45, shortened: { startAt: '2027-02-20T15:45:00.000Z', endAt: '2027-02-20T16:55:00.000Z', lengthMinutes: 70, cutMinutes: 20 } })));
    expect(sh).toMatchObject({ title: 'Shorten the set', tone: 'warn' });
    expect(sh.detail[0]).toBe('Running 45 minutes behind.');
    expect(sh.detail[1]).toContain('Play 70 minutes');
    expect(stageHeadline(state(plan({ recommended: 'TOO_LATE', message: 'No time left' }))).tone).toBe('bad');
    expect(stageHeadline(state(plan({ recommended: 'UNKNOWN', message: 'Set times first' }))).title).toBe('Set times missing');
  });

  it('formats the countdown', () => {
    expect(countdownText(null)).toBe('');
    expect(countdownText(0)).toBe('Time to wrap up');
    expect(countdownText(8)).toBe('8 min to wrap-up');
    expect(countdownText(75)).toBe('1 h 15 min to wrap-up');
  });

  it('schedules only the cues still ahead', () => {
    const cues = [{ minutesBefore: 10, at: '2027-02-20T16:45:00.000Z', fired: true }, { minutesBefore: 5, at: '2027-02-20T16:50:00.000Z', fired: false }, { minutesBefore: 2, at: '2027-02-20T16:53:00.000Z', fired: false }];
    const n = cueNotifications('Pune show', cues, new Date('2027-02-20T16:47:00.000Z'));
    expect(n.map((x) => x.title)).toEqual(['5 minutes left', '2 minutes left']);
    expect(n[0]!.body).toContain('Pune show');
    expect(cueNotifications('x', cues, new Date('2027-02-20T17:00:00.000Z'))).toEqual([]);
  });

  it('describes the delay log and an incident row', () => {
    expect(delayLine({ seq: 1, kind: 'OTHER', delayMinutes: 20, actualAt: null, note: 'Opener over', recordedAt: '2027-02-20T14:00:00.000Z', recordedBy: null })).toContain('20 min late (Opener over)');
    const i: Incident = { incidentId: 'i', kind: 'TEXT', gigId: null, nonceB64: 'n', cipherSha256: 'c'.repeat(64), plainSha256: 'abcdef012345' + '0'.repeat(52), sizeBytes: 40, capturedAt: null, receivedAt: '2027-02-20T14:00:00.000Z' };
    const r = incidentRow(i);
    expect(r.title).toMatch(/^Note, /);
    expect(r.sub).toContain('Fingerprint abcdef012345');
  });
});

import { clock, fitsEntry, MAX_ENTRY_BYTES, MAX_VOICE_SECONDS, recordingLabel } from '../src/showday/viewmodel';

describe('voice notes and photos in the incident log', () => {
  it('keeps every sealed entry under what the server accepts', () => {
    expect(fitsEntry(0)).toBe(false);
    expect(fitsEntry(MAX_ENTRY_BYTES)).toBe(true);
    expect(fitsEntry(MAX_ENTRY_BYTES + 1)).toBe(false);
  });
  it('shows a recording clock and stops at four minutes', () => {
    expect(clock(7)).toBe('0:07');
    expect(clock(205.9)).toBe('3:25');
    expect(MAX_VOICE_SECONDS).toBe(240);
    expect(recordingLabel(7, true)).toBe('Recording 0:07 of 4:00. Tap to stop.');
    expect(recordingLabel(0, false)).toBe('Record a voice note');
  });
});
