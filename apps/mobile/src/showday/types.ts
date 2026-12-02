export type DelayKind = 'SOUNDCHECK_LATE' | 'EARLIER_ACT_LATE' | 'OTHER';
export type DriftChoice = 'ON_TIME' | 'KEEP_LENGTH' | 'SHORTEN' | 'TOO_LATE' | 'UNKNOWN';
export interface DriftOption { startAt: string; endAt: string; lengthMinutes: number; cutMinutes: number }
export interface DriftPlan {
  recommended: DriftChoice; delayMinutes: number; bufferMinutes: number | null; wrapUpAt: string | null; message: string;
  keepLength: (DriftOption & { overrunMinutes: number }) | null; shortened: DriftOption | null;
}
export interface Cue { minutesBefore: number; at: string; fired: boolean }
export interface DelayEntry { seq: number; kind: DelayKind; delayMinutes: number; actualAt: string | null; note: string | null; recordedAt: string; recordedBy: string | null }
export interface DriftState { gigId: string; title: string; canManage: boolean; plan: DriftPlan; delays: DelayEntry[]; cues: Cue[]; nextCue: Cue | null; minutesLeft: number | null; update: string }

export type IncidentKind = 'TEXT' | 'PHOTO' | 'AUDIO';
export interface Incident { incidentId: string; kind: IncidentKind; gigId: string | null; nonceB64: string; cipherSha256: string; plainSha256: string; sizeBytes: number; capturedAt: string | null; receivedAt: string }
export interface EmergencyNumber { number: string; label: string }
export interface SafetyContact { name: string; phone: string }
