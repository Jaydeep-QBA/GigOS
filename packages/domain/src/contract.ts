import { formatDateIN } from './dates.js';
import { formatINR, type Paise } from './money.js';

/**
 * Performance and studio-session contracts under the Indian Contract Act, 1872 (US-09.05).
 *
 * The legal wording is fixed in the template and carries a version. The artist can change only the VALUES (percentages,
 * days, minutes), never the sentences. The template text below is a DRAFT until a lawyer has vetted it (plan gate G9):
 * every document says so in its footer until CONTRACT_TEMPLATE_VETTED is set to true.
 */
export const CONTRACT_TEMPLATE_VERSION = 'contract-v0.1-draft';
export const CONTRACT_TEMPLATE_VETTED = false;

export type ContractKind = 'PERFORMANCE' | 'STUDIO_SESSION';

export interface CancellationTier {
  /** The tier applies when the cancellation is made at least this many days before the event. */
  minDaysBefore: number;
  /** Percentage of the fee that is payable. */
  feePercent: number;
}

export interface ContractClauses {
  advancePercent: number;
  /** Days after the event by which the balance is due. 0 means on the day. */
  balanceDueDays: number;
  /** Ordered from the earliest tier (most days before) to the last-minute tier (0 days). */
  cancellation: CancellationTier[];
  soundcheckMinutes: number;
  /** Whether a replacement ("dep") may play with the promoter's consent. */
  subPolicy: 'WITH_CONSENT' | 'NOT_ALLOWED';
  /** Whether the promoter may record the performance for the promoter's own promotion (never for sale). */
  recordingForPromotion: boolean;
  forceMajeure: boolean;
  safeVenue: boolean;
}

export const DEFAULT_CLAUSES: ContractClauses = {
  advancePercent: 50,
  balanceDueDays: 0,
  cancellation: [
    { minDaysBefore: 60, feePercent: 10 },
    { minDaysBefore: 30, feePercent: 25 },
    { minDaysBefore: 7, feePercent: 50 },
    { minDaysBefore: 0, feePercent: 100 },
  ],
  soundcheckMinutes: 60,
  subPolicy: 'WITH_CONSENT',
  recordingForPromotion: false,
  forceMajeure: true,
  safeVenue: true,
};

/** Problems with the values the artist chose, in plain words. Empty when they are fine. */
export function validateClauses(c: ContractClauses): string[] {
  const out: string[] = [];
  const pct = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
  if (!pct(c.advancePercent)) out.push('The advance must be between 0% and 100%');
  if (!Number.isInteger(c.balanceDueDays) || c.balanceDueDays < 0 || c.balanceDueDays > 90) out.push('The balance must be due within 0 to 90 days');
  if (!Number.isInteger(c.soundcheckMinutes) || c.soundcheckMinutes < 0 || c.soundcheckMinutes > 480) out.push('Soundcheck time must be between 0 and 480 minutes');
  if (c.cancellation.length < 2 || c.cancellation.length > 6) out.push('Give between 2 and 6 cancellation steps');
  else {
    c.cancellation.forEach((t) => {
      if (!pct(t.feePercent)) out.push('Each cancellation step must be between 0% and 100%');
      if (!Number.isInteger(t.minDaysBefore) || t.minDaysBefore < 0 || t.minDaysBefore > 730) out.push('Cancellation days must be whole numbers up to 730');
    });
    for (let i = 1; i < c.cancellation.length; i++) {
      const a = c.cancellation[i - 1]!;
      const b = c.cancellation[i]!;
      if (b.minDaysBefore >= a.minDaysBefore) out.push('Cancellation steps must go from the most days before the event down to the last day');
      if (b.feePercent < a.feePercent) out.push('A later cancellation can never cost less than an earlier one');
    }
    if (c.cancellation[c.cancellation.length - 1]!.minDaysBefore !== 0) out.push('The last cancellation step must cover the days right before the event (0 days)');
  }
  return [...new Set(out)];
}

/** What a cancellation made `daysBefore` days before the event costs, in paise. */
export function cancellationFee(clauses: Pick<ContractClauses, 'cancellation'>, daysBefore: number, fee: Paise): { percent: number; amount: Paise } {
  const tier = clauses.cancellation.find((t) => daysBefore >= t.minDaysBefore) ?? clauses.cancellation[clauses.cancellation.length - 1]!;
  return { percent: tier.feePercent, amount: Math.round((fee * tier.feePercent) / 100) };
}

export interface ContractFacts {
  kind: ContractKind;
  artist: { name: string; city?: string | null };
  client: { name: string; contact?: string | null };
  gig: { title: string; eventDate: string; venue?: string | null; loadIn?: string | null; setStart?: string | null; setEnd?: string | null; curfew?: string | null };
  feePaise: Paise;
  feeIncludesTravel: boolean;
}

export interface ContractSection {
  heading: string;
  paragraphs: string[];
}
export interface ContractDoc {
  title: string;
  version: string;
  vetted: boolean;
  intro: string[];
  sections: ContractSection[];
  footer: string;
}

const tierWords = (c: ContractClauses, fee: Paise): string[] =>
  c.cancellation.map((t, i) => {
    const prev = c.cancellation[i - 1];
    const range = i === 0 ? `${t.minDaysBefore} or more days before the event` : t.minDaysBefore === 0 ? `Fewer than ${prev!.minDaysBefore} days before the event` : `${t.minDaysBefore} to ${prev!.minDaysBefore - 1} days before the event`;
    return `${range}: ${t.feePercent}% of the fee (${formatINR(Math.round((fee * t.feePercent) / 100))}).`;
  });

/** The words of the contract: fixed legal sentences with the chosen values filled in. */
export function buildContract(f: ContractFacts, c: ContractClauses): ContractDoc {
  const studio = f.kind === 'STUDIO_SESSION';
  const adv = Math.round((f.feePaise * c.advancePercent) / 100);
  const bal = f.feePaise - adv;
  const when = formatDateIN(f.gig.eventDate);
  const sections: ContractSection[] = [
    {
      heading: '1. The engagement',
      paragraphs: [
        studio
          ? `The Client engages the Artist to perform as a session musician for "${f.gig.title}" on ${when}${f.gig.venue ? ` at ${f.gig.venue}` : ''}.`
          : `The Client engages the Artist to perform at "${f.gig.title}" on ${when}${f.gig.venue ? ` at ${f.gig.venue}` : ''}.`,
        ...(f.gig.loadIn || f.gig.setStart ? [`Timings agreed: ${[f.gig.loadIn && `load-in ${f.gig.loadIn}`, f.gig.setStart && `set start ${f.gig.setStart}`, f.gig.setEnd && `set end ${f.gig.setEnd}`].filter(Boolean).join(', ')}.`] : []),
      ],
    },
    {
      heading: '2. Fee and payment',
      paragraphs: [
        `The fee is ${formatINR(f.feePaise)}${f.feeIncludesTravel ? ', including travel and stay' : ', plus travel and stay arranged or paid for by the Client'}. GST, where applicable, is added at the rate in force.`,
        `${c.advancePercent}% (${formatINR(adv)}) is payable as an advance to confirm the booking. The balance of ${formatINR(bal)} is payable ${c.balanceDueDays === 0 ? 'on the day of the event' : `within ${c.balanceDueDays} days after the event`}.`,
        'The Client deducts tax at source only where the law requires it and gives the Artist the deduction certificate.',
      ],
    },
    {
      heading: '3. Soundcheck and curfew',
      paragraphs: [
        `The Client provides ${c.soundcheckMinutes} minutes of soundcheck before doors open.${f.gig.curfew ? ` The venue curfew is ${f.gig.curfew}.` : ''} The Artist will stop at the agreed set end or the curfew, whichever is earlier, and the Client will not ask the Artist to play past a curfew.`,
      ],
    },
    {
      heading: '4. Cancellation',
      paragraphs: ['If the Client cancels, the following share of the fee is payable, counted from the date of written notice:', ...tierWords(c, f.feePaise), 'If the Artist cancels without a valid reason, the Artist returns any advance and arranges a replacement where the Client agrees.'],
    },
    ...(c.forceMajeure
      ? [{ heading: '5. Force majeure', paragraphs: ['Neither side is liable for failure caused by events beyond their control, such as natural disaster, government order, or a serious accident. Money already paid for work not done is returned within 15 days.'] }]
      : []),
    {
      heading: `${c.forceMajeure ? 6 : 5}. Replacement musician`,
      paragraphs: [c.subPolicy === 'WITH_CONSENT' ? 'If the Artist cannot play because of illness or an emergency, the Artist may send a replacement of similar standing, with the Client’s consent, which will not be unreasonably withheld.' : 'The Artist will perform in person. No replacement may be sent without the Client’s written agreement.'],
    },
    {
      heading: `${c.forceMajeure ? 7 : 6}. Recording and use of voice`,
      paragraphs: [
        c.recordingForPromotion ? 'The Client may record the performance only to promote this event and not for sale or any other use.' : 'No audio or video recording of the performance may be made for any use other than the audience’s personal use, unless the Artist agrees in writing.',
        'The Client will not use the Artist’s voice, likeness or performance to train, create or run any artificial-intelligence or voice-cloning system, and will not allow anyone else to.',
      ],
    },
    ...(c.safeVenue
      ? [{ heading: `${c.forceMajeure ? 8 : 7}. Safe venue`, paragraphs: ['The Client will provide a venue with safe power, a secure stage and exits, and safe, private changing space, and will keep the Artist and crew safe. The Artist may stop the performance if there is a real risk of harm.'] }]
      : []),
    {
      heading: 'General',
      paragraphs: [
        'This agreement is governed by the laws of India. The parties will try to settle any dispute by talking first. A signed electronic copy is as binding as a paper one.',
        'Any change must be in writing and agreed by both sides.',
      ],
    },
  ];
  return {
    title: studio ? 'Session musician engagement agreement' : 'Performance engagement agreement',
    version: CONTRACT_TEMPLATE_VERSION,
    vetted: CONTRACT_TEMPLATE_VETTED,
    intro: [`This agreement is made between ${f.artist.name} (the Artist) and ${f.client.name}${f.client.contact ? `, represented by ${f.client.contact}` : ''} (the Client), under the Indian Contract Act, 1872.`],
    sections,
    footer: CONTRACT_TEMPLATE_VETTED ? `Template ${CONTRACT_TEMPLATE_VERSION}.` : `Template ${CONTRACT_TEMPLATE_VERSION}: draft wording, not yet reviewed by a lawyer.`,
  };
}
