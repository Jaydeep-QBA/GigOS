import { describe, expect, it } from 'vitest';
import { ExpoPushSender, WhatsAppCloudSender } from '../src/notify/senders.js';

type Call = { url: string; init: { method: string; headers: Record<string, string>; body: string } };
const fake = (responses: { status: number; body: unknown }[] | Error) => {
  const calls: Call[] = [];
  const f = async (url: string, init: Call['init']) => {
    calls.push({ url, init });
    if (responses instanceof Error) throw responses;
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return { status: r.status, json: async () => r.body };
  };
  return { f, calls };
};
const msg = (n: number) => ({ to: `ExponentPushToken[t${n}]`, title: 'T', body: 'B', data: { gigId: 'g' } });

describe('Expo push sender', () => {
  it('sends high-priority messages on the gig-changes channel and returns one result per token', async () => {
    const { f, calls } = fake([{ status: 200, body: { data: [{ status: 'ok', id: 'tk-1' }, { status: 'ok', id: 'tk-2' }] } }]);
    const r = await new ExpoPushSender({ fetchImpl: f, accessToken: 'secret' }).send([msg(1), msg(2)]);
    expect(r).toEqual([{ ok: true, id: 'tk-1' }, { ok: true, id: 'tk-2' }]);
    const sent = JSON.parse(calls[0]!.init.body);
    expect(sent[0]).toMatchObject({ to: 'ExponentPushToken[t1]', priority: 'high', channelId: 'gig-changes', sound: 'default', data: { gigId: 'g' } });
    expect(calls[0]!.init.headers.authorization).toBe('Bearer secret');
  });
  it('flags a dead device so it can be switched off', async () => {
    const { f } = fake([{ status: 200, body: { data: [{ status: 'ok', id: 'a' }, { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }] } }]);
    const r = await new ExpoPushSender({ fetchImpl: f }).send([msg(1), msg(2)]);
    expect(r[1]).toEqual({ ok: false, permanent: true, error: 'DeviceNotRegistered', deviceGone: true });
  });
  it('splits large batches into chunks of 100', async () => {
    const { f, calls } = fake([{ status: 200, body: { data: Array.from({ length: 100 }, (_, i) => ({ status: 'ok', id: `x${i}` })) } }, { status: 200, body: { data: Array.from({ length: 50 }, (_, i) => ({ status: 'ok', id: `y${i}` })) } }]);
    const r = await new ExpoPushSender({ fetchImpl: f }).send(Array.from({ length: 150 }, (_, i) => msg(i)));
    expect(calls).toHaveLength(2);
    expect(r).toHaveLength(150);
    expect(r.every((x) => x.ok)).toBe(true);
  });
  it('treats 5xx, 429 and network errors as retryable, and other 4xx as permanent', async () => {
    for (const [status, permanent] of [[503, false], [429, false], [400, true], [401, true]] as const) {
      const r = await new ExpoPushSender({ fetchImpl: fake([{ status, body: {} }]).f }).send([msg(1)]);
      expect(r[0]).toMatchObject({ ok: false, permanent });
    }
    const net = await new ExpoPushSender({ fetchImpl: fake(new Error('ECONNRESET')).f }).send([msg(1)]);
    expect(net[0]).toMatchObject({ ok: false, permanent: false });
  });
  it('a missing ticket is reported, not treated as success', async () => {
    const r = await new ExpoPushSender({ fetchImpl: fake([{ status: 200, body: { data: [] } }]).f }).send([msg(1)]);
    expect(r[0]).toMatchObject({ ok: false });
  });
});

describe('WhatsApp Cloud sender', () => {
  const sender = (f: ReturnType<typeof fake>['f']) => new WhatsAppCloudSender({ accessToken: 'tok', phoneNumberId: 'PN1', fetchImpl: f });
  it('sends the approved Utility template with the three parameters to the digits-only number', async () => {
    const { f, calls } = fake([{ status: 200, body: { messages: [{ id: 'wamid.123' }] } }]);
    const r = await sender(f).sendTemplate('+919820001234', 'gig_change_v1', ['Pune Arena Afterparty', '14 Dec 2026', 'Soundcheck 17:00 → 16:15']);
    expect(r).toEqual({ ok: true, id: 'wamid.123' });
    expect(calls[0]!.url).toBe('https://graph.facebook.com/v21.0/PN1/messages');
    expect(calls[0]!.init.headers.authorization).toBe('Bearer tok');
    expect(JSON.parse(calls[0]!.init.body)).toEqual({
      messaging_product: 'whatsapp',
      to: '919820001234',
      type: 'template',
      template: {
        name: 'gig_change_v1',
        language: { code: 'en' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'Pune Arena Afterparty' }, { type: 'text', text: '14 Dec 2026' }, { type: 'text', text: 'Soundcheck 17:00 → 16:15' }] }],
      },
    });
  });
  it('a rejected number is a permanent failure with Meta’s reason; throttling and outages are retryable', async () => {
    const bad = await sender(fake([{ status: 400, body: { error: { code: 131026, message: 'Message undeliverable' } } }]).f).sendTemplate('+91', 't', []);
    expect(bad).toEqual({ ok: false, permanent: true, error: '131026: Message undeliverable' });
    expect(await sender(fake([{ status: 429, body: {} }]).f).sendTemplate('+91', 't', [])).toMatchObject({ ok: false, permanent: false });
    expect(await sender(fake([{ status: 502, body: {} }]).f).sendTemplate('+91', 't', [])).toMatchObject({ ok: false, permanent: false });
    expect(await sender(fake(new Error('timeout')).f).sendTemplate('+91', 't', [])).toMatchObject({ ok: false, permanent: false });
  });
  it('a 200 without a message id is not success', async () => {
    expect(await sender(fake([{ status: 200, body: {} }]).f).sendTemplate('+91', 't', [])).toMatchObject({ ok: false });
  });
});
