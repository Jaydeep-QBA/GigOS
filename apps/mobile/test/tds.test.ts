import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type TdsImportResult, type TdsLedger } from '../src/invoicing/api';
import { importView, mailtoLink, tdsLedgerView } from '../src/invoicing/viewmodel';

const totals = { expectedPaise: 1_250_000, deductedPaise: 1_250_000, in26asPaise: 1_250_000 };
const ledger: TdsLedger = {
  totals,
  lastImport: { at: '2026-12-01T05:00:00Z', fy: '2026-27', format: 'CSV', entries: 4 },
  fys: [{ fy: '2026-27', totals, quarters: [{ quarter: 'Q1', totals, deductors: [{ tan: 'MUMA00001A', name: 'Acme Events', totals, lines: [
    { id: 'l1', invoiceId: 'i1', invoiceNumber: 'INV-2026-27/001', invoiceDate: '2026-06-12', client: 'Acme Events', section: '393_1', expectedPaise: 1_250_000, deductedPaise: 1_250_000, in26asPaise: 1_250_000, status: 'MATCHED', note: null },
    { id: 'l2', invoiceId: 'i2', invoiceNumber: 'INV-2026-27/002', invoiceDate: '2026-06-20', client: 'Acme Events', section: '393_1', expectedPaise: 500_000, deductedPaise: 0, in26asPaise: null, status: 'PENDING', note: null },
  ] }] }] }],
};

describe('TDS ledger wording (US-08.03)', () => {
  it('groups by year, quarter and deductor, with plain status words', () => {
    const v = tdsLedgerView(ledger);
    expect(v.empty).toBe(false);
    expect(v.summary).toBe('Expected ₹12,500 · Deducted ₹12,500 · In 26AS ₹12,500');
    expect(v.lastImport).toBe('Last 26AS check: FY 2026-27, 4 entries, 01 Dec 2026');
    const d = v.years[0]!.quarters[0]!.deductors[0]!;
    expect(v.years[0]!.title).toBe('FY 2026-27');
    expect(d.title).toBe('Acme Events · TAN MUMA00001A');
    expect(d.lines[0]).toMatchObject({ label: 'INV-2026-27/001 · 12 Jun 2026', amounts: '₹12,500 deducted · ₹12,500 in 26AS', status: 'Matches 26AS', tone: 'ok' });
    expect(d.lines[1]).toMatchObject({ amounts: '₹5,000 expected', status: 'Not yet checked', tone: 'muted' });
  });
  it('says so when there is nothing yet', () => {
    expect(tdsLedgerView({ fys: [], totals: { expectedPaise: 0, deductedPaise: 0, in26asPaise: 0 }, lastImport: null }).empty).toBe(true);
  });
});

const item = { ledgerId: 'l3', invoiceId: 'i3', invoiceNumber: 'INV-2026-27/003', client: 'Punjab Live', tan: 'PUNA00009Z', fy: '2026-27', quarter: 'Q2' as const, expectedPaise: 800_000, deductedPaise: 800_000, in26asPaise: null, note: 'Not in 26AS.' };
const result: TdsImportResult = {
  importId: 'x', format: 'CSV', fy: '2026-27', entriesRead: 4, skipped: [{ row: 3, reason: 'No valid deductor TAN' }], matched: 1,
  counts: { PENDING: 0, MATCHED: 1, MISSING_IN_26AS: 1, MISMATCH: 1, TIMING_LAG: 1 },
  missingIn26as: [{ ...item, draft: { to: 'pay@punjablive.example', subject: 'TDS not in 26AS', body: 'Dear Accounts,\nPlease file & correct.' } }],
  mismatched: [{ ...item, ledgerId: 'l4', client: 'Sample Corp', deductedPaise: 600_000, in26asPaise: 500_000, note: 'TDS differs.' }],
  timingLag: [{ ...item, ledgerId: 'l5', client: 'Lagom Media', in26asPaise: 800_000, note: 'Invoiced in FY 2025-26.' }],
  unclaimed: [{ deductorTan: 'ZZZZ99999Z', deductorName: 'SOMEONE ELSE', section: '194J', date: '2026-07-01', grossPaise: 1_000_000, tdsPaise: 100_000, depositedPaise: 100_000 }],
};

describe('26AS check wording (US-08.04)', () => {
  it('lists each bucket with what to do, and flags what is left over', () => {
    const v = importView(result);
    expect(v.headline).toBe('FY 2026-27: 1 matched, 2 to follow up, 1 in another year. 4 entries read from the file.');
    expect(v.tone).toBe('warn');
    expect(v.buckets.map((b) => b.title)).toEqual(['Deducted but missing in 26AS', 'Amount or section differs', 'Deducted in another year']);
    expect(v.buckets[0]!.items[0]!.text).toBe('Punjab Live · INV-2026-27/003 · Q2 · ₹8,000 deducted');
    expect(v.buckets[0]!.items[0]!.draft?.to).toBe('pay@punjablive.example');
    expect(v.buckets[1]!.items[0]!.text).toBe('Sample Corp · INV-2026-27/003 · Q2 · ₹6,000 in your ledger, ₹5,000 in 26AS');
    expect(v.buckets[2]!.items[0]!.draft).toBeNull();
    expect(v.unclaimed).toEqual(['SOMEONE ELSE (ZZZZ99999Z) · 01 Jul 2026 · ₹1,000 deposited — no invoice of yours matches this']);
    expect(v.skipped).toBe('1 row in the file could not be read and was left out.');
  });
  it('is calm when everything matches', () => {
    const v = importView({ ...result, missingIn26as: [], mismatched: [], timingLag: [], skipped: [], unclaimed: [], matched: 3 });
    expect(v.tone).toBe('ok');
    expect(v.headline).toBe('FY 2026-27: 3 matched. 4 entries read from the file.');
    expect(v.buckets).toEqual([]);
    expect(v.skipped).toBeNull();
  });
  it('opens the draft in the mail app instead of sending it', () => {
    expect(mailtoLink({ to: 'a@b.example', subject: 'Hi & bye', body: 'Line 1\nLine 2' })).toBe('mailto:a@b.example?subject=Hi%20%26%20bye&body=Line%201%0ALine%202');
    expect(mailtoLink({ to: null, subject: 's', body: 'b' })).toBe('mailto:?subject=s&body=b');
  });
});

describe('TDS API client', () => {
  function fake(status: number, body: unknown, headers: Record<string, string> = {}) {
    const calls: { url: string; method?: string; headers?: Record<string, string>; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown }) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      return { status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, json: async () => body, arrayBuffer: async () => new TextEncoder().encode('FY,Quarter\n').buffer };
    }) as never;
    return { calls, fetchImpl };
  }
  it('sends the picked file as raw bytes, whatever its type, with the sign-in token', async () => {
    const f = fake(201, result);
    const reader = { read: async () => ({ body: 'BYTES', contentType: 'text/csv' }) };
    const r = await createInvoicingApi('http://api', async () => 'tok', f.fetchImpl, reader).importTds('w1', 'file://a.csv');
    expect(r.matched).toBe(1);
    expect(f.calls[0]).toMatchObject({ url: 'http://api/workspaces/w1/tds-imports', method: 'POST', body: 'BYTES', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer tok' } });
    await createInvoicingApi('http://api', async () => 'tok', f.fetchImpl, reader).importTds('w1', 'file://a.csv', '2026-27');
    expect(f.calls[1]!.url).toBe('http://api/workspaces/w1/tds-imports?fy=2026-27');
  });
  it('shows the server\'s reason when a file cannot be read', async () => {
    const f = fake(400, { error: 'INVALID', message: 'This does not look like a 26AS or AIS file.' });
    const reader = { read: async () => ({ body: 'x', contentType: 'text/plain' }) };
    const { serverMessage } = await import('../src/invoicing/api');
    await expect(createInvoicingApi('http://api', async () => 't', f.fetchImpl, reader).importTds('w1', 'file://a.txt')).rejects.toSatisfy((e) => serverMessage(e, 'x') === 'This does not look like a 26AS or AIS file.');
  });
  it('fetches the ledger and its CSV', async () => {
    const f = fake(200, ledger, { 'content-disposition': 'attachment; filename="TDS-ledger-2026-27.csv"' });
    const api = createInvoicingApi('http://api', async () => 't', f.fetchImpl);
    expect((await api.tdsLedger('w1', '2026-27')).fys).toHaveLength(1);
    expect(f.calls[0]!.url).toBe('http://api/workspaces/w1/tds-ledger?fy=2026-27');
    const csv = await api.tdsCsv('w1');
    expect(csv.name).toBe('TDS-ledger-2026-27.csv');
    expect(new TextDecoder().decode(csv.bytes)).toBe('FY,Quarter\n');
    expect(f.calls[1]!.url).toBe('http://api/workspaces/w1/tds-ledger.csv');
  });
});
