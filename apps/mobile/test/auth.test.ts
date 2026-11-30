import { describe, expect, it } from 'vitest';
import { ApiError, createAuthApi } from '../src/auth/api';
import { SessionManager, type KeyValueStore, type SessionState } from '../src/auth/session';
import { errorMessage } from '../src/auth/strings';
import { canSubmitSignup, checkDob, indianMobileDigits, isValidOtp, parseDob, resendCountdown } from '../src/auth/validation';

describe('validation', () => {
  it.each([
    ['98200 01234', '9820001234'],
    ['+91 98200-01234', '9820001234'],
    ['09820001234', '9820001234'],
    ['919820001234', '9820001234'],
  ])('mobile %s', (i, o) => expect(indianMobileDigits(i)).toBe(o));
  it.each(['12345', '5820001234', '98200012', ''])('rejects mobile %s', (i) => expect(indianMobileDigits(i)).toBeNull());
  it('otp is exactly 6 digits', () => {
    expect(isValidOtp('123456')).toBe(true);
    expect(isValidOtp('12345')).toBe(false);
    expect(isValidOtp('12345a')).toBe(false);
  });
  it('parses Indian DD/MM/YYYY and rejects impossible dates', () => {
    expect(parseDob('14/05/1995')).toBe('1995-05-14');
    expect(parseDob('1-2-1990')).toBe('1990-02-01');
    expect(parseDob('29/02/2000')).toBe('2000-02-29');
    expect(parseDob('29/02/2001')).toBeNull();
    expect(parseDob('31/04/1990')).toBeNull();
    expect(parseDob('1995-05-14')).toBeNull(); // ISO is not what people type here
    expect(parseDob('14/13/1995')).toBeNull();
  });
  it('age gate with the correct boundary', () => {
    expect(checkDob('01/12/2008', '2026-12-01')).toEqual({ ok: true, iso: '2008-12-01' });
    expect(checkDob('02/12/2008', '2026-12-01')).toEqual({ ok: false, reason: 'UNDER_18' });
    expect(checkDob('02/12/2030', '2026-12-01')).toEqual({ ok: false, reason: 'FUTURE' });
    expect(checkDob('abc', '2026-12-01')).toEqual({ ok: false, reason: 'FORMAT' });
  });
  it('sign-up needs a valid adult DOB and core consent; optional consents do not matter', () => {
    const today = '2026-12-01';
    expect(canSubmitSignup({ dobInput: '01/01/1990', consents: {} }, today, ['CORE_ACCOUNT'])).toBe(false);
    expect(canSubmitSignup({ dobInput: '01/01/1990', consents: { CORE_ACCOUNT: true } }, today, ['CORE_ACCOUNT'])).toBe(true);
    expect(canSubmitSignup({ dobInput: '01/01/2015', consents: { CORE_ACCOUNT: true } }, today, ['CORE_ACCOUNT'])).toBe(false);
    expect(canSubmitSignup({ dobInput: '01/01/1990', consents: { CORE_ACCOUNT: false, INGESTION_AI: true } }, today, ['CORE_ACCOUNT'])).toBe(false);
  });
  it('resend countdown', () => {
    expect(resendCountdown(0, 10_000)).toBe(20);
    expect(resendCountdown(0, 31_000)).toBe(0);
  });
});

function fakeFetch(routes: Record<string, { status: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; init?: { method?: string; body?: string; headers?: Record<string, string> } }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
    calls.push({ url, init });
    const path = url.replace('http://api', '');
    const r = routes[`${init?.method ?? 'GET'} ${path}`];
    if (!r) throw new Error('offline');
    return { status: r.status, headers: { get: (n: string) => r.headers?.[n] ?? null }, json: async () => r.body };
  };
  return { f, calls };
}

describe('auth API client', () => {
  it('sends the phone and reads the channel', async () => {
    const { f, calls } = fakeFetch({ 'POST /auth/otp/request': { status: 202, body: { channel: 'SMS', expiresInSeconds: 300 } } });
    const api = createAuthApi('http://api', f);
    expect(await api.requestOtp('9820001234')).toEqual({ channel: 'SMS', expiresInSeconds: 300 });
    expect(JSON.parse(calls[0]!.init!.body!)).toEqual({ phone: '9820001234' });
  });
  it('maps server errors and Retry-After to ApiError', async () => {
    const { f } = fakeFetch({ 'POST /auth/otp/request': { status: 429, body: { error: 'RATE_LIMITED' }, headers: { 'retry-after': '120' } } });
    await expect(createAuthApi('http://api', f).requestOtp('x')).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 120 });
  });
  it('reports NETWORK when the request cannot be made', async () => {
    await expect(createAuthApi('http://api', fakeFetch({}).f).requestOtp('x')).rejects.toMatchObject({ code: 'NETWORK' });
  });
  it('translates every error code into English and Hindi', () => {
    for (const lang of ['en', 'hi'] as const) {
      expect(errorMessage('AGE_GATE', lang)).toBeTruthy();
      expect(errorMessage('UNKNOWN', lang)).toBeTruthy();
    }
    expect(errorMessage('INVALID', 'hi')).toMatch(/[ऀ-ॿ]/);
  });
});

class MemStore implements KeyValueStore {
  m = new Map<string, string>();
  async get(k: string) { return this.m.get(k) ?? null; }
  async set(k: string, v: string) { this.m.set(k, v); }
  async remove(k: string) { this.m.delete(k); }
}
const tokens = { accessToken: 'A2', refreshToken: 'R2', expiresInSeconds: 900 };

describe('session (stay signed in across launches)', () => {
  it('starts signed out with nothing stored', async () => {
    const s = new SessionManager(new MemStore(), { refresh: async () => tokens });
    await s.restore();
    expect(s.current.status).toBe('signedOut');
  });
  it('persists only the refresh token and restores by refreshing', async () => {
    const store = new MemStore();
    const a = new SessionManager(store, { refresh: async () => tokens });
    await a.accept({ accessToken: 'A1', refreshToken: 'R1', expiresInSeconds: 900 });
    expect([...store.m.values()].join()).not.toContain('A1'); // access token never written to disk
    expect([...store.m.values()].join()).toContain('R1');
    let used = '';
    const b = new SessionManager(store, { refresh: async (r) => ((used = r), tokens) });
    await b.restore();
    expect(used).toBe('R1');
    expect(b.current).toEqual({ status: 'signedIn', accessToken: 'A2' });
    expect(JSON.parse([...store.m.values()][0]!).refreshToken).toBe('R2'); // rotated token saved
  });
  it('signs out when the refresh token is rejected', async () => {
    const store = new MemStore();
    await new SessionManager(store, { refresh: async () => tokens }).accept(tokens);
    const s = new SessionManager(store, { refresh: async () => { throw new ApiError('REFRESH_REUSED'); } });
    await s.restore();
    expect(s.current.status).toBe('signedOut');
    expect(store.m.size).toBe(0);
  });
  it('stays signed in when launched offline (US-00.07)', async () => {
    const store = new MemStore();
    await new SessionManager(store, { refresh: async () => tokens }).accept(tokens);
    const s = new SessionManager(store, { refresh: async () => { throw new ApiError('NETWORK'); } });
    await s.restore();
    expect(s.current.status).toBe('signedIn');
    expect(store.m.size).toBe(1); // token kept for the next online launch
  });
  it('notifies subscribers and clears on sign-out', async () => {
    const store = new MemStore();
    const s = new SessionManager(store, { refresh: async () => tokens });
    const seen: SessionState['status'][] = [];
    s.subscribe((x) => seen.push(x.status));
    await s.accept(tokens);
    await s.signOut();
    expect(seen).toEqual(['signedIn', 'signedOut']);
    expect(store.m.size).toBe(0);
  });
});
