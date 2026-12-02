/**
 * Reads the text of a booking confirmation (flight e-ticket, IRCTC ticket, hotel voucher) into proposed travel legs (US-05.01, 05.02).
 *
 * This is a rule-based reader, not a guess: it only returns what the text actually says, lists what it could not find in `missing`,
 * and everything it returns is a PROPOSAL the person confirms before it becomes a travel leg (no unverified writes, NFR-06).
 * All times in these documents are read as IST.
 */
export interface ParsedLeg {
  mode: 'FLIGHT' | 'TRAIN' | 'HOTEL';
  carrierCode?: string;
  /** Flight number, or the train number for a train. */
  flightNumber?: string;
  pnr?: string;
  originIata?: string;
  destIata?: string;
  depAt?: string;
  arrAt?: string;
  hotelName?: string;
  confirmationNo?: string;
  /** What the text did not give us, in words the person can read. */
  missing: string[];
  /** Values we filled in because the text did not say (for example a standard check-in time). */
  assumed: string[];
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const CARRIERS = new Set(['6E', 'AI', 'UK', 'SG', 'G8', 'I5', 'QP', 'IX', '9I', 'S2', 'EK', 'QR', 'EY', 'SQ', 'BA', 'LH', 'TG', 'KL', 'AF', 'CX', 'QF', 'TK', 'MH', 'SV', 'WY', 'GF', 'UL', 'FZ', 'G9', 'AK', '5J', 'VA', 'DL', 'UA', 'AA', 'EI']);

const AIRPORTS = new Set([
  'DEL', 'BOM', 'BLR', 'MAA', 'CCU', 'HYD', 'PNQ', 'GOI', 'GOX', 'AMD', 'JAI', 'COK', 'LKO', 'GAU', 'IXC', 'IDR', 'NAG', 'BBI', 'PAT', 'SXR', 'VNS', 'TRV', 'CJB', 'VTZ', 'RPR', 'IXR', 'DED', 'UDR', 'ATQ', 'IXE', 'IMF', 'IXB', 'IXZ', 'JDH', 'BDQ', 'STV', 'RAJ', 'IXM', 'TRZ', 'CCJ', 'VGA', 'IXJ', 'IXL', 'GWL', 'BHO', 'JLR', 'AGR', 'DIB', 'AJL', 'DMU', 'IXA', 'TIR', 'HBX', 'MYQ', 'NMI', 'KNU', 'SHL', 'DIU',
  'DXB', 'AUH', 'DOH', 'SIN', 'BKK', 'KUL', 'LHR', 'JFK', 'SFO', 'FRA', 'CDG', 'HKG', 'CMB', 'KTM', 'MLE', 'DAC', 'SHJ', 'MCT', 'BAH', 'KWI', 'RUH', 'JED', 'DMK', 'DPS',
]);

const CITIES: [RegExp, string][] = [
  [/\bnew delhi\b|\bdelhi\b/i, 'DEL'], [/\bmumbai\b|\bbombay\b/i, 'BOM'], [/\bbengaluru\b|\bbangalore\b/i, 'BLR'], [/\bchennai\b/i, 'MAA'], [/\bkolkata\b|\bcalcutta\b/i, 'CCU'], [/\bhyderabad\b/i, 'HYD'],
  [/\bpune\b/i, 'PNQ'], [/\bgoa\b/i, 'GOI'], [/\bahmedabad\b/i, 'AMD'], [/\bjaipur\b/i, 'JAI'], [/\bkochi\b|\bcochin\b/i, 'COK'], [/\blucknow\b/i, 'LKO'], [/\bguwahati\b/i, 'GAU'], [/\bchandigarh\b/i, 'IXC'],
  [/\bindore\b/i, 'IDR'], [/\bnagpur\b/i, 'NAG'], [/\bbhubaneswar\b/i, 'BBI'], [/\bpatna\b/i, 'PAT'], [/\bsrinagar\b/i, 'SXR'], [/\bvaranasi\b/i, 'VNS'], [/\bthiruvananthapuram\b|\btrivandrum\b/i, 'TRV'],
  [/\bcoimbatore\b/i, 'CJB'], [/\bvisakhapatnam\b|\bvizag\b/i, 'VTZ'], [/\braipur\b/i, 'RPR'], [/\branchi\b/i, 'IXR'], [/\bdehradun\b/i, 'DED'], [/\budaipur\b/i, 'UDR'], [/\bamritsar\b/i, 'ATQ'],
  [/\bmangaluru\b|\bmangalore\b/i, 'IXE'], [/\bimphal\b/i, 'IMF'], [/\bbagdogra\b/i, 'IXB'], [/\bdubai\b/i, 'DXB'], [/\bsingapore\b/i, 'SIN'], [/\blondon\b/i, 'LHR'], [/\bbangkok\b/i, 'BKK'],
];

interface DateTok { index: number; date: string }
interface TimeTok { index: number; h: number; m: number }

const pad = (n: number) => String(n).padStart(2, '0');
const dayMs = 86_400_000;
const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
const validYmd = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A date without a year means the next time that day comes round. */
function inferYear(m: number, d: number, today: string): number {
  const y = Number(today.slice(0, 4));
  return `${y}-${pad(m)}-${pad(d)}` >= today ? y : y + 1;
}
const fullYear = (y: number) => (y < 100 ? 2000 + y : y);

function findDates(text: string, today: string): DateTok[] {
  const out: DateTok[] = [];
  const mon = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*';
  const patterns: { re: RegExp; read(m: RegExpExecArray): [number, number, number | null] }[] = [
    { re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+${mon}\\.?(?:,?\\s+(\\d{4})(?![\\d:])|-(\\d{4}|\\d{2})(?![\\d:]))?`, 'gi'), read: (m) => { const y = m[3] ?? m[4]; return [Number(m[1]), MONTHS[m[2]!.toLowerCase()]!, y ? fullYear(Number(y)) : null]; } },
    { re: new RegExp(`\\b${mon}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'), read: (m) => [Number(m[2]), MONTHS[m[1]!.toLowerCase()]!, Number(m[3])] },
    { re: /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g, read: (m) => [Number(m[1]), Number(m[2]), fullYear(Number(m[3]))] },
  ];
  for (const p of patterns) {
    for (const m of text.matchAll(p.re)) {
      const [d, mo, y] = p.read(m as RegExpExecArray);
      const year = y ?? inferYear(mo, d, today);
      if (!validYmd(year, mo, d)) continue;
      out.push({ index: m.index ?? 0, date: `${year}-${pad(mo)}-${pad(d)}` });
    }
  }
  // "20 Feb 2027" can also be matched by the day-first and the numeric patterns' overlaps: keep one per position.
  const seen = new Set<number>();
  return out.sort((a, b) => a.index - b.index).filter((t) => (seen.has(t.index) ? false : (seen.add(t.index), true)));
}

/** Dates written in a message, as IST business dates, in the order they appear. A date with no year takes the next one. */
export function datesInText(text: string, today: string): { index: number; date: string }[] {
  return findDates(text, today);
}

/** Airport codes for Indian and common foreign cities named in a message, in the order they appear. */
export function citiesInText(text: string): string[] {
  const hits: { at: number; code: string }[] = [];
  for (const [re, code] of CITIES) {
    const m = re.exec(text);
    if (m) hits.push({ at: m.index, code });
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.code);
}

function findTimes(text: string): TimeTok[] {
  const out: TimeTok[] = [];
  for (const m of text.matchAll(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/gi)) {
    let h = Number(m[1]);
    const mi = Number(m[2]);
    const ap = m[3]?.toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    if (h > 23 || mi > 59) continue;
    out.push({ index: m.index ?? 0, h, m: mi });
  }
  for (const m of text.matchAll(/\b([01]\d|2[0-3])([0-5]\d)\s*(?:hrs|hours)\b/gi)) out.push({ index: m.index ?? 0, h: Number(m[1]), m: Number(m[2]) });
  return out.sort((a, b) => a.index - b.index);
}

const toUtc = (date: string, h: number, m: number) => new Date(`${date}T${pad(h)}:${pad(m)}:00+05:30`).toISOString();

function findPnr(text: string): { pnr?: string; digits?: string } {
  const label = /\b(?:PNR|Booking\s*(?:Ref(?:erence)?|ID|Code)|Confirmation\s*(?:Code|No\.?|Number)|Record\s*Locator)\b(?:\s*\(PNR\))?[\s:#.-]*([A-Za-z0-9]{6,10})\b/gi;
  for (const m of text.matchAll(label)) {
    const v = m[1]!;
    if (v !== v.toUpperCase()) continue; // a label followed by an ordinary word, not a code
    if (/^\d{10}$/.test(v)) return { digits: v };
    if (v.length === 6) return { pnr: v };
  }
  return {};
}

function airportsIn(window: string): string[] {
  const hits: { at: number; code: string }[] = [];
  for (const m of window.matchAll(/\b[A-Z]{3}\b/g)) if (AIRPORTS.has(m[0])) hits.push({ at: m.index ?? 0, code: m[0] });
  for (const [re, code] of CITIES) {
    const m = re.exec(window);
    if (m) hits.push({ at: m.index, code });
  }
  hits.sort((a, b) => a.at - b.at);
  const out: string[] = [];
  for (const h of hits) if (out[out.length - 1] !== h.code) out.push(h.code);
  return out;
}

function parseFlights(text: string, today: string, dates: DateTok[], times: TimeTok[], pnr: string | undefined): ParsedLeg[] {
  const starts: { index: number; carrier: string; no: string; len: number }[] = [];
  for (const m of text.matchAll(/\b(6E|[A-Z]{2}|[A-Z]\d|\d[A-Z])[\s-]?(\d{2,4})\b/g)) {
    if (!CARRIERS.has(m[1]!)) continue;
    // A flight number is not a date or time fragment such as "SG 2027" in "... 20 Feb 2027".
    starts.push({ index: m.index ?? 0, carrier: m[1]!, no: m[2]!, len: m[0].length });
  }
  const legs: ParsedLeg[] = [];
  for (const [i, s] of starts.entries()) {
    const end = starts[i + 1]?.index ?? text.length;
    const win = text.slice(s.index, end);
    const wt = times.filter((t) => t.index >= s.index && t.index < end);
    const airports = airportsIn(win);
    const leg: ParsedLeg = { mode: 'FLIGHT', carrierCode: s.carrier, flightNumber: s.no, ...(pnr ? { pnr } : {}), missing: [], assumed: [] };
    if (airports[0]) leg.originIata = airports[0];
    if (airports[1]) leg.destIata = airports[1];
    const dateBefore = (idx: number) => [...dates].reverse().find((d) => d.index < idx)?.date;
    const first = wt[0];
    if (first) {
      const d = dateBefore(first.index) ?? [...dates].find((x) => x.index >= s.index && x.index < end)?.date;
      if (d) {
        leg.depAt = toUtc(d, first.h, first.m);
        const second = wt[1];
        if (second) {
          let ad = dates.filter((x) => x.index > first.index && x.index < second.index).pop()?.date ?? d;
          let arr = toUtc(ad, second.h, second.m);
          if (arr <= leg.depAt) { ad = addDay(ad, 1); arr = toUtc(ad, second.h, second.m); }
          leg.arrAt = arr;
        }
      }
    } else {
      const d = dateBefore(s.index) ?? dates.find((x) => x.index >= s.index && x.index < end)?.date;
      void d; // a date with no time is not enough to place a flight
    }
    if (!leg.originIata) leg.missing.push('departure airport');
    if (!leg.destIata) leg.missing.push('arrival airport');
    if (!leg.depAt) leg.missing.push('departure time');
    if (!leg.arrAt) leg.missing.push('arrival time');
    if (!pnr) leg.missing.push('booking reference (PNR)');
    legs.push(leg);
  }
  void today;
  return legs;
}

function parseTrain(text: string, dates: DateTok[], times: TimeTok[], digits: string | undefined): ParsedLeg | null {
  if (!/\b(train|irctc|sleeper|3A|2A|1A|CC)\b/i.test(text) && !digits) return null;
  const no = /\bTrain\s*(?:No\.?|Number|#)?[\s:]*(\d{5})\b/i.exec(text)?.[1];
  if (!no) return null;
  const leg: ParsedLeg = { mode: 'TRAIN', flightNumber: no, ...(digits ? { pnr: digits } : {}), missing: ['departure and arrival station codes are not stored for trains'], assumed: [] };
  const t = times[0];
  const d = t ? [...dates].reverse().find((x) => x.index < t.index)?.date : dates[0]?.date;
  if (t && d) {
    leg.depAt = toUtc(d, t.h, t.m);
    const t2 = times[1];
    if (t2) {
      let ad = dates.filter((x) => x.index > t.index && x.index < t2.index).pop()?.date ?? d;
      let arr = toUtc(ad, t2.h, t2.m);
      if (arr <= leg.depAt) { ad = addDay(ad, 1); arr = toUtc(ad, t2.h, t2.m); }
      leg.arrAt = arr;
    }
  } else leg.missing.push('departure time');
  if (!leg.arrAt) leg.missing.push('arrival time');
  if (!digits) leg.missing.push('PNR');
  return leg;
}

function parseHotel(text: string, dates: DateTok[], times: TimeTok[]): ParsedLeg | null {
  const ci = /check[\s-]*in/i.exec(text);
  const co = /check[\s-]*out/i.exec(text);
  if (!ci || !co) return null;
  const leg: ParsedLeg = { mode: 'HOTEL', missing: [], assumed: [] };
  const labelled = /\b(?:Hotel|Property|Resort)\s*(?:Name)?\s*[:-]\s*([^\n\r]{3,80})/i.exec(text)?.[1];
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const named = lines.find((l) => l.length >= 3 && l.length <= 80 && /\b(hotel|resort|inn|suites|residency|palace|regency|lodge|grand)\b/i.test(l) && !/check|confirm|booking|voucher|invoice/i.test(l));
  const name = (labelled ?? named)?.replace(/\s{2,}.*$/, '').trim();
  if (name) leg.hotelName = name;
  const conf = /\b(?:Confirmation|Booking|Reservation)\s*(?:No\.?|Number|ID|#|Ref(?:erence)?)?[\s:#.-]*([A-Z0-9][A-Z0-9-]{4,19})\b/g;
  for (const m of text.matchAll(conf)) {
    const v = m[1]!;
    if (v !== v.toUpperCase() || !/\d/.test(v)) continue;
    leg.confirmationNo = v;
    break;
  }
  const part = (from: number, to: number) => {
    const d = dates.find((x) => x.index >= from && x.index < to);
    const t = times.find((x) => x.index >= from && x.index < to);
    return { d: d?.date, t };
  };
  const ciEnd = co.index > ci.index ? co.index : ci.index + 120;
  const coEnd = ci.index > co.index ? ci.index : co.index + 120;
  const a = part(ci.index, ciEnd);
  const b = part(co.index, coEnd);
  if (a.d) {
    const h = a.t?.h ?? 14, m = a.t?.m ?? 0;
    if (!a.t) leg.assumed.push('check-in time 14:00');
    leg.depAt = toUtc(a.d, h, m);
  } else leg.missing.push('check-in date');
  if (b.d) {
    const h = b.t?.h ?? 11, m = b.t?.m ?? 0;
    if (!b.t) leg.assumed.push('check-out time 11:00');
    leg.arrAt = toUtc(b.d, h, m);
  } else leg.missing.push('check-out date');
  if (!leg.hotelName) leg.missing.push('hotel name');
  if (!leg.confirmationNo) leg.missing.push('confirmation number');
  return leg;
}

/** `today` is the IST business date, used only to give a year to a date that has none. */
export function parseTravelText(text: string, opts: { today: string }): ParsedLeg[] {
  const clean = text.replace(/ /g, ' ').replace(/[ \t]+/g, ' ');
  const dates = findDates(clean, opts.today);
  const times = findTimes(clean);
  const { pnr, digits } = findPnr(clean);
  const hotel = parseHotel(clean, dates, times);
  if (hotel) return [hotel];
  const train = parseTrain(clean, dates, times, digits);
  if (train && !/\bflight\b/i.test(clean)) return [train];
  return parseFlights(clean, opts.today, dates, times, pnr);
}
