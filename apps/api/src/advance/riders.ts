import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export interface InputChannel { channel: number; source: string; mic: string; stand: string }
export interface RiderVersionOut {
  versionId: string; riderId: string; riderName: string; version: number; label: string; inputList: InputChannel[]; requirements: string[]; notes: string | null;
  hasPdf: boolean; hasPlot: boolean; pdfSha256: string | null; plotSha256: string | null; createdAt: string;
}
export interface RiderOut { riderId: string; name: string; isDefault: boolean; versions: RiderVersionOut[] }
/** The rider a gig uses, and why: the one chosen for the gig, or the workspace default's newest version. */
export interface GigRider extends RiderVersionOut { source: 'GIG' | 'DEFAULT' }

export const MAX_RIDER_FILE_BYTES = 8 * 1024 * 1024;
const PLOT_TYPES = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp']]);

interface VRow {
  version_id: string; rider_id: string; rider_name: string; version: number; label: string; input_list: InputChannel[]; requirements: string[]; notes: string | null;
  pdf_key: string | null; plot_key: string | null; pdf_sha: string | null; plot_sha: string | null; created: string;
}
const V_COLS = `v.version_id, v.rider_id, r.name AS rider_name, v.version, v.label, v.input_list, v.requirements, v.notes, v.pdf_key, v.plot_key, v.pdf_sha256 AS pdf_sha, v.plot_sha256 AS plot_sha,
  to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created`;
const V_FROM = `FROM rider_versions v JOIN riders r ON r.rider_id = v.rider_id`;
const toVersion = (r: VRow): RiderVersionOut => ({
  versionId: r.version_id, riderId: r.rider_id, riderName: r.rider_name, version: r.version, label: r.label, inputList: r.input_list, requirements: r.requirements, notes: r.notes,
  hasPdf: !!r.pdf_key, hasPlot: !!r.plot_key, pdfSha256: r.pdf_sha, plotSha256: r.plot_sha, createdAt: r.created,
});

/** The rider that applies to a gig, for the Day Sheet and the advance. Runs inside the caller's transaction, so row-level security still applies. */
export async function riderForGig(tx: Db, gigId: string): Promise<GigRider | null> {
  const g = await tx.query<{ ws: string; rv: string | null }>(`SELECT workspace_id AS ws, rider_version_id AS rv FROM gigs WHERE gig_id = $1`, [gigId]);
  const gig = g.rows[0];
  if (!gig) return null;
  if (gig.rv) {
    const own = await tx.query<VRow>(`SELECT ${V_COLS} ${V_FROM} WHERE v.version_id = $1`, [gig.rv]);
    if (own.rows[0]) return { ...toVersion(own.rows[0]), source: 'GIG' };
  }
  const def = await tx.query<VRow>(`SELECT ${V_COLS} ${V_FROM} WHERE r.workspace_id = $1 AND r.is_default ORDER BY v.version DESC LIMIT 1`, [gig.ws]);
  return def.rows[0] ? { ...toVersion(def.rows[0]), source: 'DEFAULT' } : null;
}

export interface VersionIn { label: string; inputList: InputChannel[]; requirements: string[]; notes?: string | null }

/** Reusable tech riders, input lists and stage plots (US-04.07). */
export class RiderService {
  constructor(private readonly db: Db, private readonly store: EvidenceStore) {}

  private async manage(tx: Db, ws: string): Promise<void> {
    const r = await tx.query<{ role: string | null; ok: boolean }>(`SELECT app.role_in($1) AS role, app.can_manage($1) AS ok`, [ws]);
    if (!r.rows[0]?.role) throw new WsError('NOT_FOUND');
    if (!r.rows[0].ok) throw new WsError('FORBIDDEN');
  }

  list(userId: string, ws: string): Promise<RiderOut[]> {
    return this.db.asUser(userId, async (tx) => {
      const role = (await tx.query<{ role: string | null }>(`SELECT app.role_in($1) AS role`, [ws])).rows[0]?.role;
      if (!role || role === 'ROLE_CA_READONLY') throw new WsError(role ? 'FORBIDDEN' : 'NOT_FOUND');
      const rs = await tx.query<{ rider_id: string; name: string; is_default: boolean }>(`SELECT rider_id, name, is_default FROM riders WHERE workspace_id = $1 ORDER BY is_default DESC, lower(name)`, [ws]);
      const vs = await tx.query<VRow>(`SELECT ${V_COLS} ${V_FROM} WHERE v.workspace_id = $1 ORDER BY v.version DESC`, [ws]);
      return rs.rows.map((r) => ({ riderId: r.rider_id, name: r.name, isDefault: r.is_default, versions: vs.rows.filter((v) => v.rider_id === r.rider_id).map(toVersion) }));
    }).catch(mapDbError);
  }

  create(userId: string, ws: string, name: string, makeDefault = false): Promise<{ riderId: string; name: string; isDefault: boolean }> {
    return this.db.asUser(userId, async (tx) => {
      await this.manage(tx, ws);
      const first = !(await tx.query(`SELECT 1 FROM riders WHERE workspace_id = $1`, [ws])).rows.length;
      const isDefault = makeDefault || first;
      if (isDefault) await tx.query(`UPDATE riders SET is_default = false WHERE workspace_id = $1`, [ws]);
      const r = await tx.query<{ rider_id: string }>(`INSERT INTO riders (workspace_id, name, is_default) VALUES ($1, btrim($2), $3) RETURNING rider_id`, [ws, name, isDefault]);
      return { riderId: (r.rows[0] as { rider_id: string }).rider_id, name: name.trim(), isDefault };
    }).catch((e: Error) => {
      if (/riders_name/.test(e.message)) throw new WsError('DUPLICATE', 'You already have a rider with that name');
      return mapDbError(e);
    });
  }

  setDefault(userId: string, ws: string, riderId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      await this.manage(tx, ws);
      if (!(await tx.query(`SELECT 1 FROM riders WHERE rider_id = $1 AND workspace_id = $2`, [riderId, ws])).rows.length) throw new WsError('NOT_FOUND');
      await tx.query(`UPDATE riders SET is_default = false WHERE workspace_id = $1 AND is_default`, [ws]);
      await tx.query(`UPDATE riders SET is_default = true WHERE rider_id = $1`, [riderId]);
    }).catch(mapDbError);
  }

  /** Saves the next version. Earlier versions stay exactly as they were, and gigs that use them keep using them. */
  addVersion(userId: string, ws: string, riderId: string, p: VersionIn): Promise<RiderVersionOut> {
    return this.db.asUser(userId, async (tx) => {
      await this.manage(tx, ws);
      if (!(await tx.query(`SELECT 1 FROM riders WHERE rider_id = $1 AND workspace_id = $2`, [riderId, ws])).rows.length) throw new WsError('NOT_FOUND');
      const v = await tx.query<{ v: number }>(`SELECT COALESCE(max(version), 0)::int + 1 AS v FROM rider_versions WHERE rider_id = $1`, [riderId]);
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO rider_versions (rider_id, workspace_id, version, label, input_list, requirements, notes, created_by) VALUES ($1,$2,$3,btrim($4),$5::jsonb,$6::jsonb,$7,$8) RETURNING version_id AS id`,
        [riderId, ws, (v.rows[0] as { v: number }).v, p.label, JSON.stringify(p.inputList), JSON.stringify(p.requirements.map((x) => x.trim()).filter(Boolean)), p.notes?.trim() || null, userId]);
      const row = await tx.query<VRow>(`SELECT ${V_COLS} ${V_FROM} WHERE v.version_id = $1`, [(ins.rows[0] as { id: string }).id]);
      return toVersion(row.rows[0] as VRow);
    }).catch(mapDbError);
  }

  /** Attach the rider PDF or the stage plot to a version. Once, right after the version is saved. */
  async putFile(userId: string, versionId: string, kind: 'pdf' | 'plot', bytes: Uint8Array, contentType: string): Promise<RiderVersionOut> {
    if (!bytes.length) throw new WsError('INVALID', 'The file is empty');
    if (bytes.length > MAX_RIDER_FILE_BYTES) throw new WsError('INVALID', 'The file is larger than 8 MB');
    const ext = kind === 'pdf' ? (contentType === 'application/pdf' ? 'pdf' : null) : (PLOT_TYPES.get(contentType) ?? null);
    if (!ext) throw new WsError('INVALID', kind === 'pdf' ? 'The rider must be a PDF' : 'The stage plot must be a PNG, JPEG or WebP image');
    if (kind === 'pdf' && Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new WsError('INVALID', 'That file is not a PDF');
    const meta = await this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ ws: string; pdf: string | null; plot: string | null }>(`SELECT workspace_id AS ws, pdf_key AS pdf, plot_key AS plot FROM rider_versions WHERE version_id = $1`, [versionId]);
      const x = r.rows[0];
      if (!x) throw new WsError('NOT_FOUND');
      await this.manage(tx, x.ws);
      if ((kind === 'pdf' ? x.pdf : x.plot) !== null) throw new WsError('INVALID', 'This version already has that file. Save a new version to change it.');
      return x.ws;
    }).catch(mapDbError);
    const key = `riders/${meta}/${versionId}.${kind === 'pdf' ? 'pdf' : `plot.${ext}`}`;
    await this.store.putOnce(key, bytes);
    const sha = sha256Hex(bytes);
    return this.db.asUser(userId, async (tx) => {
      if (kind === 'pdf') await tx.query(`UPDATE rider_versions SET pdf_key = $2, pdf_sha256 = $3 WHERE version_id = $1 AND pdf_key IS NULL`, [versionId, key, sha]);
      else await tx.query(`UPDATE rider_versions SET plot_key = $2, plot_sha256 = $3, plot_type = $4 WHERE version_id = $1 AND plot_key IS NULL`, [versionId, key, sha, contentType]);
      const row = await tx.query<VRow>(`SELECT ${V_COLS} ${V_FROM} WHERE v.version_id = $1`, [versionId]);
      return toVersion(row.rows[0] as VRow);
    }).catch(mapDbError);
  }

  /** Link a version to one gig, or pass null to go back to the default. */
  setForGig(userId: string, gigId: string, versionId: string | null): Promise<GigRider | null> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ ws: string }>(`SELECT workspace_id AS ws FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows[0]) throw new WsError('NOT_FOUND');
      await this.manage(tx, g.rows[0].ws);
      if (versionId && !(await tx.query(`SELECT 1 FROM rider_versions WHERE version_id = $1 AND workspace_id = $2`, [versionId, g.rows[0].ws])).rows.length) throw new WsError('NOT_FOUND', 'That rider version is not yours');
      await tx.query(`UPDATE gigs SET rider_version_id = $2 WHERE gig_id = $1`, [gigId, versionId]);
      return riderForGig(tx, gigId);
    }).catch(mapDbError);
  }

  forGig(userId: string, gigId: string): Promise<GigRider | null> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows.length) throw new WsError('NOT_FOUND');
      return riderForGig(tx, gigId);
    }).catch(mapDbError);
  }

  /** The files of the rider a gig uses, for anyone who can see the gig (crew included). */
  async gigFile(userId: string, gigId: string, kind: 'pdf' | 'plot'): Promise<{ bytes: Uint8Array; contentType: string; name: string }> {
    const found = await this.db.asUser(userId, async (tx) => {
      const g = await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1`, [gigId]);
      if (!g.rows.length) throw new WsError('NOT_FOUND');
      const r = await riderForGig(tx, gigId);
      if (!r) throw new WsError('NOT_FOUND', 'No rider for this gig');
      const k = await tx.query<{ key: string | null; type: string | null }>(`SELECT ${kind === 'pdf' ? 'pdf_key' : 'plot_key'} AS key, ${kind === 'pdf' ? `'application/pdf'` : 'plot_type'} AS type FROM rider_versions WHERE version_id = $1`, [r.versionId]);
      if (!k.rows[0]?.key) throw new WsError('NOT_FOUND', kind === 'pdf' ? 'This rider has no PDF' : 'This rider has no stage plot');
      return { key: k.rows[0].key, type: k.rows[0].type ?? 'application/octet-stream', r };
    }).catch(mapDbError);
    return { bytes: await this.store.get(found.key), contentType: found.type, name: `${found.r.riderName.replace(/[^A-Za-z0-9._-]+/g, '_')}_v${found.r.version}${kind === 'pdf' ? '.pdf' : `.${found.key.split('.').pop()}`}` };
  }
}
