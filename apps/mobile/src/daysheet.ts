import { checkBaggage, formatDateIN, formatINR, formatTimeIST, type BaggageCheck, type GearItem, type Paise } from '@stageledger/domain';

/**
 * Day Sheet view-model (US-04.01, 04.04, 04.05, 05.06). Pure and offline-friendly: everything here is
 * computed on-device from the locally synced gig, so it works in Airplane Mode.
 */

export interface DaySheetEntry {
  at: string; // ISO instant
  label: string;
  detail?: string;
  kind: 'TRAVEL' | 'LOGISTICS' | 'SHOW' | 'CURFEW';
  /** Critical field changed since the crew last acknowledged (US-04.05). */
  changedFrom?: string;
}

export interface Gig {
  id: string;
  title: string;
  venue: string;
  eventDate: string;
  pocName: string;
  pocPhone: string;
  grossFee?: Paise; // masked (undefined) for ROLE_CREW
  curfewAt: string;
  setStartAt: string;
  setEndAt: string;
  entries: DaySheetEntry[];
  carrierCode: string;
  gear: GearItem[];
}

export interface DaySheetView {
  title: string;
  subtitle: string;
  rows: { time: string; label: string; detail?: string; kind: DaySheetEntry['kind']; changed: boolean; was?: string }[];
  curfew: { time: string; setWindowMinutes: number; wrapUpCue: string; setOverrunsCurfew: boolean };
  baggage: BaggageCheck;
  fee?: string;
}

export function buildDaySheet(gig: Gig): DaySheetView {
  const rows = [...gig.entries]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((e) => ({
      time: formatTimeIST(e.at),
      label: e.label,
      detail: e.detail,
      kind: e.kind,
      changed: !!e.changedFrom,
      was: e.changedFrom ? formatTimeIST(e.changedFrom) : undefined,
    }));
  const setWindowMinutes = Math.round((Date.parse(gig.curfewAt) - Date.parse(gig.setStartAt)) / 60_000);
  const wrapUp = new Date(Date.parse(gig.setEndAt) - 15 * 60_000).toISOString();
  return {
    title: gig.title,
    subtitle: `${formatDateIN(gig.eventDate)} · ${gig.venue}`,
    rows,
    curfew: {
      time: formatTimeIST(gig.curfewAt),
      setWindowMinutes,
      wrapUpCue: formatTimeIST(wrapUp),
      setOverrunsCurfew: Date.parse(gig.setEndAt) > Date.parse(gig.curfewAt),
    },
    baggage: checkBaggage(gig.carrierCode, gig.gear),
    fee: gig.grossFee === undefined ? undefined : formatINR(gig.grossFee),
  };
}

export function formatKg(grams: number): string {
  return `${(grams / 1000).toFixed(1)} kg`;
}

/** Sample data mirroring the prototype's Pune Arena Afterparty, until PowerSync delivers real gigs (US-00.07). */
export const sampleGig: Gig = {
  id: 'gig-pune',
  title: 'Pune Arena Afterparty',
  venue: 'Mahalaxmi Lawns Arena Stage 2, Kharadi, Pune',
  eventDate: '2026-12-14',
  pocName: 'Vikram Sethi',
  pocPhone: '+919820144910',
  curfewAt: '2026-12-14T16:30:00.000Z', // 22:00 IST
  setStartAt: '2026-12-14T15:00:00.000Z', // 20:30 IST
  setEndAt: '2026-12-14T16:15:00.000Z', // 21:45 IST
  carrierCode: '6E',
  gear: [
    { name: 'Fender Stratocaster ATA hardcase', weightGrams: 11_500 },
    { name: 'Quad Cortex pedalboard', weightGrams: 8_000, lithiumOrPedalboard: true },
  ],
  entries: [
    { at: '2026-12-14T04:45:00.000Z', label: 'Flight departure (BLR T1)', detail: 'IndiGo 6E-6142 · PNR K8M4QP', kind: 'TRAVEL' },
    { at: '2026-12-14T07:00:00.000Z', label: 'Airport pickup & hotel check-in', detail: 'Hyatt Regency Pune', kind: 'TRAVEL' },
    { at: '2026-12-14T10:00:00.000Z', label: 'Venue load-in & backline check', detail: 'Artist Gate B · Stage manager Neeraj', kind: 'LOGISTICS' },
    { at: '2026-12-14T10:45:00.000Z', label: 'Soundcheck & line check', detail: '45 min slot', kind: 'LOGISTICS', changedFrom: '2026-12-14T11:30:00.000Z' },
    { at: '2026-12-14T15:00:00.000Z', label: 'Showtime — headline set', detail: '75 min set', kind: 'SHOW' },
    { at: '2026-12-14T16:30:00.000Z', label: 'Hard municipal curfew', detail: 'PA power-down mandatory', kind: 'CURFEW' },
  ],
};
