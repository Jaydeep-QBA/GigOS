import fontkit from '@pdf-lib/fontkit';
import { formatDateIN, formatINR, stateName, type Paise } from '@stageledger/domain';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import QRCode from 'qrcode';

/**
 * Invoice PDF (US-07.07). A4, embedded Noto Sans so the ₹ symbol prints, UPI QR amount-locked to the net receivable,
 * and well under 500 KB so it shares quickly over WhatsApp from a venue with one bar of signal.
 *
 * The renderer works only from the invoice SNAPSHOT stored when it was issued — never from live data — so regenerating
 * a PDF later always reproduces the same document.
 */

export interface PdfLine {
  description: string;
  sac: string;
  amount: Paise;
  rateBps: number;
  note?: string;
}

export interface InvoiceDoc {
  title: string; // "TAX INVOICE", "INVOICE", "BILL OF SUPPLY", "CREDIT NOTE"
  number: string;
  date: string;
  dueDate: string;
  originalNumber?: string | null;
  originalDate?: string | null;
  reason?: string | null;
  supplier: { name: string; tradeName?: string | null; address: string; stateCode: string; gstin: string | null; pan: string; udyamNumber: string | null };
  client: { name: string; address?: string | null; gstin?: string | null };
  eventTitle: string;
  eventDate: string;
  placeOfSupply: { stateCode: string; basis: 'B2B_RECIPIENT_STATE' | 'B2C_VENUE_STATE' };
  supplyType: 'INTRA_STATE' | 'INTER_STATE';
  lines: PdfLine[];
  pureAgentLines: { description: string; amount: Paise }[];
  taxableValue: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  grossTotal: Paise;
  tds: { applies: boolean; label: string; amount: Paise };
  netReceivable: Paise;
  amountInWords: string;
  msme: { eligible: boolean; clause: string | null };
  payment: { primary: 'UPI' | 'NEFT_RTGS'; upiUri: string | null; vpa: string | null; bank: { accountName: string; accountNumber: string; ifsc: string } | null };
  notes: string[];
}

const require = createRequire(import.meta.url);
let fonts: { latin: Buffer; latinBold: Buffer; ext: Buffer; extBold: Buffer } | null = null;
export function loadFonts() {
  if (!fonts) {
    const dir = join(dirname(require.resolve('@fontsource/noto-sans/package.json')), 'files');
    const f = (n: string) => readFileSync(join(dir, `noto-sans-${n}-normal.woff`));
    fonts = { latin: f('latin-400'), latinBold: f('latin-700'), ext: f('latin-ext-400'), extBold: f('latin-ext-700') };
  }
  return fonts;
}

export interface Face {
  base: PDFFont;
  rupee: PDFFont;
}

/** Draw text, switching to the latin-ext font for the ₹ glyph (the latin subset lacks it). Returns the width drawn. */
export function draw(page: PDFPage, face: Face, text: string, x: number, y: number, size: number, color = rgb(0.1, 0.1, 0.12)): number {
  let cx = x;
  for (const part of text.split(/(₹)/)) {
    if (!part) continue;
    const font = part === '₹' ? face.rupee : face.base;
    page.drawText(part, { x: cx, y, size, font, color });
    cx += font.widthOfTextAtSize(part, size);
  }
  return cx - x;
}

export function width(face: Face, text: string, size: number): number {
  return text.split(/(₹)/).reduce((w, p) => w + (p ? (p === '₹' ? face.rupee : face.base).widthOfTextAtSize(p, size) : 0), 0);
}

/** Word-wrap to a pixel width. */
export function wrap(face: Face, text: string, size: number, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of text.split(/\s+/)) {
    const t = line ? `${line} ${w}` : w;
    if (width(face, t, size) > max && line) {
      out.push(line);
      line = w;
    } else line = t;
  }
  if (line) out.push(line);
  return out;
}

export async function renderInvoicePdf(d: InvoiceDoc): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${d.title} ${d.number}`);
  pdf.setProducer('StageLedger');
  const reg: Face = { base: await pdf.embedFont(fx.latin, { subset: true }), rupee: await pdf.embedFont(fx.ext, { subset: true }) };
  const bold: Face = { base: await pdf.embedFont(fx.latinBold, { subset: true }), rupee: await pdf.embedFont(fx.extBold, { subset: true }) };
  const page = pdf.addPage([595, 842]);
  const M = 40;
  const R = 595 - M;
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.4, 0.42, 0.47);
  const accent = rgb(0.12, 0.23, 0.37);
  let y = 800;

  // ---- header
  draw(page, bold, d.title, M, y, 20, accent);
  const numW = width(bold, d.number, 12);
  draw(page, bold, d.number, R - numW, y + 2, 12);
  y -= 16;
  const meta = `Date: ${formatDateIN(d.date)}   ·   Due: ${formatDateIN(d.dueDate)}`;
  draw(page, reg, meta, R - width(reg, meta, 9), y, 9, muted);
  if (d.originalNumber) {
    y -= 12;
    const o = `Against invoice ${d.originalNumber}${d.originalDate ? ` of ${formatDateIN(d.originalDate)}` : ''}`;
    draw(page, reg, o, R - width(reg, o, 9), y, 9, muted);
  }
  page.drawLine({ start: { x: M, y: y - 8 }, end: { x: R, y: y - 8 }, thickness: 1, color: accent });
  y -= 28;

  // ---- parties
  const colW = (R - M) / 2 - 10;
  const supplier = [d.supplier.tradeName || d.supplier.name, ...wrap(reg, d.supplier.address, 9, colW), `State: ${stateName(d.supplier.stateCode)} (${d.supplier.stateCode})`, d.supplier.gstin ? `GSTIN: ${d.supplier.gstin}` : 'Unregistered supplier', `PAN: ${d.supplier.pan}`];
  if (d.supplier.udyamNumber) supplier.push(`Udyam: ${d.supplier.udyamNumber}`);
  const client = [d.client.name, ...(d.client.address ? wrap(reg, d.client.address, 9, colW) : []), d.client.gstin ? `GSTIN: ${d.client.gstin}` : 'Unregistered recipient', `Place of supply: ${stateName(d.placeOfSupply.stateCode)} (${d.placeOfSupply.stateCode}) — ${d.placeOfSupply.basis === 'B2B_RECIPIENT_STATE' ? "recipient's state" : 'event venue state'}`];
  draw(page, bold, 'FROM', M, y, 8, muted);
  draw(page, bold, 'BILLED TO', M + colW + 20, y, 8, muted);
  let ly = y - 13;
  supplier.forEach((t, i) => (draw(page, i === 0 ? bold : reg, t, M, ly, i === 0 ? 11 : 9), (ly -= i === 0 ? 14 : 12)));
  let ry = y - 13;
  client.forEach((t, i) => {
    const lines = i === client.length - 1 ? wrap(reg, t, 9, colW) : [t];
    lines.forEach((l) => (draw(page, i === 0 ? bold : reg, l, M + colW + 20, ry, i === 0 ? 11 : 9), (ry -= i === 0 ? 14 : 12)));
  });
  y = Math.min(ly, ry) - 8;
  draw(page, reg, `Event: ${d.eventTitle} · ${formatDateIN(d.eventDate)}`, M, y, 9, muted);
  y -= 22;

  // ---- lines table
  const cDesc = M;
  const cSac = M + 280;
  const cRate = M + 345;
  const cAmt = R;
  page.drawRectangle({ x: M, y: y - 4, width: R - M, height: 18, color: rgb(0.86, 0.9, 0.94) });
  draw(page, bold, 'Description', cDesc + 4, y, 9);
  draw(page, bold, 'SAC', cSac, y, 9);
  draw(page, bold, 'GST', cRate, y, 9);
  const amtH = 'Amount (INR)';
  draw(page, bold, amtH, cAmt - width(bold, amtH, 9) - 4, y, 9);
  y -= 20;
  const money = (p: Paise) => formatINR(p, { alwaysPaise: p % 100 !== 0 });
  for (const l of d.lines) {
    const desc = wrap(reg, l.description, 10, 265);
    desc.forEach((t, i) => draw(page, reg, t, cDesc + 4, y - i * 12, 10));
    draw(page, reg, l.sac, cSac, y, 10);
    draw(page, reg, l.rateBps === 0 ? 'Nil' : `${l.rateBps / 100}%`, cRate, y, 10);
    const a = money(l.amount);
    draw(page, reg, a, cAmt - width(reg, a, 10) - 4, y, 10);
    y -= desc.length * 12;
    if (l.note) {
      wrap(reg, l.note, 8, 265).forEach((t) => (draw(page, reg, t, cDesc + 4, y, 8, muted), (y -= 10)));
    }
    y -= 6;
  }
  if (d.pureAgentLines.length) {
    page.drawLine({ start: { x: M, y: y + 6 }, end: { x: R, y: y + 6 }, thickness: 0.5, color: muted });
    draw(page, bold, 'Pure agent reimbursements (CGST Rule 33) — not part of taxable value', cDesc + 4, y - 6, 8.5, muted);
    y -= 20;
    for (const p of d.pureAgentLines) {
      draw(page, reg, p.description, cDesc + 4, y, 10);
      draw(page, reg, 'Exempt', cRate, y, 10);
      const a = money(p.amount);
      draw(page, reg, a, cAmt - width(reg, a, 10) - 4, y, 10);
      y -= 16;
    }
  }
  page.drawLine({ start: { x: M, y: y + 6 }, end: { x: R, y: y + 6 }, thickness: 0.5, color: muted });
  y -= 10;

  // ---- totals (right aligned block)
  const totals: [string, string, boolean?][] = [['Taxable value', money(d.taxableValue)]];
  if (d.supplyType === 'INTRA_STATE' && d.cgst + d.sgst > 0) {
    totals.push(['CGST', money(d.cgst)], ['SGST', money(d.sgst)]);
  } else if (d.igst > 0) totals.push(['IGST', money(d.igst)]);
  if (d.pureAgentLines.length) totals.push(['Pure agent reimbursements', money(d.pureAgentLines.reduce((a, p) => a + p.amount, 0))]);
  totals.push([`${d.title === 'CREDIT NOTE' ? 'Credit note' : 'Invoice'} total`, money(d.grossTotal), true]);
  if (d.tds.applies) totals.push(['Less: expected TDS', `- ${money(d.tds.amount)}`], ['Net payable', money(d.netReceivable), true]);
  for (const [k, v, strong] of totals) {
    const f = strong ? bold : reg;
    draw(page, f, k, R - 250, y, strong ? 11 : 10);
    draw(page, f, v, R - width(f, v, strong ? 11 : 10), y, strong ? 11 : 10);
    y -= strong ? 17 : 14;
  }
  y -= 2;
  wrap(reg, d.amountInWords, 9, R - M).forEach((t) => (draw(page, reg, t, M, y, 9, muted), (y -= 12)));
  if (d.tds.applies) {
    wrap(reg, `TDS under ${d.tds.label} is calculated on the fee before GST (CBDT Circular 23/2017). Please deduct it on the fee only.`, 8, R - M).forEach((t) => (draw(page, reg, t, M, y, 8, muted), (y -= 10)));
  }
  y -= 10;

  // ---- payment block
  const boxTop = y;
  const boxH = 132;
  page.drawRectangle({ x: M, y: boxTop - boxH, width: R - M, height: boxH, borderColor: rgb(0.75, 0.78, 0.82), borderWidth: 0.8, color: rgb(0.97, 0.98, 0.99) });
  let px = M + 12;
  let py = boxTop - 18;
  draw(page, bold, 'HOW TO PAY', px, py, 8, muted);
  py -= 16;
  if (d.payment.upiUri) {
    const png = await QRCode.toBuffer(d.payment.upiUri, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
    const img = await pdf.embedPng(png);
    page.drawImage(img, { x: px, y: boxTop - boxH + 10, width: 92, height: 92 });
    px += 106;
    draw(page, bold, 'Pay by UPI — zero fee', px, py, 10);
    py -= 13;
    draw(page, reg, 'Scan with GPay, PhonePe or Paytm. Amount and invoice number are filled in.', px, py, 8.5, muted);
    py -= 12;
    if (d.payment.vpa) draw(page, reg, `UPI ID: ${d.payment.vpa}`, px, py, 9);
    py -= 16;
  } else if (d.payment.primary === 'NEFT_RTGS') {
    draw(page, bold, 'Pay by NEFT / RTGS', px, py, 10);
    py -= 13;
    draw(page, reg, 'For amounts above ₹1,00,000 please use a bank transfer.', px, py, 8.5, muted);
    py -= 16;
  }
  if (d.payment.bank) {
    draw(page, bold, 'Bank transfer', px, py, 9);
    py -= 12;
    draw(page, reg, `${d.payment.bank.accountName} · A/c ${d.payment.bank.accountNumber} · IFSC ${d.payment.bank.ifsc}`, px, py, 9);
    py -= 12;
  }
  y = boxTop - boxH - 16;

  // ---- MSME and notes
  if (d.msme.eligible && d.msme.clause) wrap(reg, d.msme.clause, 8, R - M).forEach((t) => (draw(page, reg, t, M, y, 8, muted), (y -= 10)));
  if (d.reason) wrap(reg, `Reason: ${d.reason}`, 8.5, R - M).forEach((t) => (draw(page, reg, t, M, y, 8.5), (y -= 11)));
  for (const n of d.notes) wrap(reg, n, 8, R - M).forEach((t) => (draw(page, reg, t, M, y, 8, muted), (y -= 10)));
  draw(page, reg, 'Generated by StageLedger', M, 28, 7.5, muted);

  return pdf.save({ useObjectStreams: true });
}
