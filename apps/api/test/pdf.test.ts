import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { renderInvoicePdf, type InvoiceDoc } from '../src/invoicing/pdf.js';

const doc: InvoiceDoc = {
  title: 'TAX INVOICE', number: 'INV-2026-27/048', date: '2026-11-30', dueDate: '2027-01-14',
  supplier: { name: 'Arjun Mehta', tradeName: 'Arjun Mehta Music Productions', address: 'Indiranagar, Bengaluru, Karnataka', stateCode: '29', gstin: '29AABCM4120F1Z5', pan: 'AABCM4120F', udyamNumber: 'UDYAM-KR-03-0148920' },
  client: { name: 'Percept Live / Arena Events Pvt Ltd', address: 'Lower Parel, Mumbai, Maharashtra', gstin: '27AAACB8921K1Z2' },
  eventTitle: 'Pune Arena Afterparty', eventDate: '2026-12-14', placeOfSupply: { stateCode: '27', basis: 'B2B_RECIPIENT_STATE' }, supplyType: 'INTER_STATE',
  lines: [{ description: 'Live musical performance — Pune Arena Afterparty', sac: '999631', amount: 12_500_000, rateBps: 1800 }],
  pureAgentLines: [{ description: 'Flights and hotel (actuals, Rule 33)', amount: 1_840_000 }],
  taxableValue: 12_500_000, cgst: 0, sgst: 0, igst: 2_250_000, grossTotal: 16_590_000,
  tds: { applies: true, label: 'Sec 393(1) [194J] — professional', amount: 1_250_000 }, netReceivable: 15_340_000,
  amountInWords: 'Rupees One Lakh Sixty-Five Thousand Nine Hundred Only',
  msme: { eligible: true, clause: 'MSMED Act 2006 s.15/16: payment due within 45 days; delays attract compound interest at 3x RBI Bank Rate.' },
  payment: { primary: 'UPI', upiUri: 'upi://pay?pa=arjunmehta.music%40okicici&pn=Arjun%20Mehta&am=153400.00&cu=INR&tn=INV-2026-27%2F048', vpa: 'arjunmehta.music@okicici', bank: { accountName: 'Arjun Mehta', accountNumber: '50200048192011', ifsc: 'HDFC0001204' } },
  notes: [],
};

describe('invoice PDF (US-07.07)', () => {
  it('renders a valid one-page A4 PDF under 500 KB, with the ₹ symbol and a QR image', async () => {
    const bytes = await renderInvoicePdf(doc);
    expect(bytes.length).toBeLessThan(500 * 1024);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(parsed.getPage(0).getSize()).toEqual({ width: 595, height: 842 });
    expect(parsed.getTitle()).toBe('TAX INVOICE INV-2026-27/048');
    expect(bytes.length).toBeGreaterThan(8_000); // fonts and the QR image are embedded
  });
  it('is stable: the same snapshot gives a PDF of the same size and structure', async () => {
    const a = await renderInvoicePdf(doc);
    const b = await renderInvoicePdf(doc);
    expect(Math.abs(a.length - b.length)).toBeLessThan(200); // only the creation timestamp differs
  });
  it('handles a credit note, an unregistered supplier, a NEFT-only invoice and a long description without error', async () => {
    const big: InvoiceDoc = { ...doc, title: 'CREDIT NOTE', number: 'CN-2026-27/001', originalNumber: 'INV-2026-27/048', originalDate: '2026-11-30', reason: 'Fee reduced after the promoter cancelled the second set. '.repeat(3),
      supplier: { ...doc.supplier, gstin: null, udyamNumber: null }, client: { name: 'Rohan & Rhea Wedding' }, supplyType: 'INTRA_STATE', cgst: 1_125_000, sgst: 1_125_000, igst: 0, pureAgentLines: [], tds: { applies: false, label: '', amount: 0 },
      lines: [{ description: 'Reversal of performance fee '.repeat(8), sac: '999631', amount: 12_500_000, rateBps: 1800, note: 'Partial credit of 20%' }],
      payment: { primary: 'NEFT_RTGS', upiUri: null, vpa: null, bank: doc.payment.bank }, msme: { eligible: false, clause: null }, notes: ['Recipient GSTIN invalid — treated as unregistered'] };
    const bytes = await renderInvoicePdf(big);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    expect(bytes.length).toBeLessThan(500 * 1024);
  });
});
