import fontkit from '@pdf-lib/fontkit';
import { formatDateIN, type DemandNotice } from '@stageledger/domain';
import { PDFDocument, rgb } from 'pdf-lib';
import { draw, loadFonts, wrap, type Face } from './pdf.js';

/** The s.15/16 payment notice (05_Legal_Demand_Notice.pdf): one A4 page, plain wording, the buyer's name on top. */
export async function renderNoticePdf(n: DemandNotice, from: { name: string; address: string; udyam: string }, asOf: string, invoiceNumber: string): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Payment notice ${invoiceNumber}`);
  pdf.setProducer('StageLedger');
  pdf.setCreationDate(new Date(`${asOf}T00:00:00Z`));
  pdf.setModificationDate(new Date(`${asOf}T00:00:00Z`));
  const reg: Face = { base: await pdf.embedFont(fx.latin, { subset: true }), rupee: await pdf.embedFont(fx.ext, { subset: true }) };
  const bold: Face = { base: await pdf.embedFont(fx.latinBold, { subset: true }), rupee: await pdf.embedFont(fx.extBold, { subset: true }) };
  const page = pdf.addPage([595, 842]);
  const M = 56;
  const max = 595 - 2 * M;
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.4, 0.42, 0.47);
  let y = 780;
  const para = (face: Face, text: string, size: number, gap = 10, color = ink) => {
    for (const line of wrap(face, text, size, max)) {
      draw(page, face, line, M, y, size, color);
      y -= size + 4;
    }
    y -= gap;
  };

  para(bold, from.name, 14, 2);
  para(reg, from.address, 9, 2, muted);
  para(reg, `Udyam registration: ${from.udyam}`, 9, 18, muted);
  para(reg, `Date: ${formatDateIN(asOf)}`, 10, 12);
  para(bold, 'To', 10, 0);
  para(reg, n.to, 10, 14);
  para(bold, `Subject: ${n.subject}`, 11, 14);
  para(reg, n.cover, 10.5, 12);
  for (const d of n.details) para(reg, d, 10.5, 8);
  y -= 14;
  para(reg, 'Yours faithfully,', 10.5, 22);
  para(bold, from.name, 10.5, 0);
  return pdf.save();
}
