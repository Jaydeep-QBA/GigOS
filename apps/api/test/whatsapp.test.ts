import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MemoryEvidenceRepo, MemoryEvidenceStore, sha256Hex } from '../src/evidence.js';
import { buildServer } from '../src/server.js';

const APP_SECRET = 'test-secret';
const WS = '00000000-0000-0000-0000-0000000000b1';

const payload = (id: string, text = 'Bhai 14 Dec Pune Arena Afterparty confirm kar de, ₹1,25,000 landed deal hai') =>
  JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA1',
        changes: [
          {
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '919820047446', phone_number_id: 'PN1' },
              contacts: [{ wa_id: '919820144910', profile: { name: 'Vikram Sethi' } }],
              messages: [{ id, from: '919820144910', timestamp: '1764500000', type: 'text', text: { body: text } }],
            },
          },
        ],
      },
    ],
  });

const sign = (body: string) => 'sha256=' + createHmac('sha256', APP_SECRET).update(body).digest('hex');

function setup(known = true) {
  const store = new MemoryEvidenceStore();
  const repo = new MemoryEvidenceRepo();
  const jobs: unknown[] = [];
  const order: string[] = [];
  const origPut = store.putOnce.bind(store);
  store.putOnce = async (k, b) => {
    order.push('store');
    return origPut(k, b);
  };
  const app = buildServer({
    store,
    repo,
    whatsapp: { appSecret: APP_SECRET, verifyToken: 'verify-me' },
    resolveWorkspace: async (wa) => (known && wa === '919820144910' ? WS : null),
    enqueue: async (j) => {
      order.push('enqueue');
      jobs.push(j);
    },
    now: () => new Date('2026-11-30T10:45:00.000Z'),
  });
  const post = (body: string, signature = sign(body)) =>
    app.inject({ method: 'POST', url: '/webhooks/whatsapp', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, payload: body });
  return { app, store, repo, jobs, order, post };
}

describe('WhatsApp webhook (US-02.01, US-09.01)', () => {
  it('completes Meta subscription verification and rejects a wrong token', async () => {
    const { app } = setup();
    const ok = await app.inject({ method: 'GET', url: '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345' });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('12345');
    const bad = await app.inject({ method: 'GET', url: '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1' });
    expect(bad.statusCode).toBe(403);
  });

  it('rejects missing and forged signatures and stores nothing', async () => {
    const { post, store, repo } = setup();
    const body = payload('wamid.A');
    expect((await post(body, 'sha256=' + '0'.repeat(64))).statusCode).toBe(401);
    expect((await post(body, '')).statusCode).toBe(401);
    expect((await post(body + ' ', sign(body))).statusCode).toBe(401); // body altered after signing
    expect(store.objects.size).toBe(0);
    expect(repo.records).toHaveLength(0);
  });

  it('hashes the exact raw bytes, stores them, records custody metadata, then enqueues — in that order', async () => {
    const { post, store, repo, jobs, order } = setup();
    const body = payload('wamid.B');
    const res = await post(body);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: 1, created: 1, statuses: 0 });

    const rec = repo.records[0]!;
    expect(rec.sha256Hex).toBe(sha256Hex(Buffer.from(body)));
    expect(rec).toMatchObject({
      workspaceId: WS,
      sourceChannel: 'WHATSAPP',
      sourceWebhookId: 'wamid.B',
      ingestedAtUtc: '2026-11-30T10:45:00.000Z',
      serverRegion: 'ap-south-1',
      senderMeta: { waId: '919820144910', name: 'Vikram Sethi', messageType: 'text' },
    });
    // Re-hashing the stored object matches the ledger digest (US-09.03).
    expect(sha256Hex(await store.get(rec.rawObjectKey))).toBe(rec.sha256Hex);
    expect(jobs).toHaveLength(1);
    expect(order).toEqual(['store', 'enqueue']);
  });

  it('is idempotent when Meta retries the same delivery', async () => {
    const { post, repo, jobs } = setup();
    const body = payload('wamid.C');
    await post(body);
    const again = await post(body);
    expect(again.json()).toEqual({ received: 1, created: 0, statuses: 0 });
    expect(repo.records).toHaveLength(1);
    expect(jobs).toHaveLength(1);
  });

  it('keeps the first stored bytes if the same message id arrives with different content', async () => {
    const { post, store, repo } = setup();
    await post(payload('wamid.D', 'original'));
    const key = repo.records[0]!.rawObjectKey;
    const first = sha256Hex(await store.get(key));
    await post(payload('wamid.D', 'tampered'));
    expect(sha256Hex(await store.get(key))).toBe(first);
    expect(repo.records).toHaveLength(1);
  });

  it('stores nothing for senders who have no account', async () => {
    const { post, store, jobs } = setup(false);
    const res = await post(payload('wamid.E'));
    expect(res.json()).toEqual({ received: 1, created: 0, statuses: 0 });
    expect(store.objects.size).toBe(0);
    expect(jobs).toHaveLength(0);
  });

  it('ignores delivery-status callbacks without error', async () => {
    const { post } = setup();
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'W', changes: [{ value: { statuses: [{ id: 'x', status: 'delivered' }] } }] }] });
    expect((await post(body)).json()).toEqual({ received: 0, created: 0, statuses: 1 });
  });

  it('does not enqueue when storage fails, so Meta retries and nothing runs unhashed', async () => {
    const { app, store, jobs } = setup();
    store.putOnce = async () => {
      throw new Error('S3 unavailable');
    };
    const body = payload('wamid.F');
    const res = await app.inject({ method: 'POST', url: '/webhooks/whatsapp', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, payload: body });
    expect(res.statusCode).toBe(500);
    expect(jobs).toHaveLength(0);
  });
});
