import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type PrivacyState } from '../src/invoicing/api';
import { privacyView } from '../src/invoicing/viewmodel';

const state = (over: Partial<PrivacyState> = {}): PrivacyState => ({
  requests: [
    { id: 'r2', kind: 'ERASURE', status: 'PENDING', at: '2026-12-01T05:00:00.000Z', dueAt: '2026-12-03T05:00:00.000Z', detail: {} },
    { id: 'r1', kind: 'EXPORT', status: 'DONE', at: '2026-11-20T05:00:00.000Z', dueAt: null, detail: {} },
  ],
  nominee: { name: 'Anil Rao', phone: '+919820000099', relationship: 'Brother' },
  keptOnErasure: [{ category: 'Tax invoices', why: 'The law requires 8 years.' }],
  ...over,
});

describe('Privacy Centre wording', () => {
  it('says when deletion will happen and what the law makes us keep', () => {
    const v = privacyView(state());
    expect(v.erasure).toEqual({ scheduled: true, text: 'Your account will be deleted on 03 Dec 2026. You can cancel until then.', keep: ['Tax invoices: The law requires 8 years.'] });
    expect(v.nominee).toBe('Anil Rao (Brother), +919820000099');
  });
  it('lists every request in plain words, newest first', () => {
    expect(privacyView(state()).history).toEqual([
      { id: 'r2', line: '01 Dec 2026 · You asked for your account to be deleted · waiting' },
      { id: 'r1', line: '20 Nov 2026 · You downloaded your data · done' },
    ]);
  });
  it('shows nothing scheduled and no nominee when there are none', () => {
    const v = privacyView(state({ requests: [], nominee: null }));
    expect(v.erasure.scheduled).toBe(false);
    expect(v.nominee).toBeNull();
    expect(v.history).toEqual([]);
  });
});

describe('Privacy API client', () => {
  it('calls the rights endpoints', async () => {
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init: { method?: string; body?: unknown }) => {
      calls.push({ url, method: init.method, body: init.body });
      return { status: 200, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => new Uint8Array([80, 75]).buffer };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    await api.privacy();
    await api.setNominee({ name: 'Anil', phone: '98200 00099', relationship: 'Brother' });
    await api.removeNominee();
    await api.requestErasure();
    await api.cancelErasure();
    expect([...(await api.myData()).bytes]).toEqual([80, 75]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://api/me/privacy', 'PUT http://api/me/nominee', 'DELETE http://api/me/nominee', 'POST http://api/me/erasure', 'DELETE http://api/me/erasure', 'GET http://api/me/data-export',
    ]);
  });
});
