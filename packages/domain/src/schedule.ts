/**
 * Hold lifecycle (US-03.03) and conflict detection (US-03.05 – 03.07).
 */

export type GigStatus = 'INQUIRY' | 'FIRST_HOLD' | 'SECOND_HOLD' | 'CONFIRMED' | 'COMPLETED' | 'CANCELLED';

const TRANSITIONS: Record<GigStatus, readonly GigStatus[]> = {
  INQUIRY: ['FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED', 'CANCELLED'],
  FIRST_HOLD: ['CONFIRMED', 'CANCELLED'],
  SECOND_HOLD: ['FIRST_HOLD', 'CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['COMPLETED', 'CANCELLED'],
  // COMPLETED is set automatically the day after the event and can be undone by the user.
  COMPLETED: ['CONFIRMED'],
  CANCELLED: [],
};

export function canTransition(from: GigStatus, to: GigStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: GigStatus, to: GigStatus): void {
  if (!canTransition(from, to)) throw new Error(`Invalid gig status transition ${from} → ${to}`);
}

export type CommitmentKind = 'GIG' | 'BLACKOUT' | 'BUSY';

export interface Commitment {
  id: string;
  personId: string;
  kind: CommitmentKind;
  /** Required for GIG. */
  status?: GigStatus;
  /** ISO-8601 instants. For a gig: from the earliest call (load-in/travel) to the latest end (set end/curfew). */
  start: string;
  end: string;
  /** IATA city code (BOM, BLR, PNQ, GOI…). Unknown for Google busy blocks. */
  city?: string | null;
  title?: string;
}

export interface TransitBuffers {
  /** Minimum door-to-door minutes between two cities, keyed "AAA|BBB" in either order. */
  pairs: Record<string, number>;
  /** Minutes between two commitments in the same city. */
  sameCityMinutes: number;
  /** Minutes for city pairs not in the table. */
  defaultMinutes: number;
}

/** Seed values only — every user can override pairs in settings (US-03.07 AC-1). */
export const DEFAULT_TRANSIT_BUFFERS: TransitBuffers = {
  pairs: {
    'BOM|BLR': 270,
    'BOM|DEL': 300,
    'BLR|DEL': 330,
    'BOM|PNQ': 240,
    'BOM|GOI': 270,
    'BLR|GOI': 270,
    'BLR|MAA': 300,
    'DEL|JAI': 330,
    'BOM|JAI': 300,
  },
  sameCityMinutes: 60,
  defaultMinutes: 360,
};

export function transitMinutes(a: string, b: string, buffers: TransitBuffers = DEFAULT_TRANSIT_BUFFERS): number {
  if (a === b) return buffers.sameCityMinutes;
  return buffers.pairs[`${a}|${b}`] ?? buffers.pairs[`${b}|${a}`] ?? buffers.defaultMinutes;
}

export type ConflictType = 'HARD_OVERLAP' | 'IMPOSSIBLE_TRANSIT';

export interface Conflict {
  type: ConflictType;
  personId: string;
  a: Commitment;
  b: Commitment;
  /** Blocking conflicts prevent confirmation unless an override reason is recorded (US-03.06 AC-2). */
  blocking: boolean;
  requiredMinutes?: number;
  gapMinutes?: number;
  shortfallMinutes?: number;
}

const ACTIVE: ReadonlySet<GigStatus> = new Set(['FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED']);

function counts(c: Commitment): boolean {
  return c.kind !== 'GIG' || (c.status !== undefined && ACTIVE.has(c.status));
}

function isFirm(c: Commitment): boolean {
  return c.kind === 'BLACKOUT' || c.kind === 'BUSY' || c.status === 'CONFIRMED';
}

const minutes = (iso: string) => Date.parse(iso) / 60_000;

/** All conflicts between active commitments, per person. Inquiries, completed and cancelled gigs are ignored. */
export function detectConflicts(commitments: readonly Commitment[], buffers: TransitBuffers = DEFAULT_TRANSIT_BUFFERS): Conflict[] {
  const byPerson = new Map<string, Commitment[]>();
  for (const c of commitments) {
    if (!counts(c)) continue;
    const list = byPerson.get(c.personId) ?? [];
    list.push(c);
    byPerson.set(c.personId, list);
  }
  const out: Conflict[] = [];
  for (const [personId, list] of byPerson) {
    const sorted = [...list].sort((x, y) => minutes(x.start) - minutes(y.start));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i] as Commitment;
        const b = sorted[j] as Commitment;
        const gap = minutes(b.start) - minutes(a.end);
        // Both firm (confirmed gig vs confirmed gig / blackout / busy) and at least one is a gig.
        const blocking = isFirm(a) && isFirm(b) && (a.kind === 'GIG' || b.kind === 'GIG');
        if (gap < 0) {
          if (a.kind !== 'GIG' && b.kind !== 'GIG') continue;
          out.push({ type: 'HARD_OVERLAP', personId, a, b, blocking });
          continue;
        }
        if (a.kind !== 'GIG' || b.kind !== 'GIG' || !a.city || !b.city || a.city === b.city) continue;
        const required = transitMinutes(a.city, b.city, buffers);
        // Only adjacent-ish commitments matter; once the gap is comfortably large we can stop scanning.
        if (gap >= required) continue;
        out.push({
          type: 'IMPOSSIBLE_TRANSIT',
          personId,
          a,
          b,
          blocking,
          requiredMinutes: required,
          gapMinutes: gap,
          shortfallMinutes: required - gap,
        });
      }
    }
  }
  return out;
}

/**
 * Would confirming `gig` be allowed? Treats the gig as CONFIRMED and checks it against the person's other
 * commitments. Blocking conflicts need an override reason (audit-logged by the caller).
 */
export function checkConfirmation(
  gig: Commitment,
  others: readonly Commitment[],
  overrideReason?: string | null,
  buffers: TransitBuffers = DEFAULT_TRANSIT_BUFFERS,
): { allowed: boolean; blocking: Conflict[]; warnings: Conflict[] } {
  const candidate: Commitment = { ...gig, status: 'CONFIRMED' };
  const relevant = detectConflicts([candidate, ...others.filter((o) => o.id !== gig.id)], buffers).filter(
    (c) => c.a.id === gig.id || c.b.id === gig.id,
  );
  const blocking = relevant.filter((c) => c.blocking);
  const warnings = relevant.filter((c) => !c.blocking);
  const hasReason = !!overrideReason && overrideReason.trim().length > 0;
  return { allowed: blocking.length === 0 || hasReason, blocking, warnings };
}

// ---------------------------------------------------------------------------------------------------------
// Gig time window — turns the loose times on a gig into the interval used by conflict checks.
// ---------------------------------------------------------------------------------------------------------

export interface GigTimes {
  /** Business date in the IST calendar, YYYY-MM-DD. */
  eventDate: string;
  loadInAt?: string | null;
  soundcheckAt?: string | null;
  setStartAt?: string | null;
  setEndAt?: string | null;
  curfewAt?: string | null;
}

const MS_H = 3_600_000;

/**
 * Start = earliest of load-in / soundcheck / set start; end = latest of set end / curfew.
 * When a gig has no times yet we assume an evening show: noon to 4 h later on the event date (IST), so that
 * date-only holds still clash with each other. Returned as UTC instants.
 */
export function gigWindow(t: GigTimes): { start: string; end: string } {
  const ms = (s?: string | null) => (s ? Date.parse(s) : NaN);
  const starts = [ms(t.loadInAt), ms(t.soundcheckAt), ms(t.setStartAt)].filter((n) => !Number.isNaN(n));
  const ends = [ms(t.setEndAt), ms(t.curfewAt)].filter((n) => !Number.isNaN(n));
  const noon = Date.parse(`${t.eventDate}T12:00:00+05:30`);
  const start = starts.length ? Math.min(...starts) : noon;
  let end = ends.length ? Math.max(...ends) : start + 4 * MS_H;
  if (end <= start) end = start + 4 * MS_H;
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

/** "Expires in 41h 20m" / "Expired" for a hold, given the current time. */
export function holdCountdown(expiresAt: string, now: Date): { expired: boolean; label: string } {
  const ms = Date.parse(expiresAt) - now.getTime();
  if (ms <= 0) return { expired: true, label: 'Expired' };
  const totalMin = Math.floor(ms / 60_000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  return { expired: false, label: d > 0 ? `Expires in ${d}d ${h}h` : `Expires in ${h}h ${String(m).padStart(2, '0')}m` };
}
