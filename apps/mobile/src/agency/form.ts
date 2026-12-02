import type { SlotIn, StopIn } from './types';

const IST = '+05:30';
const CITY = /^[A-Za-z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** "2027-02-01 BOM Blue Frog 250000" per line: date, city code, venue words, optional fee in rupees as the last number after a "Rs". */
export function parseStops(text: string): { stops: StopIn[]; error: string | null } {
  const stops: StopIn[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const m = line.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!m || !DATE.test(m[1] as string) || !CITY.test(m[2] as string)) return { stops: [], error: `Line ${i + 1}: write it as date, city code, venue (for example 2027-02-01 BOM Blue Frog).` };
    let rest = (m[3] ?? '').trim();
    let feePaise: number | undefined;
    const fee = rest.match(/\s*Rs\.?\s*([\d,]+)\s*$/i);
    if (fee) {
      feePaise = Number((fee[1] as string).replace(/,/g, '')) * 100;
      rest = rest.slice(0, fee.index).trim();
    }
    stops.push({ eventDate: m[1] as string, cityIata: (m[2] as string).toUpperCase(), ...(rest ? { venueName: rest } : {}), ...(feePaise !== undefined ? { feePaise } : {}) });
  }
  if (!stops.length) return { stops: [], error: 'Add at least one stop.' };
  return { stops, error: null };
}

/** An IST wall-clock time on a date as an instant. `dayOffset` 1 is after midnight. */
export function istInstant(date: string, hhmm: string, dayOffset = 0): string | null {
  const t = hhmm.match(TIME);
  if (!t || !DATE.test(date)) return null;
  const base = new Date(`${date}T${(t[1] as string).padStart(2, '0')}:${t[2]}:00${IST}`);
  return new Date(base.getTime() + dayOffset * 86_400_000).toISOString();
}

/** "Main | Aarav | 15:00-16:00" per line, IST. A time that is earlier than the one before it counts as after midnight. */
export function parseSlots(text: string, date: string): { slots: SlotIn[]; error: string | null } {
  const slots: SlotIn[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const parts = line.split('|').map((p) => p.trim());
    const range = (parts[2] ?? '').match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
    if (parts.length !== 3 || !parts[0] || !parts[1] || !range) return { slots: [], error: `Line ${i + 1}: write it as stage | act | 15:00-16:00.` };
    const s = istInstant(date, range[1] as string);
    let dayOffset = 0;
    let e = istInstant(date, range[2] as string);
    if (!s || !e) return { slots: [], error: `Line ${i + 1}: that is not a valid time.` };
    if (Date.parse(e) <= Date.parse(s)) { dayOffset = 1; e = istInstant(date, range[2] as string, dayOffset); }
    slots.push({ stage: parts[0], act: parts[1], startAt: s, endAt: e as string });
  }
  return { slots, error: null };
}
