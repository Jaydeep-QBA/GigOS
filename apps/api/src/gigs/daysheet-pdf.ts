import fontkit from '@pdf-lib/fontkit';
import { formatDateIN, formatINR, formatTimeIST } from '@stageledger/domain';
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import { draw, loadFonts, wrap, type Face } from '../invoicing/pdf.js';
import type { DaySheet } from './daysheet.js';

/**
 * A one-file Day Sheet for sharing (US-04.03). It is built from the same role-masked sheet the app shows, so a crew export can
 * never carry the gross fee: only managers get the fee, and everyone else gets their own payout.
 */
export async function renderDaySheetPdf(s: DaySheet, generatedAt: Date): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Day Sheet: ${s.gig.title}`);
  pdf.setProducer('StageLedger');
  pdf.setCreationDate(generatedAt);
  pdf.setModificationDate(generatedAt);
  const reg: Face = { base: await pdf.embedFont(fx.latin, { subset: true }), rupee: await pdf.embedFont(fx.ext, { subset: true }) };
  const bold: Face = { base: await pdf.embedFont(fx.latinBold, { subset: true }), rupee: await pdf.embedFont(fx.extBold, { subset: true }) };
  const M = 50;
  const max = 595 - 2 * M;
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.4, 0.42, 0.47);
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = pdf.addPage([595, 842]); y = 790; };
  const para = (face: Face, text: string, size: number, gap = 4, color = ink, indent = 0) => {
    for (const line of wrap(face, text, size, max - indent)) {
      if (y < 60) newPage();
      draw(page, face, line, M + indent, y, size, color);
      y -= size + 3;
    }
    y -= gap;
  };
  const g = s.gig;
  newPage();
  para(bold, g.title, 18, 2);
  para(reg, `${formatDateIN(g.eventDate)}${g.venueName ? `. ${g.venueName}` : ''}${g.cityIata ? `, ${g.cityIata}` : ''}`, 11, 2);
  para(reg, `${g.workspaceName}. Version ${s.version}. Prepared ${formatDateIN(generatedAt.toISOString().slice(0, 10))}`, 9, 12, muted);

  para(bold, 'Timeline', 12, 4);
  for (const t of s.timeline) {
    para(bold, `${formatTimeIST(t.at)}  ${t.label}`, 10.5, 1);
    if (t.detail) para(reg, t.detail, 9.5, 3, muted, 12);
  }
  y -= 6;

  if (s.travel.length) {
    para(bold, 'Travel', 12, 4);
    for (const l of s.travel) {
      const what = l.mode === 'HOTEL' ? `Hotel: ${l.hotelName ?? ''}` : `${l.mode === 'FLIGHT' ? 'Flight' : l.mode === 'TRAIN' ? 'Train' : 'Cab'} ${[l.carrierCode, l.flightNumber].filter(Boolean).join(' ')} ${l.originIata ?? ''} to ${l.destIata ?? ''}`.replace(/\s+/g, ' ');
      para(reg, `${what}${l.depAt ? `. ${formatTimeIST(l.depAt)}` : ''}${l.pnr ? `. PNR ${l.pnr}` : ''}${l.confirmationNo ? `. Confirmation ${l.confirmationNo}` : ''}`, 10, 3);
    }
    y -= 6;
  }

  const details = [g.pocName && `Contact: ${g.pocName}${g.pocPhone ? `, ${g.pocPhone}` : ''}`, g.dressCode && `Dress: ${g.dressCode}`, g.hospitalityNotes && `Hospitality: ${g.hospitalityNotes}`].filter(Boolean) as string[];
  if (details.length) {
    para(bold, 'On the day', 12, 4);
    for (const d of details) para(reg, d, 10, 3);
    y -= 6;
  }

  if (s.rider) {
    para(bold, `Tech rider: ${s.rider.riderName}, version ${s.rider.version} (${s.rider.label})`, 12, 4);
    for (const c of s.rider.inputList) para(reg, `${c.channel}. ${[c.source, c.mic, c.stand].filter(Boolean).join(', ')}`, 9.5, 1, ink, 8);
    for (const q of s.rider.requirements) para(reg, `Venue provides: ${q}`, 9.5, 1, muted, 8);
    y -= 6;
  }

  if (s.canManage) {
    if (g.grossFeePaise != null) para(reg, `Fee: ${formatINR(g.grossFeePaise)}`, 10, 4, muted);
  } else if (g.myPayoutPaise != null && g.myPayoutPaise > 0) {
    para(bold, `Your fee: ${formatINR(g.myPayoutPaise)}`, 11, 4);
  }
  return pdf.save();
}
