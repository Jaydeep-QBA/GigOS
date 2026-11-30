import { parseDob } from '../auth/validation';
import type { NewGigPayload } from './gigs-api';

/** Add-gig form → API payload, with friendly validation (US-03.02). Dates are typed DD/MM/YYYY, times as HH:MM (IST). */

export interface GigForm {
  workspaceId: string;
  title: string;
  dateInput: string;
  cityIata: string;
  venueName: string;
  status: 'INQUIRY' | 'FIRST_HOLD' | 'SECOND_HOLD' | 'CONFIRMED';
  soundcheck: string;
  setStart: string;
  curfew: string;
  feeRupees: string;
  landed: boolean;
}

export type FormErrors = Partial<Record<'title' | 'date' | 'city' | 'soundcheck' | 'setStart' | 'curfew' | 'fee', string>>;

const hhmm = (s: string) => {
  const m = s.trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m) return null;
  const [h, mi] = [Number(m[1]), Number(m[2])];
  return h < 24 && mi < 60 ? `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}` : null;
};

/** IST wall-clock time on a date → ISO instant with the +05:30 offset. */
export function istInstant(isoDate: string, time: string): string | null {
  const t = hhmm(time);
  return t ? `${isoDate}T${t}:00+05:30` : null;
}

export function buildNewGig(f: GigForm): { ok: true; payload: NewGigPayload } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {};
  const date = parseDob(f.dateInput);
  if (!f.title.trim()) errors.title = 'Enter a title';
  if (!date) errors.date = 'Enter the date as DD/MM/YYYY';
  if (f.cityIata.trim() && !/^[A-Za-z]{3}$/.test(f.cityIata.trim())) errors.city = 'Use the 3-letter airport code, e.g. BOM';
  for (const [k, v] of [['soundcheck', f.soundcheck], ['setStart', f.setStart], ['curfew', f.curfew]] as const) {
    if (v.trim() && !hhmm(v)) errors[k] = 'Use HH:MM, e.g. 19:30';
  }
  let fee: number | undefined;
  if (f.feeRupees.trim()) {
    const n = Number(f.feeRupees.replace(/,/g, ''));
    if (!Number.isFinite(n) || n < 0) errors.fee = 'Enter the fee in rupees';
    else fee = Math.round(n * 100);
  }
  if (Object.keys(errors).length || !date) return { ok: false, errors };

  const at = (s: string) => (s.trim() ? (istInstant(date, s) ?? undefined) : undefined);
  const payload: NewGigPayload = {
    workspaceId: f.workspaceId,
    title: f.title.trim(),
    status: f.status,
    eventDate: date,
    cityIata: f.cityIata.trim() ? f.cityIata.trim().toUpperCase() : undefined,
    venueName: f.venueName.trim() || undefined,
    soundcheckAt: at(f.soundcheck),
    setStartAt: at(f.setStart),
    curfewAt: at(f.curfew),
    grossFeePaise: fee,
    dealStructure: fee === undefined ? undefined : f.landed ? 'LANDED' : 'PLUS_TRAVEL',
  };
  return { ok: true, payload };
}
