import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type OdrPreview } from '../src/invoicing/api';
import { odrView } from '../src/invoicing/viewmodel';

const ok: OdrPreview = {
  eligibility: { ok: true },
  figures: { asOf: '2027-03-13', principalPaise: 6_500_000, interestPaise: 178_100, totalPaise: 6_678_100, daysOverdue: 58, annualRateBps: 1725 },
  notice: { to: 'Percept Live', subject: 'Notice for payment', cover: 'Please pay.', details: ['Principal outstanding: ₹65,000.'] },
  files: [{ path: '01_Udyam_Certificate.pdf', what: 'Your Udyam registration certificate' }],
  exports: [{ at: '2027-03-13T05:00:00Z', sha256: 'abcdef0123456789'.repeat(4), sizeBytes: 100, asOf: '2027-03-13' }],
};

describe('MSME recovery wording (US-08.08)', () => {
  it('shows principal, interest and total, the notice, and the last export', () => {
    const v = odrView(ok);
    expect(v.blocked).toBeNull();
    expect(v.figures).toEqual([
      { label: 'Principal outstanding', value: '₹65,000' },
      { label: 'Interest to 13 Mar 2027 (58 days overdue)', value: '₹1,781' },
      { label: 'Total claimable', value: '₹66,781', strong: true },
    ]);
    expect(v.noticeCover).toBe('Please pay.');
    expect(v.files).toEqual(['01_Udyam_Certificate.pdf — Your Udyam registration certificate']);
    expect(v.lastExport).toBe('Last exported on 13 Mar 2027 · fingerprint abcdef012345…');
    expect(v.disclaimer).toMatch(/does not file anything/);
  });
  it('a block carries the reason, and offers the certificate upload only when that is what is missing', () => {
    const noCert = odrView({ ...ok, eligibility: { ok: false, reason: 'Upload your Udyam certificate first — the portal needs it' } });
    expect(noCert.blocked).toEqual({ reason: 'Upload your Udyam certificate first — the portal needs it', needsCertificate: true });
    const early = odrView({ ...ok, eligibility: { ok: false, reason: 'Payment is not yet past the 45-day statutory limit — about 10 more days' }, figures: null, notice: null });
    expect(early.blocked?.needsCertificate).toBe(false);
    expect(early.figures).toEqual([]);
    expect(early.noticeTitle).toBeNull();
  });
});

describe('ODR API client', () => {
  function fake(status: number, body: unknown, headers: Record<string, string> = {}) {
    const calls: { url: string; method?: string; headers?: Record<string, string>; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown }) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      return { status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, json: async () => body, arrayBuffer: async () => new Uint8Array([80, 75, 3, 4]).buffer };
    }) as never;
    return { calls, fetchImpl };
  }
  it('exports the ZIP with its fingerprint and file name, sending an edited cover only when there is one', async () => {
    const f = fake(200, null, { 'x-pack-sha256': 'ab'.repeat(32), 'content-disposition': 'attachment; filename="ODR_Pack_INV-1.zip"' });
    const api = createInvoicingApi('http://api', async () => 't', f.fetchImpl);
    const r = await api.exportOdr('i1', 'Kindly pay.');
    expect(Array.from(r.bytes)).toEqual([80, 75, 3, 4]);
    expect(r).toMatchObject({ sha256: 'ab'.repeat(32), name: 'ODR_Pack_INV-1.zip' });
    expect(f.calls[0]).toMatchObject({ url: 'http://api/invoices/i1/odr', method: 'POST', body: '{"coverText":"Kindly pay."}' });
    await api.exportOdr('i1');
    expect(f.calls[1]!.body).toBe('{}');
  });
  it('uploads the Udyam certificate as a PDF, and surfaces a refusal', async () => {
    const good = fake(201, {});
    const reader = { read: async () => ({ body: 'PDF', contentType: 'application/pdf' }) };
    await createInvoicingApi('http://api', async () => 't', good.fetchImpl, reader).uploadUdyam('w1', 'file://c.pdf');
    expect(good.calls[0]).toMatchObject({ url: 'http://api/workspaces/w1/udyam-certificate', method: 'PUT', headers: { 'content-type': 'application/pdf' } });
    const bad = fake(400, { error: 'INVALID', message: 'Upload the Udyam certificate as a PDF' });
    await expect(createInvoicingApi('http://api', async () => 't', bad.fetchImpl, reader).uploadUdyam('w1', 'u')).rejects.toMatchObject({ code: 'INVALID' });
  });
});
