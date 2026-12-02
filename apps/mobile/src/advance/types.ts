export interface InputChannel { channel: number; source: string; mic: string; stand: string }
export interface RiderVersion {
  versionId: string; riderId: string; riderName: string; version: number; label: string; inputList: InputChannel[]; requirements: string[]; notes: string | null;
  hasPdf: boolean; hasPlot: boolean; pdfSha256: string | null; plotSha256: string | null; createdAt: string;
}
export interface Rider { riderId: string; name: string; isDefault: boolean; versions: RiderVersion[] }
export interface GigRider extends RiderVersion { source: 'GIG' | 'DEFAULT' }
export interface VersionInput { label: string; inputList: InputChannel[]; requirements: string[]; notes?: string | null }

export type TimeField = 'LOAD_IN' | 'SOUNDCHECK' | 'CURFEW';
export interface Advance {
  advanceId: string; gigId: string; status: 'OPEN' | 'CONFIRMED' | 'REVOKED'; expired: boolean; expiresAt: string; confirmedAt: string | null; promoterName: string | null; contactPhoneHint: string;
  rider: { label: string; version: number } | null;
  marks: { itemIndex: number; text: string; mark: 'VENUE' | 'GAP'; comment: string | null }[];
  times: { field: TimeField; label: string; current: string | null; proposed: string }[];
  uploads: { artifactId: string; kind: string; name: string; approvalStatus: string }[];
  addendumSha256: string | null;
}
export interface InboxItem { artifactId: string; gigId: string | null; gigTitle: string | null; channel: string; kind: string; name: string; contentType: string | null; sizeBytes: number; sha256: string; receivedAt: string; approvalStatus: string }
