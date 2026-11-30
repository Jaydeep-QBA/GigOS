import { describe, expect, it } from 'vitest';
import { ensurePushRegistration, gigIdFromNotification, removePushRegistration, type Permission, type PushDeps } from '../src/notify/register';
import { channelText, crewRows } from '../src/daysheet/viewmodel';

function deps(over: Partial<PushDeps> & { permission?: Permission; afterRequest?: Permission } = {}) {
  const calls: string[] = [];
  const saved: (string | null)[] = [];
  let permission: Permission = over.permission ?? 'undetermined';
  const d: PushDeps = {
    getPermission: async () => permission,
    requestPermission: async () => ((calls.push('request'), (permission = over.afterRequest ?? 'granted'))),
    getToken: async () => 'ExponentPushToken[abc]',
    platform: 'android',
    register: async (t, p) => void calls.push(`register ${t} ${p}`),
    saveToken: async (t) => void saved.push(t),
    ...over,
  };
  return { d, calls, saved };
}

describe('push registration', () => {
  it('asks once, then registers the token with the server and remembers it', async () => {
    const { d, calls, saved } = deps();
    expect(await ensurePushRegistration(d)).toBe('registered');
    expect(calls).toEqual(['request', 'register ExponentPushToken[abc] android']);
    expect(saved).toEqual(['ExponentPushToken[abc]']);
  });
  it('does not ask again once already granted, and re-registers every time (the server may have moved the token)', async () => {
    const { d, calls } = deps({ permission: 'granted' });
    await ensurePushRegistration(d);
    await ensurePushRegistration(d);
    expect(calls.filter((c) => c === 'request')).toHaveLength(0);
    expect(calls.filter((c) => c.startsWith('register'))).toHaveLength(2);
  });
  it('respects a refusal: no token fetch, no server call, no nagging', async () => {
    for (const permission of ['denied', 'undetermined'] as const) {
      const { d, calls } = deps({ permission, afterRequest: 'denied' });
      expect(await ensurePushRegistration(d)).toBe('denied');
      expect(calls.some((c) => c.startsWith('register'))).toBe(false);
    }
    const again = deps({ permission: 'denied' });
    await ensurePushRegistration(again.d);
    expect(again.calls).not.toContain('request'); // a previously denied permission is not re-requested
  });
  it('reports unavailable when there is no token (emulator, or no EAS project yet) and failed when the server is unreachable', async () => {
    expect(await ensurePushRegistration(deps({ permission: 'granted', getToken: async () => null }).d)).toBe('unavailable');
    expect(await ensurePushRegistration(deps({ permission: 'granted', getToken: async () => { throw new Error('no FCM'); } }).d)).toBe('unavailable');
    const failing = deps({ permission: 'granted', register: async () => { throw new Error('offline'); } });
    expect(await ensurePushRegistration(failing.d)).toBe('failed');
    expect(failing.saved).toEqual([]); // not remembered, so the next launch retries
  });
  it('sign-out removes the token and forgets it, even if the server call fails', async () => {
    const log: string[] = [];
    await removePushRegistration({ loadToken: async () => 'T', unregister: async (t) => void log.push(`del ${t}`), saveToken: async (t) => void log.push(`save ${t}`) });
    expect(log).toEqual(['del T', 'save null']);
    const log2: string[] = [];
    await expect(removePushRegistration({ loadToken: async () => 'T', unregister: async () => { throw new Error('offline'); }, saveToken: async (t) => void log2.push(`save ${t}`) })).rejects.toThrow();
    expect(log2).toEqual(['save null']);
    await removePushRegistration({ loadToken: async () => null, unregister: async () => { throw new Error('never'); }, saveToken: async () => {} });
  });
});

describe('tapping an alert', () => {
  it('opens the gig named in a GIG_CHANGE alert and ignores everything else', () => {
    expect(gigIdFromNotification({ type: 'GIG_CHANGE', gigId: 'abc' })).toBe('abc');
    expect(gigIdFromNotification({ type: 'OTHER', gigId: 'abc' })).toBeNull();
    expect(gigIdFromNotification({ type: 'GIG_CHANGE' })).toBeNull();
    expect(gigIdFromNotification({ type: 'GIG_CHANGE', gigId: '' })).toBeNull();
    expect(gigIdFromNotification(null)).toBeNull();
    expect(gigIdFromNotification('x')).toBeNull();
  });
});

describe('crew delivery for the bandleader (US-04.06 AC-3, AC-4)', () => {
  it('words each channel plainly', () => {
    expect(channelText({ status: 'SENT', reason: null })).toBe('sent');
    expect(channelText({ status: 'PENDING', reason: null })).toBe('sending…');
    expect(channelText({ status: 'FAILED', reason: '131026: Message undeliverable' })).toBe('failed: 131026: Message undeliverable');
    expect(channelText({ status: 'SKIPPED', reason: 'NO_DEVICE' })).toBe('not sent (no app on a phone)');
    expect(channelText(undefined)).toBe('not queued');
  });
  it('shows who has read it, who is waiting, and who to phone', () => {
    const rows = crewRows([
      { userId: '1', name: 'Rohan', role: 'FOH', acknowledged: true, needsCall: false, alerts: { PUSH: { status: 'SENT', reason: null }, WHATSAPP: { status: 'SENT', reason: null } } },
      { userId: '2', name: 'Arjun', role: 'Lead Guitar', acknowledged: false, needsCall: false, alerts: { PUSH: { status: 'SKIPPED', reason: 'NO_DEVICE' }, WHATSAPP: { status: 'SENT', reason: null } } },
      { userId: '3', name: null, role: 'Bass', acknowledged: false, needsCall: true, alerts: {} },
    ]);
    expect(rows.map((r) => [r.name, r.state, r.stateLabel])).toEqual([['Rohan', 'ACKNOWLEDGED', '✓ Read'], ['Arjun', 'WAITING', 'Waiting'], ['Unknown', 'CALL', 'Call now']]);
    expect(rows[1]!.alerts).toBe('Push not sent (no app on a phone) · WhatsApp sent');
  });
});
