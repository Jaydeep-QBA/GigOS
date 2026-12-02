import fontkit from '@pdf-lib/fontkit';
import { BSA_MAX_ARTIFACTS, BSA_MAX_BYTES, BSA_TEMPLATE_VERSION, bsaManifestCsv, bsaManifestJson, bsaReadme, formatDateIN, formatTimeIST, payloadName, todayIST, type BsaItem } from '@stageledger/domain';
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import { zipSync } from 'fflate';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import { draw, loadFonts, wrap, type Face } from './pdf.js';

export interface EvidenceListItem {
  id: string;
  kind: string;
  sourceChannel: string;
  contentType: string | null;
  sizeBytes: number;
  sha256: string;
  receivedAt: string;
  receivedAtIst: string;
  gigTitle: string | null;
  /** Stored write-once, so it can never have been changed. */
  worm: boolean;
  lastCheck: 'MATCH' | 'MISMATCH' | 'UNREADABLE' | null;
}

export interface EvidenceFilter { gigId?: string; clientId?: string; channel?: string; from?: string; to?: string }

/** The India calendar date of a UTC instant. */
const istDate = (iso: string): string => new Date(new Date(iso).getTime() + 19_800_000).toISOString().slice(0, 10);

interface Row {
  id: string; channel: string; key: string; sha: string; type: string | null; size: string | null; meta: Record<string, unknown>; webhook: string | null; at: string; region: string; approval: string; gig: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROWS = `SELECT e.artifact_id AS id, e.source_channel AS channel, e.raw_object_key AS key, e.sha256_hex AS sha, e.content_type AS type, e.size_bytes::text AS size, e.sender_meta AS meta,
    e.source_webhook_id AS webhook, to_char(e.ingested_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, e.server_region AS region, e.approval_status AS approval, g.title AS gig
  FROM evidence_artifacts e LEFT JOIN gigs g ON g.gig_id = e.gig_id`;
const kindOf = (r: Row) => (typeof r.meta['kind'] === 'string' ? (r.meta['kind'] as string) : r.channel);

/** Section 63(4)(c) bundles: raw files, a hash manifest and a certificate with Part A filled and Part B blank (US-09.04). Managers only. */
export class BsaService {
  constructor(private readonly db: Db, private readonly store: EvidenceStore, private readonly now: () => Date = () => new Date()) {}

  list(userId: string, wsId: string, f: EvidenceFilter = {}): Promise<{ items: EvidenceListItem[] }> {
    return this.db.asUser(userId, async (tx) => {
      if (!(await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [wsId])).rows[0]?.ok) throw new WsError('FORBIDDEN');
      const params: unknown[] = [wsId];
      const where = ['e.workspace_id = $1'];
      const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
      if (f.gigId) add('e.gig_id = ?::uuid', f.gigId);
      if (f.clientId) add('g.client_id = ?::uuid', f.clientId);
      if (f.channel) add('e.source_channel = ?', f.channel);
      if (f.from) add("(e.ingested_at_utc AT TIME ZONE 'Asia/Kolkata')::date >= ?::date", f.from);
      if (f.to) add("(e.ingested_at_utc AT TIME ZONE 'Asia/Kolkata')::date <= ?::date", f.to);
      const r = await tx.query<Row & { last: string | null }>(
        `SELECT x.*, (SELECT c.result FROM evidence_checks c WHERE c.artifact_id = x.id ORDER BY c.seq DESC LIMIT 1) AS last FROM (${ROWS} WHERE ${where.join(' AND ')}) x ORDER BY x.at DESC LIMIT 200`, params);
      return { items: r.rows.map((x) => ({ id: x.id, kind: kindOf(x), sourceChannel: x.channel, contentType: x.type, sizeBytes: Number(x.size ?? 0), sha256: x.sha, receivedAt: x.at, receivedAtIst: `${formatDateIN(istDate(x.at))} ${formatTimeIST(x.at)} IST`, gigTitle: x.gig, worm: true, lastCheck: x.last as EvidenceListItem['lastCheck'] })) };
    }).catch(mapDbError);
  }

  /** Re-hash the stored object. A mismatch or unreadable object is recorded as a P1 incident (US-09.03). */
  async verify(userId: string, wsId: string, artifactId: string): Promise<{ result: 'MATCH' | 'MISMATCH' | 'UNREADABLE'; expected: string; actual: string | null; incident: boolean }> {
    if (!UUID.test(artifactId)) throw new WsError('NOT_FOUND');
    const row = await this.db.asUser(userId, async (tx) => {
      if (!(await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [wsId])).rows[0]?.ok) throw new WsError('FORBIDDEN');
      const r = await tx.query<Row>(`${ROWS} WHERE e.workspace_id = $1 AND e.artifact_id = $2`, [wsId, artifactId]);
      if (!r.rows[0]) throw new WsError('NOT_FOUND');
      return r.rows[0];
    }).catch(mapDbError);
    let actual: string | null = null;
    try {
      actual = sha256Hex(await this.store.get(row.key));
    } catch {
      actual = null;
    }
    const result = actual === null ? 'UNREADABLE' : actual === row.sha ? 'MATCH' : 'MISMATCH';
    await this.db.asUser(userId, (tx) =>
      tx.query(`INSERT INTO evidence_checks (workspace_id, artifact_id, checked_by, checked_at, result, expected_sha, actual_sha, severity) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [wsId, artifactId, userId, this.now().toISOString(), result, row.sha, actual, result === 'MATCH' ? null : 'P1']),
    ).catch(mapDbError);
    return { result, expected: row.sha, actual, incident: result !== 'MATCH' };
  }

  async bundle(userId: string, wsId: string, ids: string[]): Promise<{ bytes: Uint8Array; sha256: string; name: string }> {
    const uniq = [...new Set(ids)];
    if (!uniq.length) throw new WsError('INVALID', 'Pick at least one item');
    if (uniq.length > BSA_MAX_ARTIFACTS) throw new WsError('INVALID', `Pick at most ${BSA_MAX_ARTIFACTS} items for one bundle`);
    if (!uniq.every((i) => UUID.test(i))) throw new WsError('INVALID', 'Unknown item');
    const asOf = todayIST(this.now());
    const at = this.now();
    const g = await this.db.asUser(userId, async (tx) => {
      if (!(await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [wsId])).rows[0]?.ok) throw new WsError('FORBIDDEN');
      const rows = await tx.query<Row>(`${ROWS} WHERE e.workspace_id = $1 AND e.artifact_id = ANY($2::uuid[])`, [wsId, uniq]);
      if (rows.rows.length !== uniq.length) throw new WsError('NOT_FOUND', 'Some of the chosen items were not found');
      const who = await tx.query<{ name: string | null }>(`SELECT stage_name AS name FROM users WHERE user_id = $1`, [userId]);
      return { rows: uniq.map((i) => rows.rows.find((r) => r.id === i)!), who: who.rows[0]?.name ?? null };
    }).catch(mapDbError);

    // Fetch each original and re-check its hash before it goes into a bundle someone may put before a court.
    let total = 0;
    const payloads: Uint8Array[] = [];
    const items: BsaItem[] = [];
    for (const [n, r] of g.rows.entries()) {
      let bytes: Uint8Array;
      try {
        bytes = await this.store.get(r.key);
      } catch {
        throw new WsError('INVALID', `The stored file for item ${n + 1} could not be read, so no bundle was made`);
      }
      if (sha256Hex(bytes) !== r.sha) throw new WsError('INVALID', `Item ${n + 1} no longer matches its recorded SHA-256, so no bundle was made. Contact support.`);
      total += bytes.length;
      if (total > BSA_MAX_BYTES) throw new WsError('INVALID', 'These files are too large for one bundle. Pick fewer.');
      payloads.push(bytes);
      items.push({
        id: r.id, file: payloadName(n, r.id, r.type ?? ''), kind: kindOf(r), sourceChannel: r.channel, sourceRef: r.webhook, contentType: r.type ?? 'application/octet-stream', sizeBytes: bytes.length,
        sha256: r.sha, ingestedAtUtc: r.at, serverRegion: r.region, storageKey: r.key, approval: r.approval, gigTitle: r.gig, senderMeta: r.meta,
      });
    }

    const certificate = await renderCertificate(items, { generatedAt: at, by: g.who ?? userId, workspaceId: wsId });
    const enc = (s: string) => new TextEncoder().encode(s);
    const content: Record<string, Uint8Array> = { '00_README.txt': enc(bsaReadme(items.length, asOf)), 'Certificate_s63_4_c.pdf': certificate, 'MANIFEST.csv': enc(bsaManifestCsv(items)), 'MANIFEST.json': enc(bsaManifestJson(items, at.toISOString())) };
    items.forEach((it, i) => (content[`payloads/${it.file}`] = payloads[i]!));
    content['MANIFEST_SHA256.txt'] = enc(Object.entries(content).map(([p, b]) => `${sha256Hex(b)}  ${p}`).join('\n') + '\n');
    const mtime = new Date(`${asOf}T00:00:00Z`);
    const zip = zipSync(Object.fromEntries(Object.entries(content).map(([p, b]) => [p, [b, { mtime, level: 0 }] as [Uint8Array, { mtime: Date; level: 0 }]])));
    const sha = sha256Hex(zip);
    const key = `bsa/${wsId}/${sha}.zip`;
    await this.store.putOnce(key, zip);
    await this.db
      .asUser(userId, (tx) => tx.query(`SELECT app.record_bsa_bundle($1, $2::uuid[], $3, $4, $5)`, [wsId, uniq, key, sha, zip.length]))
      .catch((e) => {
        const m = (e as Error).message ?? '';
        if (/BSA_FORBIDDEN/.test(m)) throw new WsError('FORBIDDEN');
        if (/BSA_UNKNOWN_ARTIFACT/.test(m)) throw new WsError('NOT_FOUND', 'Some of the chosen items were not found');
        return mapDbError(e);
      });
    return { bytes: zip, sha256: sha, name: `BSA_63-4-c_Bundle_${asOf}.zip` };
  }
}

/** Certificate PDF. Part A is filled from our records; Part B is left for an advocate or expert. */
export async function renderCertificate(items: readonly BsaItem[], ctx: { generatedAt: Date; by: string; workspaceId: string }): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle('Certificate under section 63(4)(c), Bharatiya Sakshya Adhiniyam, 2023');
  pdf.setProducer('StageLedger');
  pdf.setCreationDate(ctx.generatedAt);
  pdf.setModificationDate(ctx.generatedAt);
  const reg: Face = { base: await pdf.embedFont(fx.latin, { subset: true }), rupee: await pdf.embedFont(fx.ext, { subset: true }) };
  const bold: Face = { base: await pdf.embedFont(fx.latinBold, { subset: true }), rupee: await pdf.embedFont(fx.extBold, { subset: true }) };
  const M = 50;
  const max = 595 - 2 * M;
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.4, 0.42, 0.47);
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = pdf.addPage([595, 842]); y = 790; };
  const para = (face: Face, text: string, size: number, gap = 6, color = ink, indent = 0) => {
    for (const line of wrap(face, text, size, max - indent)) {
      if (y < 60) newPage();
      draw(page, face, line, M + indent, y, size, color);
      y -= size + 3;
    }
    y -= gap;
  };
  const when = `${formatDateIN(ctx.generatedAt)} ${formatTimeIST(ctx.generatedAt)} IST`;

  newPage();
  para(bold, 'Certificate under section 63(4)(c) of the Bharatiya Sakshya Adhiniyam, 2023', 14, 4);
  para(reg, `Template ${BSA_TEMPLATE_VERSION} (draft, not yet reviewed by an advocate)`, 8.5, 12, muted);
  para(bold, 'PART A: Records produced by the system (filled in by StageLedger)', 11, 6);
  para(reg, `Bundle prepared: ${when}`, 9.5, 2);
  para(reg, `Prepared by (account holder): ${ctx.by}`, 9.5, 2);
  para(reg, `Workspace: ${ctx.workspaceId}`, 9.5, 2);
  para(reg, 'System: StageLedger evidence vault. Files are stored unchanged in write-once object storage; the SHA-256 is computed on the exact bytes received, before any processing, and checked again when this bundle was made.', 9.5, 2);
  para(reg, `Hash algorithm: SHA-256. Items in this bundle: ${items.length}.`, 9.5, 12);
  items.forEach((it, n) => {
    para(bold, `Item ${n + 1}: payloads/${it.file}`, 10, 3);
    para(reg, `Artifact ID: ${it.id}`, 9, 1, ink, 10);
    para(reg, `Type: ${it.kind}. Received through: ${it.sourceChannel}${it.sourceRef ? ` (reference ${it.sourceRef})` : ''}. ${it.contentType}, ${it.sizeBytes} bytes.`, 9, 1, ink, 10);
    para(reg, `SHA-256: ${it.sha256.slice(0, 32)}`, 9, 0, ink, 10);
    para(reg, `${it.sha256.slice(32)}`, 9, 1, ink, 10);
    para(reg, `Server region: ${it.serverRegion}. Storage location: ${it.storageKey}`, 9, 1, ink, 10);
    para(reg, 'Chain of custody:', 9, 0, muted, 10);
    para(reg, `1. Received ${it.ingestedAtUtc} (UTC) through ${it.sourceChannel} and stored with the hash above.`, 9, 0, ink, 20);
    para(reg, `2. Review status in the vault: ${it.approval}.`, 9, 0, ink, 20);
    para(reg, `3. Hash re-checked and the file copied into this bundle on ${when}.`, 9, 8, ink, 20);
  });

  newPage();
  const warn = rgb(0.7, 0.1, 0.1);
  para(bold, 'PART B: To be completed by the certifying advocate or expert', 12, 6);
  para(bold, 'IMPORTANT: Part B is blank. It must be reviewed and signed by a practising advocate or a qualified expert before this certificate is submitted to any court. StageLedger does not certify anything and gives no legal advice.', 10, 14, warn);
  for (const label of ['Name', 'Designation and enrolment / registration number', 'Statement of the basis on which the electronic records are certified', 'Place', 'Date', 'Signature']) {
    para(reg, `${label}:`, 10, 4);
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: M + max, y: y + 2 }, thickness: 0.5, color: muted });
    y -= 22;
  }
  return pdf.save();
}
