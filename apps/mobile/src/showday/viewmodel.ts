import { formatDateIN, formatTimeIST } from '@stageledger/domain';
import type { Cue, DelayEntry, DriftState, Incident } from './types';

const at = (iso: string | null) => (iso ? formatTimeIST(iso) : 'not set');

/** The big line on the stage view. */
export function stageHeadline(s: DriftState): { title: string; tone: 'ok' | 'warn' | 'bad'; detail: string[] } {
  const p = s.plan;
  const detail: string[] = [];
  if (p.recommended === 'UNKNOWN') return { title: 'Set times missing', tone: 'warn', detail: [p.message] };
  if (p.recommended === 'ON_TIME') return { title: 'On time', tone: 'ok', detail: [`${p.bufferMinutes ?? 0} minutes to spare before the curfew.`] };
  if (p.recommended === 'TOO_LATE') return { title: 'Too late for a set', tone: 'bad', detail: [p.message] };
  detail.push(`Running ${p.delayMinutes} minutes behind.`);
  if (p.recommended === 'KEEP_LENGTH' && p.keepLength) detail.push(`Play the full set: ${at(p.keepLength.startAt)} to ${at(p.keepLength.endAt)}.`);
  if (p.recommended === 'SHORTEN' && p.shortened) detail.push(`Play ${p.shortened.lengthMinutes} minutes: ${at(p.shortened.startAt)} to ${at(p.shortened.endAt)} (${p.shortened.cutMinutes} shorter).`);
  return { title: p.recommended === 'SHORTEN' ? 'Shorten the set' : 'Move the set', tone: p.recommended === 'SHORTEN' ? 'warn' : 'ok', detail };
}

export function countdownText(minutesLeft: number | null): string {
  if (minutesLeft === null) return '';
  if (minutesLeft <= 0) return 'Time to wrap up';
  if (minutesLeft < 60) return `${minutesLeft} min to wrap-up`;
  return `${Math.floor(minutesLeft / 60)} h ${minutesLeft % 60} min to wrap-up`;
}

/** The local alerts to schedule: only those still in the future, worded for someone on stage. */
export function cueNotifications(title: string, cues: Cue[], now: Date): { at: Date; title: string; body: string }[] {
  return cues
    .filter((c) => Date.parse(c.at) > now.getTime())
    .map((c) => ({ at: new Date(c.at), title: `${c.minutesBefore} minutes left`, body: `${title}: start winding up. Last song in ${c.minutesBefore} minutes.` }));
}

export const delayLine = (d: DelayEntry): string => `${formatDateIN(d.recordedAt)} ${at(d.recordedAt)}: ${d.delayMinutes} min late${d.note ? ` (${d.note})` : ''}`;

export const DELAY_STEPS = [5, 10, 15, 30, 45, 60] as const;

export function incidentRow(i: Incident): { title: string; sub: string } {
  const kind = i.kind === 'TEXT' ? 'Note' : i.kind === 'PHOTO' ? 'Photo' : 'Audio';
  return { title: `${kind}, ${formatDateIN(i.capturedAt ?? i.receivedAt)} ${at(i.capturedAt ?? i.receivedAt)}`, sub: `Received by the server ${formatDateIN(i.receivedAt)} ${at(i.receivedAt)}. Fingerprint ${i.plainSha256.slice(0, 12)}` };
}

export const KEY_WARNING = 'Write this recovery code down and keep it somewhere safe, away from this phone. The server cannot read your entries and cannot give the code back. Without it, a lost phone means the entries are gone.';

/** A voice note stops by itself at this length, so a sealed entry stays well under the 8 MB the server accepts. */
export const MAX_VOICE_SECONDS = 240;
/** The server refuses more than 8 MB; sealing adds 16 bytes. */
export const MAX_ENTRY_BYTES = 8 * 1024 * 1024 - 64;

export function fitsEntry(plainBytes: number): boolean {
  return plainBytes > 0 && plainBytes <= MAX_ENTRY_BYTES;
}

/** "0:07", "3:25". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function recordingLabel(seconds: number, recording: boolean): string {
  return recording ? `Recording ${clock(seconds)} of ${clock(MAX_VOICE_SECONDS)}. Tap to stop.` : 'Record a voice note';
}
