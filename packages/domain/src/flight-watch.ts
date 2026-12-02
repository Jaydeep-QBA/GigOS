/**
 * Flight delay alerts (US-05.09). Given what a flight status service says, decide whether the traveller and their bandleader
 * should be told, and in what words. Pure: the service that polls, stores and sends lives in the API.
 */
import { formatTimeIST } from './dates.js';

export type FlightState = 'SCHEDULED' | 'DELAYED' | 'CANCELLED' | 'DEPARTED' | 'LANDED' | 'DIVERTED';

export interface FlightStatus {
  state: FlightState;
  estDepAt?: string;
  estArrAt?: string;
}

export interface WatchedLeg {
  carrierCode: string;
  flightNumber: string;
  originIata: string | null;
  destIata: string | null;
  depAt: string;
  arrAt: string | null;
}

/** What we last told people about this flight, so we do not repeat ourselves. */
export interface Alerted { state: FlightState; delayMinutes: number }

export interface FlightAssessment {
  delayMinutes: number;
  arrivalDelayMinutes: number;
  /** Null when there is nothing new worth a message. */
  alert: { kind: 'DELAYED' | 'CANCELLED' | 'DIVERTED' | 'RECOVERED'; title: string; body: string; tight: boolean } | null;
  alerted: Alerted;
}

/** Below this a delay is not worth a message. */
export const FIRST_ALERT_MINUTES = 20;
/** After the first message, tell people again only when it moves by this much. */
export const REALERT_MINUTES = 15;
/** Time to get from the airport to the venue and be ready: if the plane lands inside this window before the first call, say so. */
export const AIRPORT_TO_CALL_MINUTES = 90;

const min = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 60_000);
const label = (l: WatchedLeg) => `${l.carrierCode} ${l.flightNumber}${l.originIata && l.destIata ? ` ${l.originIata} → ${l.destIata}` : ''}`;
const dur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** `firstCallAt` is the gig's earliest call on the day (load-in, else soundcheck, else set start). */
export function assessFlight(leg: WatchedLeg, s: FlightStatus, last: Alerted | null, firstCallAt?: string | null): FlightAssessment {
  const delayMinutes = s.estDepAt ? Math.max(0, min(s.estDepAt, leg.depAt)) : 0;
  const arrivalDelayMinutes = s.estArrAt && leg.arrAt ? Math.max(0, min(s.estArrAt, leg.arrAt)) : delayMinutes;
  const lastDelay = last?.delayMinutes ?? 0;
  const base = { delayMinutes, arrivalDelayMinutes };
  const eta = s.estArrAt ?? (leg.arrAt ? new Date(Date.parse(leg.arrAt) + arrivalDelayMinutes * 60_000).toISOString() : null);
  const tight = !!(eta && firstCallAt && Date.parse(firstCallAt) - Date.parse(eta) < AIRPORT_TO_CALL_MINUTES * 60_000 && s.state !== 'CANCELLED');
  const callNote = tight && eta && firstCallAt ? ` You land about ${formatTimeIST(eta)} and the first call is ${formatTimeIST(firstCallAt)}: tell the bandleader now.` : '';

  if (s.state === 'CANCELLED') {
    if (last?.state === 'CANCELLED') return { ...base, alert: null, alerted: last };
    return { ...base, alert: { kind: 'CANCELLED', title: `Flight cancelled: ${label(leg)}`, body: `${label(leg)} is cancelled. Check with the airline and tell the bandleader so a plan B can start.`, tight: true }, alerted: { state: 'CANCELLED', delayMinutes } };
  }
  if (s.state === 'DIVERTED') {
    if (last?.state === 'DIVERTED') return { ...base, alert: null, alerted: last };
    return { ...base, alert: { kind: 'DIVERTED', title: `Flight diverted: ${label(leg)}`, body: `${label(leg)} has been diverted. Check the airline for the new arrival time.${callNote}`, tight: true }, alerted: { state: 'DIVERTED', delayMinutes } };
  }
  if (s.state === 'LANDED' || s.state === 'DEPARTED') return { ...base, alert: null, alerted: last ?? { state: s.state, delayMinutes } };

  if (delayMinutes >= FIRST_ALERT_MINUTES) {
    const worse = !last || last.state !== 'DELAYED' || Math.abs(delayMinutes - lastDelay) >= REALERT_MINUTES;
    if (!worse) return { ...base, alert: null, alerted: last! };
    const when = s.estDepAt ? ` New departure ${formatTimeIST(s.estDepAt)} (was ${formatTimeIST(leg.depAt)}).` : '';
    return { ...base, alert: { kind: 'DELAYED', title: `Flight delayed ${dur(delayMinutes)}: ${label(leg)}`, body: `${label(leg)} is delayed ${dur(delayMinutes)}.${when}${callNote}`, tight }, alerted: { state: 'DELAYED', delayMinutes } };
  }
  // Back on time after we said it was late.
  if (last?.state === 'DELAYED' && delayMinutes < FIRST_ALERT_MINUTES / 2) {
    return { ...base, alert: { kind: 'RECOVERED', title: `Flight back on time: ${label(leg)}`, body: `${label(leg)} is now expected on time (${formatTimeIST(leg.depAt)}).`, tight: false }, alerted: { state: 'SCHEDULED', delayMinutes } };
  }
  return { ...base, alert: null, alerted: last ?? { state: 'SCHEDULED', delayMinutes } };
}
