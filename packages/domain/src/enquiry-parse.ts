/**
 * Reads a booking enquiry typed or forwarded as plain text ("Wedding sangeet in Jaipur on 14 Feb, budget 1.5 lakh") into a draft gig
 * (EP-02). Rule-based: it returns only what the message says, lists what is missing, and the draft is a PROPOSAL the artist approves.
 * It does not read voice notes, photos or documents.
 */
import { citiesInText, datesInText } from './travel-parse.js';

export interface ParsedEnquiry {
  /** True when the message is plausibly a booking enquiry (a date, and a fee, a place or a kind of event). */
  looksLikeEnquiry: boolean;
  title: string;
  category: string;
  eventDate?: string;
  cityIata?: string;
  venueName?: string;
  /** The fee the sender mentioned, in paise. */
  grossFeePaise?: number;
  /** How long they want the artist to play, in minutes. */
  setMinutes?: number;
  missing: string[];
}

const CATEGORY: [RegExp, string, string][] = [
  [/\b(wedding|sangeet|shaadi|reception|mehendi|baraat)\b/i, 'WEDDING', 'Wedding'],
  [/\b(corporate|company|annual day|product launch|conference|offsite|townhall)\b/i, 'CORPORATE', 'Corporate event'],
  [/\b(college|campus|university|fest|cultural)\b/i, 'COLLEGE', 'College fest'],
  [/\b(festival)\b/i, 'FESTIVAL', 'Festival'],
  [/\b(club|lounge|pub|bar|nightclub|resto)\b/i, 'CLUB', 'Club night'],
  [/\b(studio|recording|session|jingle)\b/i, 'STUDIO_SESSION', 'Studio session'],
  [/\b(private|birthday|anniversary|house party|party)\b/i, 'PRIVATE', 'Private event'],
];

const INTENT = /\b(gig|show|book(?:ing)?|available|availability|perform(?:ance)?|event|concert|live|band|dj|set|budget|quote|rates?)\b/i;

/** "₹1,50,000", "Rs 75k", "1.5 lakh", "2L", "budget 150000" → paise. Takes the first amount that follows a money word or sign. */
export function feeInText(text: string): number | undefined {
  const unit = (u: string | undefined): number => {
    const x = (u ?? '').toLowerCase();
    if (x === 'k') return 1_000;
    if (x === 'l' || x === 'lakh' || x === 'lac' || x === 'lakhs' || x === 'lacs') return 100_000;
    if (x === 'cr' || x === 'crore' || x === 'crores') return 10_000_000;
    return 1;
  };
  const toPaise = (n: string, u: string | undefined) => Math.round(Number(n.replace(/,/g, '')) * unit(u) * 100);
  const sign = /(?:₹|\brs\.?|\binr\b)\s*([\d,]+(?:\.\d+)?)\s*(k|lakhs?|lacs?|l|crores?|cr)?\b/i.exec(text);
  if (sign) return toPaise(sign[1]!, sign[2]);
  const word = /\b(?:budget|fee|fees|pay|paying|offer(?:ing)?|rate|quote|amount|for)\b[^\d\n]{0,20}([\d,]+(?:\.\d+)?)\s*(k|lakhs?|lacs?|l|crores?|cr)?\b/i.exec(text);
  if (word && (word[2] || Number(word[1]!.replace(/,/g, '')) >= 1000)) return toPaise(word[1]!, word[2]);
  const bare = /\b([\d.]+)\s*(k|lakhs?|lacs?|l)\b/i.exec(text);
  if (bare) return toPaise(bare[1]!, bare[2]);
  return undefined;
}

export function parseEnquiry(text: string, opts: { today: string }): ParsedEnquiry {
  const t = text.replace(/ /g, ' ').trim();
  // A date with no year that fell in the last two months is the past ("thanks for the show on 5 Jan"), not next year.
  const lookBack = new Date(Date.parse(`${opts.today}T00:00:00Z`) - 60 * 86_400_000).toISOString().slice(0, 10);
  const date = datesInText(t, lookBack).find((d) => d.date >= opts.today)?.date;
  const city = citiesInText(t)[0];
  const cat = CATEGORY.find(([re]) => re.test(t));
  const fee = feeInText(t);
  const venue = /\bat\s+(?:the\s+)?([A-Z][A-Za-z0-9&'.-]*(?:\s+[A-Z][A-Za-z0-9&'.-]*){0,4})(?=[,.\n]|\s+(?:on|for|in|from|at)\b|$)/.exec(t)?.[1];
  const mins = /\b(\d{2,3})\s*(?:min(?:ute)?s?|mins)\b/i.exec(t)?.[1];
  const hours = /\b(\d(?:\.\d)?)\s*(?:hours?|hrs?)\b/i.exec(t)?.[1];
  const setMinutes = mins ? Number(mins) : hours ? Math.round(Number(hours) * 60) : undefined;

  const category = cat?.[1] ?? 'OTHER';
  const base = cat?.[2] ?? 'Enquiry';
  const title = `${base}${city ? ` ${city}` : ''}${venue ? ` · ${venue}` : ''}`.trim();
  const looksLikeEnquiry = !!date && (!!fee || !!cat || !!city || INTENT.test(t));
  const missing: string[] = [];
  if (!date) missing.push('date');
  if (!city && !venue) missing.push('city or venue');
  if (fee === undefined) missing.push('fee');
  return {
    looksLikeEnquiry, title, category,
    ...(date ? { eventDate: date } : {}),
    ...(city ? { cityIata: city } : {}),
    ...(venue ? { venueName: venue } : {}),
    ...(fee !== undefined ? { grossFeePaise: fee } : {}),
    ...(setMinutes ? { setMinutes } : {}),
    missing,
  };
}
