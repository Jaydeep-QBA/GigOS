export interface Act { actId: string; name: string; homeCityIata: string | null; active: boolean }
export type DayState = 'FREE' | 'HELD' | 'BOOKED';
export interface RosterDay { date: string; state: DayState; gigs: { gigId: string; title: string; status: string; eventDate: string; cityIata: string | null }[] }
export interface RosterAct { actId: string; name: string; days: RosterDay[]; gigsInConflict: number }
export interface Roster { from: string; to: string; acts: RosterAct[] }

export interface StopIn { eventDate: string; cityIata: string; venueName?: string | null; feePaise?: number }
export interface RouteLeg { fromId: string; toId: string; fromCity: string; toCity: string; gapMinutes: number; requiredMinutes: number; shortfallMinutes: number; ok: boolean }
export interface RouteConflict { type: 'HARD_OVERLAP' | 'IMPOSSIBLE_TRANSIT'; a: { title?: string; city?: string | null }; b: { title?: string; city?: string | null }; shortfallMinutes?: number }
export interface RouteCheck { legs: RouteLeg[]; conflicts: RouteConflict[]; ok: boolean }
export interface TourStop { stopId: string; seq: number; eventDate: string; cityIata: string; venueName: string | null; feePaise: number; gigId: string | null }
export interface TourSummary { tourId: string; name: string; actId: string; actName: string; status: string; stops: number; firstDate: string | null; lastDate: string | null }
export interface Tour { tourId: string; actId: string; actName: string; name: string; status: 'DRAFT' | 'HELD'; stops: TourStop[]; check: RouteCheck }
export interface HoldResult { created: number; skipped: number; tour: Tour; warnings: number }

export interface Festival { festivalId: string; name: string; eventDate: string; curfewAt: string; changeoverMinutes: number; actTravelMinutes: number }
export type SlotIssue =
  | { kind: 'CURFEW_BREACH'; overByMinutes: number }
  | { kind: 'CHANGEOVER_SHORT'; shortfallMinutes: number; afterSlotId: string }
  | { kind: 'ACT_CLASH'; shortfallMinutes: number; otherSlotId: string };
export interface SlotResult { id: string; stage: string; act: string; startAt: string; endAt: string; shiftMinutes: number; newStartAt: string; newEndAt: string; issues: SlotIssue[] }
export interface FestivalCheck { slots: SlotResult[]; ok: boolean; trimByStage: { stage: string; minutes: number }[] }
export interface FestivalView { festival: Festival; check: FestivalCheck; slip: { slotId: string; minutes: number } | null }
export interface SlotIn { stage: string; act: string; startAt: string; endAt: string }

export interface ActReport { actId: string; name: string; gigs: number; grossPaise: number; commissionPaise: number; payoutOwedPaise: number; payoutPaidPaise: number }
export interface AgencyReport { from: string; to: string; acts: ActReport[]; totals: { gigs: number; grossPaise: number; commissionPaise: number; payoutOwedPaise: number; payoutPaidPaise: number; payoutOutstandingPaise: number }; unassignedGigs: number }
