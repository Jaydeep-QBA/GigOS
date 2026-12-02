import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type EvidenceItem, type NoticeState } from '../src/invoicing/api';
import { BSA_DISCLAIMER, evidenceView, noticeView, verifyMessage } from '../src/invoicing/viewmodel';

const base: NoticeState = {
  eligible: { ok: true },
  draft: { subject: 'Gentle reminder', body: 'Dear Percept', whatsappText: 'Hello Percept' },
  channels: { email: 'accounts@percept.example', whatsapp: '+919820001234' },
  consented: true,
  nextAllowedOn: null,
  history: [{ id: 'n1', at: '2027-02-20T05:00:00.000Z', channel: 'EMAIL', recipient: 'accounts@percept.example', status: 'SENT', error: null, sha256: 'abcdef0123456789'.repeat(4) , delivery: null}],
};

describe('gentle notice wording (US-08.09)', () => {
  it('offers each reachable channel, and WhatsApp text is not editable', () => {
    const v = noticeView(base);
    expect(v.blocked).toBeNull();
    expect(v.channels).toEqual([
      { key: 'EMAIL', label: 'Email', to: 'accounts@percept.example', editable: true },
      { key: 'WHATSAPP', label: 'WhatsApp', to: '+919820001234', editable: false },
    ]);
    expect(v.history[0]).toEqual({ id: 'n1', line: '20 Feb 2027 · Email to accounts@percept.example · Sent · fingerprint abcdef01…', tone: 'ok' });
  });
  it('explains why it cannot be sent', () => {
    expect(noticeView({ ...base, eligible: { ok: false, reason: 'The invoice is not yet due' } }).blocked).toBe('The invoice is not yet due');
    expect(noticeView({ ...base, channels: { email: null, whatsapp: null } }).blocked).toMatch(/no email address or WhatsApp number/);
    expect(noticeView({ ...base, consented: false }).needsConsent).toBe(true);
    expect(noticeView({ ...base, nextAllowedOn: '2027-02-27' }).wait).toBe('You sent one recently. The next can go on 27 Feb 2027.');
    expect(noticeView({ ...base, history: [{ ...base.history[0]!, status: 'FAILED' }] }).history[0]!).toMatchObject({ tone: 'danger' });
  });
});

const items: EvidenceItem[] = [
  { id: 'a', kind: 'INVOICE_PDF', sourceChannel: 'APP', contentType: 'application/pdf', sizeBytes: 51_200, sha256: '1'.repeat(64), receivedAt: '2026-12-01T05:00:00.000Z', gigTitle: 'Pune Arena Afterparty' },
  { id: 'b', kind: 'WHATSAPP', sourceChannel: 'WHATSAPP', contentType: 'audio/ogg', sizeBytes: 10, sha256: '2'.repeat(64), receivedAt: '2026-11-20T05:00:00.000Z', gigTitle: null },
];

describe('court bundle picker (US-09.04)', () => {
  it('names records in plain words and shows what is picked', () => {
    const rows = evidenceView(items, new Set(['b']));
    expect(rows[0]).toEqual({ id: 'a', title: 'Invoice · Pune Arena Afterparty', sub: '01 Dec 2026 · 50 KB · fingerprint 11111111…', on: false });
    expect(rows[1]).toMatchObject({ title: 'WhatsApp message', on: true, sub: '20 Nov 2026 · 1 KB · fingerprint 22222222…' });
  });
  it('shows India time, the lock and the last check, and explains a failed check', () => {
    const row = evidenceView([{ ...items[0]!, receivedAtIst: '01 Dec 2026 10:30 am IST', worm: true, lastCheck: 'MISMATCH' }], new Set())[0]!;
    expect(row.sub).toBe('01 Dec 2026 10:30 am IST · 50 KB · fingerprint 11111111… · locked · CHECK FAILED');
    expect(verifyMessage({ result: 'MATCH', incident: false }).ok).toBe(true);
    expect(verifyMessage({ result: 'MISMATCH', incident: true })).toMatchObject({ ok: false, text: expect.stringMatching(/does NOT match/) });
  });
  it('asks the server for filtered lists and verifies one file', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: { method?: string }) => {
      calls.push(`${init.method} ${url}`);
      return { status: 200, headers: { get: () => null }, json: async () => ({ items: [], result: 'MATCH' }) };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    await api.evidence('w1', { channel: 'EMAIL', from: '2026-12-01' });
    await api.verifyEvidence('w1', 'a1');
    expect(calls).toEqual(['GET http://api/workspaces/w1/evidence?channel=EMAIL&from=2026-12-01', 'POST http://api/workspaces/w1/evidence/a1/verify']);
  });
  it('keeps the advocate warning in the screen text', () => {
    expect(BSA_DISCLAIMER).toMatch(/Part B .* practising advocate/);
  });
});

describe('notice and bundle API client', () => {
  function fake(status: number, body: unknown, headers: Record<string, string> = {}) {
    const calls: { url: string; method?: string; headers?: Record<string, string>; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown }) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      return { status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, json: async () => body, arrayBuffer: async () => new Uint8Array([80, 75, 3, 4]).buffer };
    }) as never;
    return { calls, fetchImpl };
  }
  it('always sends confirm:true with a notice, and only what the person chose to edit', async () => {
    const f = fake(201, { status: 'SENT', sha256: 'x' });
    const api = createInvoicingApi('http://api', async () => 't', f.fetchImpl);
    await api.sendNotice('i1', { channel: 'EMAIL', subject: 'S', body: 'B' });
    expect(f.calls[0]).toMatchObject({ url: 'http://api/invoices/i1/notice', method: 'POST', body: '{"channel":"EMAIL","subject":"S","body":"B","confirm":true}' });
    await api.sendNotice('i1', { channel: 'WHATSAPP' });
    expect(f.calls[1]!.body).toBe('{"channel":"WHATSAPP","confirm":true}');
  });
  it('exports the bundle ZIP with its fingerprint and name', async () => {
    const f = fake(200, null, { 'x-bundle-sha256': 'cd'.repeat(32), 'content-disposition': 'attachment; filename="BSA_63-4-c_Bundle_2026-12-01.zip"' });
    const r = await createInvoicingApi('http://api', async () => 't', f.fetchImpl).bsaBundle('w1', ['a', 'b']);
    expect(Array.from(r.bytes)).toEqual([80, 75, 3, 4]);
    expect(r).toMatchObject({ sha256: 'cd'.repeat(32), name: 'BSA_63-4-c_Bundle_2026-12-01.zip' });
    expect(f.calls[0]).toMatchObject({ url: 'http://api/workspaces/w1/bsa-bundle', method: 'POST', body: '{"artifactIds":["a","b"]}' });
  });
  it('lists the vault', async () => {
    const f = fake(200, { items });
    expect(await createInvoicingApi('http://api', async () => 't', f.fetchImpl).evidence('w1')).toHaveLength(2);
    expect(f.calls[0]!.url).toBe('http://api/workspaces/w1/evidence');
  });
});
