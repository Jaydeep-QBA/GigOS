import { formatDateIN } from './dates.js';

/**
 * Bharatiya Sakshya Adhiniyam s.63(4)(c) certificate bundle (US-09.04). Part A is filled from our own records;
 * Part B is for a practising advocate or expert to review and sign. The template is a release-gate item: it must be
 * reviewed by an Indian litigation advocate before this ships (AC-4).
 */
export const BSA_TEMPLATE_VERSION = 'bsa-63-4-c/v0-draft';
export const BSA_MAX_ARTIFACTS = 50;
export const BSA_MAX_BYTES = 40 * 1024 * 1024;

export interface BsaItem {
  id: string;
  /** File name inside payloads/. */
  file: string;
  kind: string;
  sourceChannel: string;
  sourceRef: string | null;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  ingestedAtUtc: string;
  serverRegion: string;
  storageKey: string;
  approval: string;
  gigTitle: string | null;
  senderMeta: Record<string, unknown>;
}

function cell(v: string | number): string {
  const s = String(v);
  const t = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export function bsaManifestCsv(items: readonly BsaItem[]): string {
  const head = ['File', 'Artifact ID', 'Type', 'Received through', 'Reference', 'Content type', 'Size (bytes)', 'SHA-256', 'Received at (UTC)', 'Server region', 'Gig'];
  const rows = items.map((i) => [`payloads/${i.file}`, i.id, i.kind, i.sourceChannel, i.sourceRef ?? '', i.contentType, i.sizeBytes, i.sha256, i.ingestedAtUtc, i.serverRegion, i.gigTitle ?? '']);
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

export function bsaManifestJson(items: readonly BsaItem[], generatedAt: string): string {
  return JSON.stringify({ template: BSA_TEMPLATE_VERSION, algorithm: 'SHA-256', generatedAt, artifacts: items.map((i) => ({ ...i, file: `payloads/${i.file}` })) }, null, 2) + '\n';
}

/** Names that are safe inside a ZIP, unique and in order: 001_<id8>.<ext>. */
export function payloadName(index: number, id: string, contentType: string): string {
  const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf', 'application/zip': 'zip', 'text/plain': 'txt', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4' } as Record<string, string>)[contentType.toLowerCase()] ?? 'bin';
  return `${String(index + 1).padStart(3, '0')}_${id.slice(0, 8)}.${ext}`;
}

export function bsaReadme(count: number, generatedOn: string): string {
  return [
    'Evidence bundle for a section 63(4)(c) certificate (Bharatiya Sakshya Adhiniyam, 2023)',
    `Prepared on ${formatDateIN(generatedOn)} by StageLedger. Template ${BSA_TEMPLATE_VERSION}. ${count} item${count === 1 ? '' : 's'}.`,
    '',
    '  payloads/                 the files exactly as received (their SHA-256 was checked when this bundle was made)',
    '  MANIFEST.csv / .json      a fingerprint and the details of every file',
    '  Certificate_s63_4_c.pdf   Part A is filled from StageLedger records. Part B is blank.',
    '  MANIFEST_SHA256.txt       a fingerprint of every file in this bundle',
    '',
    'Part B must be reviewed and signed by a practising advocate or a qualified expert before it is submitted to any court.',
    'StageLedger does not give legal advice and does not sign Part B.',
    '',
  ].join('\n');
}
