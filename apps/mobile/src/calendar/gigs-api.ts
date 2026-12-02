import { createHttp, type FetchLike } from '../auth/api';

export type GigStatus = 'INQUIRY' | 'FIRST_HOLD' | 'SECOND_HOLD' | 'CONFIRMED' | 'COMPLETED' | 'CANCELLED';

export interface Gig {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceType: string;
  title: string;
  category: string;
  status: GigStatus;
  holdExpiresAt: string | null;
  eventDate: string; // YYYY-MM-DD
  venueName: string | null;
  cityIata: string | null;
  stateCode: string | null;
  loadInAt: string | null;
  soundcheckAt: string | null;
  setStartAt: string | null;
  setEndAt: string | null;
  curfewAt: string | null;
  dealStructure: string | null;
  /** null when the viewer may not see money (crew). */
  grossFeePaise: number | null;
  pocName?: string | null;
  pocPhone?: string | null;
  dressCode?: string | null;
  hospitalityNotes?: string | null;
  dayVersion?: number;
  myOffer?: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'SUB_CASCADED' | null;
  myPayoutPaise?: number | null;
  behindGigId?: string | null;
}

export type CriticalField = 'LOAD_IN' | 'SOUNDCHECK' | 'SET_START' | 'SET_END' | 'CURFEW' | 'VENUE' | 'DATE' | 'STATUS';

export interface TimelineEntry {
  at: string;
  label: string;
  detail?: string;
  kind: 'TRAVEL' | 'LOGISTICS' | 'SHOW' | 'CURFEW';
  field?: CriticalField;
}

export interface ChannelStatus {
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  reason: string | null;
}

export interface CrewEntry {
  userId: string;
  name: string | null;
  role: string;
  acknowledged: boolean;
  alerts: { PUSH?: ChannelStatus; WHATSAPP?: ChannelStatus };
  needsCall: boolean;
}

export interface TravelLeg {
  id: string;
  mode: 'FLIGHT' | 'TRAIN' | 'HOTEL' | 'CAB';
  carrierCode?: string | null;
  flightNumber?: string | null;
  pnr?: string | null;
  originIata?: string | null;
  destIata?: string | null;
  depAt?: string | null;
  arrAt?: string | null;
  hotelName?: string | null;
  confirmationNo?: string | null;
  travelerUserId: string | null;
  flightStatus?: { state: string; delayMinutes: number; estDepAt?: string; estArrAt?: string; checkedAt: string } | null;
}

export interface DaySheet {
  gig: Gig;
  viewerId: string;
  travel: TravelLeg[];
  canManage: boolean;
  version: number;
  timeline: TimelineEntry[];
  curfew: { curfewAt: string | null; setWindowMinutes: number | null; wrapUpCueAt: string | null; overruns: boolean };
  changes: { version: number; field: CriticalField; label: string; oldValue: string | null; newValue: string | null; at: string }[];
  pending: { field: CriticalField; label: string; was: string | null; now: string | null }[];
  ack: { lastAckedVersion: number; needsAck: boolean };
  /** The tech rider and input list for this gig (US-04.07). */
  rider?: import('../advance/types').GigRider | null;
  crew?: CrewEntry[];
}

export interface EditPatch {
  title?: string;
  venueName?: string;
  loadInAt?: string;
  soundcheckAt?: string;
  setStartAt?: string;
  setEndAt?: string;
  curfewAt?: string;
  pocName?: string;
  pocPhone?: string;
  dressCode?: string;
  hospitalityNotes?: string;
}

export interface Conflict {
  type: 'HARD_OVERLAP' | 'IMPOSSIBLE_TRANSIT';
  blocking: boolean;
  a: { id: string; title?: string; kind: string; city?: string | null };
  b: { id: string; title?: string; kind: string; city?: string | null };
  requiredMinutes?: number;
  gapMinutes?: number;
  shortfallMinutes?: number;
}

export interface Workspace {
  id: string;
  name: string;
  type: string;
  role: string;
}

export interface NewGigPayload {
  workspaceId: string;
  title: string;
  status: 'INQUIRY' | 'FIRST_HOLD' | 'SECOND_HOLD' | 'CONFIRMED';
  eventDate: string;
  cityIata?: string;
  venueName?: string;
  stateCode?: string;
  soundcheckAt?: string;
  setStartAt?: string;
  curfewAt?: string;
  dealStructure?: 'LANDED' | 'PLUS_TRAVEL';
  grossFeePaise?: number;
  overrideReason?: string;
}

export type SyncResult =
  | { opId: string; status: 'APPLIED'; duplicate?: boolean }
  | { opId: string; status: 'CONFLICT'; currentVersion: number; conflicts: { field: string; label: string; before: string | null; theirs: string | null; mine: string | null }[] }
  | { opId: string; status: 'REJECTED'; message: string };

export function createGigsApi(baseUrl: string, getToken: () => Promise<string | null>, fetchImpl?: FetchLike) {
  const call = createHttp(baseUrl, fetchImpl, getToken);
  return {
    workspaces: () => call<{ workspaces: Workspace[] }>('GET', '/me/workspaces').then((r) => r.workspaces),
    list: (from: string, to: string) => call<{ gigs: Gig[] }>('GET', `/gigs?from=${from}&to=${to}`).then((r) => r.gigs),
    conflicts: (from: string, to: string) => call<{ conflicts: Conflict[] }>('GET', `/gigs/conflicts?from=${from}&to=${to}`).then((r) => r.conflicts),
    create: (g: NewGigPayload) => call<{ gig: Gig; warnings: Conflict[] }>('POST', '/gigs', g),
    setStatus: (id: string, to: GigStatus, overrideReason?: string) =>
      call<{ gig: Gig; warnings: Conflict[] }>('POST', `/gigs/${id}/status`, { to, overrideReason }),
    daySheet: (id: string) => call<DaySheet>('GET', `/gigs/${id}/daysheet`),
    acknowledge: (id: string) => call<{ version: number }>('POST', `/gigs/${id}/ack`),
    update: (id: string, patch: EditPatch) => call<{ gig: Gig }>('PATCH', `/gigs/${id}`, patch).then((r) => r.gig),
    plan: (ws: string) => call<import('../plans/viewmodel').PlanSummary>('GET', `/workspaces/${ws}/plan`),
    syncWrites: (ops: Record<string, unknown>[]) => call<{ results: SyncResult[] }>('POST', '/sync/writes', { ops }).then((r) => r.results),
    addBlackout: (startsAt: string, endsAt: string, reason?: string) => call<{ blackout: { id: string } }>('POST', '/blackouts', { startsAt, endsAt, reason }),
    challengeDraft: (id: string) => call<{ text: string; responseWindowHours: number }>('GET', `/gigs/${id}/challenge-draft`),
  };
}

export type GigsApi = ReturnType<typeof createGigsApi>;
