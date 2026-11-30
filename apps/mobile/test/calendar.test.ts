import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/auth/api';
import { SessionManager } from '../src/auth/session';
import { buildNewGig, istInstant, type GigForm } from '../src/calendar/form';
import { createGigsApi, type Conflict, type Gig } from '../src/calendar/gigs-api';
import { conflictIndex, dayLabel, defaultRange, describeConflict, feeLabel, groupByDate, holdLabel, matchesFilter, timeLine } from '../src/calendar/viewmodel';

const gig = (o: Partial<Gig>): Gig => ({
  id: 'g', workspaceId: 'w', workspaceName: 'Solo', workspaceType: 'SOLO', title: 'Gig', category: 'OTHER', status: 'CONFIRMED', holdExpiresAt: null,
  eventDate: '2026-12-14', venueName: null, cityIata: null, stateCode: null, loadInAt: null, soundcheckAt: null, setStartAt: null, setEndAt: null,
  curfewAt: null, dealStructure: null, grossFeePaise: null, ...o,
});

describe('calendar view-model (US-03.01)', () => {
  it('groups by date, in order, with confirmed gigs before holds', () => {
    const s = groupByDate([
      gig({ id: 'c', eventDate: '2026-12-20', title: 'Late' }),
      gig({ id: 'h', eventDate: '2026-12-12', status: 'SECOND_HOLD', title: 'Jaipur' }),
      gig({ id: 'f', eventDate: '2026-12-12', status: 'FIRST_HOLD', title: 'NH7' }),
    ]);
    expect(s.map((x) => x.date)).toEqual(['2026-12-12', '2026-12-20']);
    expect(s[0]!.gigs.map((g) => g.title)).toEqual(['NH7', 'Jaipur']);
    expect(s[0]!.label).toBe('Sat, 12 Dec 2026');
  });
  it('filters holds and confirmed, and always hides cancelled gigs', () => {
    const all = [gig({ id: '1', status: 'CONFIRMED' }), gig({ id: '2', status: 'FIRST_HOLD' }), gig({ id: '3', status: 'CANCELLED' }), gig({ id: '4', status: 'INQUIRY' })];
    expect(all.filter((g) => matchesFilter(g, 'ALL')).map((g) => g.id)).toEqual(['1', '2', '4']);
    expect(all.filter((g) => matchesFilter(g, 'HOLDS')).map((g) => g.id)).toEqual(['2', '4']);
    expect(all.filter((g) => matchesFilter(g, 'CONFIRMED')).map((g) => g.id)).toEqual(['1']);
  });
  it('shows only the times that are known, in IST', () => {
    expect(timeLine(gig({ soundcheckAt: '2026-12-14T14:00:00.000Z', curfewAt: '2026-12-14T16:30:00.000Z' }))).toBe('Soundcheck 19:30 · Curfew 22:00');
    expect(timeLine(gig({}))).toBe('');
  });
  it('shows the hold countdown only for holds', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    expect(holdLabel(gig({ status: 'FIRST_HOLD', holdExpiresAt: '2026-12-11T17:20:00.000Z' }), now)).toBe('Expires in 1d 17h');
    expect(holdLabel(gig({ status: 'CONFIRMED', holdExpiresAt: '2026-12-11T17:20:00.000Z' }), now)).toBeNull();
  });
  it('masks the fee for crew and formats it with Indian grouping for managers', () => {
    expect(feeLabel(gig({ grossFeePaise: null }))).toBeNull();
    expect(feeLabel(gig({ grossFeePaise: 12_500_000 }))).toBe('₹1,25,000');
  });
  it('describes a transit clash in plain words and indexes it by gig', () => {
    const c: Conflict = { type: 'IMPOSSIBLE_TRANSIT', blocking: true, a: { id: 's', title: 'Film score', kind: 'GIG', city: 'BOM' }, b: { id: 'k', title: 'Koramangala', kind: 'GIG', city: 'BLR' }, requiredMinutes: 270, gapMinutes: 150, shortfallMinutes: 120 };
    expect(describeConflict(c)).toBe('BOM → BLR: needs 4h 30m between them, only 2h 30m — Film score and Koramangala');
    const idx = conflictIndex([c]);
    expect(idx.get('s')).toHaveLength(1);
    expect(idx.get('k')).toHaveLength(1);
    expect(describeConflict({ type: 'HARD_OVERLAP', blocking: false, a: { id: '1', title: 'A', kind: 'GIG' }, b: { id: '2', title: 'B', kind: 'GIG' } })).toBe('Overlap: A and B');
  });
  it('labels days and picks a default window', () => {
    expect(dayLabel('2026-12-31')).toBe('Thu, 31 Dec 2026');
    expect(defaultRange('2026-12-01')).toEqual({ from: '2026-11-24', to: '2027-03-01' });
  });
});

const form: GigForm = { workspaceId: 'w', title: ' College fest ', dateInput: '05/12/2026', cityIata: 'pnq', venueName: '', status: 'FIRST_HOLD', soundcheck: '17:00', setStart: '', curfew: '22:00', feeRupees: '1,25,000', landed: true };

describe('add-gig form (US-03.02)', () => {
  it('builds the API payload: IST times, paise, upper-case airport code', () => {
    const r = buildNewGig(form);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.payload).toEqual({
      workspaceId: 'w', title: 'College fest', status: 'FIRST_HOLD', eventDate: '2026-12-05', cityIata: 'PNQ', venueName: undefined,
      soundcheckAt: '2026-12-05T17:00:00+05:30', setStartAt: undefined, curfewAt: '2026-12-05T22:00:00+05:30', grossFeePaise: 12_500_000, dealStructure: 'LANDED',
    });
  });
  it('reports every problem at once', () => {
    const r = buildNewGig({ ...form, title: '', dateInput: '31/02/2026', cityIata: 'Pune', soundcheck: '25:00', feeRupees: 'abc' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['city', 'date', 'fee', 'soundcheck', 'title']);
  });
  it('allows a bare inquiry with just a title and date', () => {
    const r = buildNewGig({ ...form, cityIata: '', soundcheck: '', curfew: '', feeRupees: '', status: 'INQUIRY' });
    expect(r.ok && r.payload.grossFeePaise === undefined && r.payload.dealStructure === undefined).toBe(true);
  });
  it('builds IST instants', () => {
    expect(istInstant('2026-12-20', '9:05')).toBe('2026-12-20T09:05:00+05:30');
    expect(istInstant('2026-12-20', 'xx')).toBeNull();
  });
});

describe('gigs API client and token refresh', () => {
  it('sends the bearer token and maps a 409 conflict body to ApiError with details', async () => {
    const seen: Record<string, string>[] = [];
    const f = async (_u: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init!.headers!);
      return { status: 409, headers: { get: () => null }, json: async () => ({ error: 'CONFLICT', conflicts: [{ type: 'IMPOSSIBLE_TRANSIT' }] }) };
    };
    const api = createGigsApi('http://api', async () => 'TOKEN', f);
    const e = await api.setStatus('1', 'CONFIRMED').catch((x) => x as ApiError);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe('CONFLICT');
    expect(((e as ApiError).details as { conflicts: unknown[] }).conflicts).toHaveLength(1);
    expect(seen[0]!.authorization).toBe('Bearer TOKEN');
  });

  it('refreshes the access token shortly before it expires, sharing one refresh between callers', async () => {
    let now = 1_000_000;
    let refreshes = 0;
    const mem = new Map<string, string>();
    const store = { get: async (k: string) => mem.get(k) ?? null, set: async (k: string, v: string) => void mem.set(k, v), remove: async (k: string) => void mem.delete(k) };
    const s = new SessionManager(store, { refresh: async () => (refreshes++, { accessToken: `A${refreshes + 1}`, refreshToken: `R${refreshes + 1}`, expiresInSeconds: 900 }) }, () => now);
    await s.accept({ accessToken: 'A1', refreshToken: 'R1', expiresInSeconds: 900 });
    expect(await s.getAccessToken()).toBe('A1');
    now += 899_000 - 1000; // 30 s or less left? 900-898 = 2 s left → refresh
    const [x, y] = await Promise.all([s.getAccessToken(), s.getAccessToken()]);
    expect(refreshes).toBe(1);
    expect(x).toBe('A2');
    expect(y).toBe('A2');
  });

  it('signs out if the refresh is rejected, but stays signed in when merely offline', async () => {
    const mk = (err: ApiError) => {
      const mem = new Map<string, string>();
      const store = { get: async (k: string) => mem.get(k) ?? null, set: async (k: string, v: string) => void mem.set(k, v), remove: async (k: string) => void mem.delete(k) };
      let now = 0;
      const s = new SessionManager(store, { refresh: async () => { throw err; } }, () => now);
      return { s, advance: () => (now += 1_000_000) };
    };
    const rejected = mk(new ApiError('REFRESH_REUSED'));
    await rejected.s.accept({ accessToken: 'A', refreshToken: 'R', expiresInSeconds: 900 });
    rejected.advance();
    await expect(rejected.s.getAccessToken()).rejects.toMatchObject({ code: 'REFRESH_REUSED' });
    expect(rejected.s.current.status).toBe('signedOut');

    const offline = mk(new ApiError('NETWORK'));
    await offline.s.accept({ accessToken: 'A', refreshToken: 'R', expiresInSeconds: 900 });
    offline.advance();
    await expect(offline.s.getAccessToken()).rejects.toMatchObject({ code: 'NETWORK' });
    expect(offline.s.current.status).toBe('signedIn');
  });
});
