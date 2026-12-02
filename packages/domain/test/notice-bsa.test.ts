import { describe, expect, it } from 'vitest';
import { bsaManifestCsv, bsaManifestJson, bsaReadme, gentleNotice, payloadName, type BsaItem } from '../src/index.js';

const base = { supplierName: 'The Kaveri Collective LLP', clientName: 'Percept Live', invoiceNumber: 'INV-2026-27/001', invoiceDate: '2026-11-30', dueDate: '2027-01-14', outstanding: 6_500_000, daysOverdue: 58, upiUri: 'upi://pay?pa=a@b&am=65000.00' };

describe('gentle s.43B(h) notice (US-08.09)', () => {
  it('is polite, factual, mentions s.43B(h), the invoice and the UPI route', () => {
    const n = gentleNotice(base);
    expect(n.subject).toBe('Gentle reminder: invoice INV-2026-27/001 (₹65,000) is overdue');
    expect(n.body).toContain('section 43B(h) of the Income-tax Act, 1961');
    expect(n.body).toContain('was due on 14 Jan 2027 and is now 58 days overdue. The invoice is attached.');
    expect(n.body).toContain('UPI QR on the attached invoice, or with this link: upi://pay?pa=a@b&am=65000.00');
    expect(n.body).toContain('If you have already paid');
    expect(n.body).not.toMatch(/legal action|court|penalt/i);
    expect(n.body.endsWith('The Kaveri Collective LLP')).toBe(true);
  });
  it('without UPI it points to the invoice, and WhatsApp carries fixed template parameters', () => {
    const n = gentleNotice({ ...base, upiUri: null });
    expect(n.body).toContain('Payment details are on the attached invoice.');
    expect(n.whatsappTemplate).toBe('msme_gentle_notice_v1');
    expect(n.whatsappParams).toEqual(['Percept Live', 'INV-2026-27/001', '₹65,000', '58', 'The Kaveri Collective LLP']);
    expect(n.whatsappText).toContain('section 43B(h)');
  });
});

const item = (o: Partial<BsaItem> = {}): BsaItem => ({ id: '11111111-2222-4333-8444-555555555555', file: '001_11111111.jpg', kind: 'RECEIPT', sourceChannel: 'APP', sourceRef: null, contentType: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), ingestedAtUtc: '2026-12-01T05:00:00.000Z', serverRegion: 'ap-south-1', storageKey: 'k', approval: 'APPROVED', gigTitle: null, senderMeta: {}, ...o });

describe('BSA s.63(4)(c) bundle (US-09.04)', () => {
  it('lists every file with its hash, and keeps spreadsheet formulas inert', () => {
    const csv = bsaManifestCsv([item(), item({ id: 'x', file: '002_x.pdf', gigTitle: '=cmd()' })]).trim().split('\n');
    expect(csv[0]).toBe('File,Artifact ID,Type,Received through,Reference,Content type,Size (bytes),SHA-256,Received at (UTC),Server region,Gig');
    expect(csv[1]).toBe(`payloads/001_11111111.jpg,11111111-2222-4333-8444-555555555555,RECEIPT,APP,,image/jpeg,10,${'a'.repeat(64)},2026-12-01T05:00:00.000Z,ap-south-1,`);
    expect(csv[2]).toMatch(/,'=cmd\(\)$/);
    const j = JSON.parse(bsaManifestJson([item()], '2026-12-02T00:00:00Z'));
    expect(j).toMatchObject({ algorithm: 'SHA-256', template: 'bsa-63-4-c/v0-draft', artifacts: [{ file: 'payloads/001_11111111.jpg', sha256: 'a'.repeat(64) }] });
  });
  it('names payloads safely and in order', () => {
    expect(payloadName(0, 'abcdef12-0000', 'image/jpeg')).toBe('001_abcdef12.jpg');
    expect(payloadName(11, 'abcdef12-0000', 'weird/../type')).toBe('012_abcdef12.bin');
  });
  it('says Part B belongs to an advocate', () => {
    expect(bsaReadme(2, '2026-12-02')).toMatch(/Part B must be reviewed and signed by a practising advocate/);
  });
});
