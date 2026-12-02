import { formatTimeIST } from '@stageledger/domain';

export interface LegFlightStatus { state: string; delayMinutes: number; estDepAt?: string; estArrAt?: string; checkedAt: string }

/** One short line for a watched flight, or null when there is nothing to say. */
export function flightStatusLine(s?: LegFlightStatus | null): string | null {
  if (!s) return null;
  if (s.state === 'CANCELLED') return 'Cancelled. Check with the airline and tell your bandleader.';
  if (s.state === 'DIVERTED') return 'Diverted. Check the airline for the new arrival time.';
  if (s.state === 'LANDED') return 'Landed';
  if (s.state === 'DEPARTED') return s.estArrAt ? `In the air. Arrives about ${formatTimeIST(s.estArrAt)}` : 'In the air';
  if (s.delayMinutes >= 20) return `Delayed ${s.delayMinutes} min${s.estDepAt ? `, now ${formatTimeIST(s.estDepAt)}` : ''}`;
  return 'On time';
}
