import { describe, expect, it, vi } from 'vitest';
import { normalizePhone } from '../src/auth/phone.js';
import { MemoryOtpStore, OtpError, OtpService, type OtpSender } from '../src/auth/otp.js';
import { AuthError, MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';

describe('phone normalisation (US-00.01 AC-1)', () => {
  it.each([
    ['98200 01234', '+919820001234'],
    ['09820001234', '+919820001234'],
    ['+91-98200-01234', '+919820001234'],
    ['919820001234', '+919820001234'],
    ['0091 98200 01234', '+919820001234'],
    ['+14155552671', '+14155552671'],
  ])('%s → %s', (input, out) => expect(normalizePhone(input)).toBe(out));
  it.each(['12345', '5820001234', '+91 58200 01234', 'abc', '', '98200012345'])('rejects %s', (i) => expect(normalizePhone(i)).toBeNull());
});

function harness(over: Partial<OtpSender> = {}, opts: { whatsappTimeoutMs?: number } = {}) {
  const sent: { channel: string; code: string }[] = [];
  const sender: OtpSender = {
    whatsapp: async (_p, code) => (sent.push({ channel: 'WHATSAPP', code }), 'sent'),
    sms: async (_p, code) => (sent.push({ channel: 'SMS', code }), 'sent'),
    ...over,
  };
  const store = new MemoryOtpStore();
  const otp = new OtpService(store, sender, { secret: 'otp-secret', ...opts });
  return { otp, sent, store };
}
const PHONE = '+919820001234';
const T0 = 1_800_000_000_000;

describe('OtpService (US-00.01)', () => {
  it('sends a 6-digit code on WhatsApp and accepts it exactly once', async () => {
    const { otp, sent } = harness();
    expect(await otp.request(PHONE, T0)).toEqual({ channel: 'WHATSAPP', expiresInSeconds: 300 });
    const code = sent[0]!.code;
    expect(code).toMatch(/^\d{6}$/);
    await otp.verify(PHONE, code, T0 + 1000);
    await expect(otp.verify(PHONE, code, T0 + 2000)).rejects.toMatchObject({ code: 'INVALID' }); // no replay
  });
  it('never stores the code in clear', async () => {
    const { otp, sent, store } = harness();
    await otp.request(PHONE, T0);
    expect(JSON.stringify(await store.get(PHONE))).not.toContain(sent[0]!.code);
  });
  it('expires after 5 minutes', async () => {
    const { otp, sent } = harness();
    await otp.request(PHONE, T0);
    await expect(otp.verify(PHONE, sent[0]!.code, T0 + 5 * 60_000)).rejects.toMatchObject({ code: 'INVALID' });
  });
  it('falls back to SMS when WhatsApp reports failure', async () => {
    const { otp, sent } = harness({ whatsapp: async () => 'failed' });
    expect((await otp.request(PHONE, T0)).channel).toBe('SMS');
    expect(sent.map((s) => s.channel)).toEqual(['SMS']);
  });
  it('falls back to SMS when WhatsApp throws', async () => {
    const { otp } = harness({ whatsapp: async () => { throw new Error('meta down'); } });
    expect((await otp.request(PHONE, T0)).channel).toBe('SMS');
  });
  it('falls back to SMS when WhatsApp does not confirm within the timeout', async () => {
    vi.useFakeTimers();
    try {
      const { otp, sent } = harness({ whatsapp: () => new Promise(() => {}) }, { whatsappTimeoutMs: 15_000 });
      const p = otp.request(PHONE, T0);
      await vi.advanceTimersByTimeAsync(15_001);
      expect((await p).channel).toBe('SMS');
      expect(sent.map((s) => s.channel)).toEqual(['SMS']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('reports delivery failure when both channels fail', async () => {
    const { otp } = harness({ whatsapp: async () => 'failed', sms: async () => 'failed' });
    await expect(otp.request(PHONE, T0)).rejects.toMatchObject({ code: 'DELIVERY_FAILED' });
  });
  it('locks for 15 minutes after 5 wrong codes, even for the right code', async () => {
    const { otp, sent } = harness();
    await otp.request(PHONE, T0);
    for (let i = 0; i < 4; i++) await expect(otp.verify(PHONE, '000000', T0 + i)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(otp.verify(PHONE, '000000', T0 + 10)).rejects.toMatchObject({ code: 'LOCKED', retryAfterSeconds: 900 });
    await expect(otp.verify(PHONE, sent[0]!.code, T0 + 20)).rejects.toBeInstanceOf(OtpError);
    await expect(otp.request(PHONE, T0 + 30)).rejects.toMatchObject({ code: 'LOCKED' });
    // after the lock the number can request a fresh code
    await otp.request(PHONE, T0 + 15 * 60_000 + 100);
  });
  it('refuses a 6th code within an hour, then allows it after the hour', async () => {
    const { otp } = harness();
    for (let i = 0; i < 5; i++) await otp.request(PHONE, T0 + i * 1000);
    await expect(otp.request(PHONE, T0 + 6000)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await otp.request(PHONE, T0 + 3_600_000 + 1000);
  });
  it('a new request invalidates the previous code', async () => {
    const { otp, sent } = harness();
    await otp.request(PHONE, T0);
    await otp.request(PHONE, T0 + 1000);
    await expect(otp.verify(PHONE, sent[0]!.code, T0 + 2000)).rejects.toMatchObject({ code: 'INVALID' });
    await otp.verify(PHONE, sent[1]!.code, T0 + 2000);
  });
});

describe('TokenService', () => {
  const mk = () => new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  it('issues access tokens that verify, and rejects the wrong kind, tampering and expiry', async () => {
    const t = mk();
    const { accessToken } = await t.issue('user-1', T0);
    expect(await t.verify(accessToken, 'access', T0 + 1000)).toEqual({ sub: 'user-1' });
    await expect(t.verify(accessToken, 'signup', T0 + 1000)).rejects.toMatchObject({ code: 'INVALID_TOKEN' });
    await expect(t.verify(accessToken + 'x', 'access', T0)).rejects.toBeInstanceOf(AuthError);
    await expect(t.verify(accessToken, 'access', T0 + 16 * 60_000)).rejects.toMatchObject({ code: 'EXPIRED' });
  });
  it('rotates refresh tokens and revokes the family if an old one is replayed', async () => {
    const t = mk();
    const first = await t.issue('user-1', T0);
    const second = await t.rotate(first.refreshToken, T0 + 1000);
    await expect(t.rotate(first.refreshToken, T0 + 2000)).rejects.toMatchObject({ code: 'REFRESH_REUSED' });
    await expect(t.rotate(second.refreshToken, T0 + 3000)).rejects.toMatchObject({ code: 'INVALID_TOKEN' }); // family killed
  });
  it('rejects unknown and expired refresh tokens', async () => {
    const t = mk();
    await expect(t.rotate('nope', T0)).rejects.toMatchObject({ code: 'INVALID_TOKEN' });
    const { refreshToken } = await t.issue('u', T0);
    await expect(t.rotate(refreshToken, T0 + 31 * 86_400_000)).rejects.toMatchObject({ code: 'EXPIRED' });
  });
});

describe('local development shortcut', () => {
  it('is off unless asked for: a wrong code still fails', async () => {
    const { otp } = harness();
    await otp.request(PHONE, T0);
    await expect(otp.verify(PHONE, '000000', T0 + 1000)).rejects.toMatchObject({ code: 'INVALID' });
  });
  it('accepts any code when the dev server turns it on', async () => {
    const sent: string[] = [];
    const otp = new OtpService(new MemoryOtpStore(), { whatsapp: async (_p, c) => (sent.push(c), 'sent'), sms: async () => 'sent' }, { secret: 's', acceptAnyCode: true });
    await otp.request(PHONE, T0);
    await expect(otp.verify(PHONE, '111111', T0 + 1000)).resolves.toBeUndefined();
  });
});
