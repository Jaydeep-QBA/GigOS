import type { Db } from '../auth/users.js';
import type { EvidenceStore } from '../evidence.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export interface InboxItem {
  artifactId: string; gigId: string | null; gigTitle: string | null; channel: string; kind: string; name: string; contentType: string | null; sizeBytes: number; sha256: string; receivedAt: string; approvalStatus: string;
}

/** Things that arrive from outside (a promoter's tickets, later the WhatsApp pipeline) wait here until the artist approves them (NFR-06: no unverified writes). */
export class ReviewInbox {
  constructor(private readonly db: Db, private readonly store: EvidenceStore) {}

  private async manage(tx: Db, ws: string): Promise<void> {
    const r = await tx.query<{ role: string | null; ok: boolean }>(`SELECT app.role_in($1) AS role, app.can_manage($1) AS ok`, [ws]);
    if (!r.rows[0]?.role) throw new WsError('NOT_FOUND');
    if (!r.rows[0].ok) throw new WsError('FORBIDDEN');
  }

  list(userId: string, ws: string, status: 'PENDING_REVIEW' | 'APPROVED' | 'ARCHIVED' = 'PENDING_REVIEW'): Promise<InboxItem[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.manage(tx, ws);
      const r = await tx.query<{ id: string; gig: string | null; title: string | null; ch: string; kind: string | null; name: string | null; ct: string | null; size: string | null; sha: string; at: string; st: string }>(
        `SELECT e.artifact_id AS id, e.gig_id AS gig, g.title, e.source_channel AS ch, e.sender_meta->>'kind' AS kind, e.sender_meta->>'name' AS name, e.content_type AS ct, e.size_bytes::text AS size, e.sha256_hex AS sha,
                to_char(e.ingested_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, e.approval_status AS st
         FROM evidence_artifacts e LEFT JOIN gigs g ON g.gig_id = e.gig_id WHERE e.workspace_id = $1 AND e.approval_status = $2 ORDER BY e.ingested_at_utc DESC, e.artifact_id`, [ws, status]);
      return r.rows.map((x) => ({ artifactId: x.id, gigId: x.gig, gigTitle: x.title, channel: x.ch, kind: (x.kind ?? '').replace('ADVANCE_UPLOAD_', 'Promoter upload: ').replace(/_/g, ' '), name: x.name ?? '', contentType: x.ct, sizeBytes: Number(x.size ?? 0), sha256: x.sha, receivedAt: x.at, approvalStatus: x.st }));
    }).catch(mapDbError);
  }

  async decide(userId: string, ws: string, artifactId: string, to: 'APPROVED' | 'ARCHIVED'): Promise<void> {
    await this.db.asUser(userId, async (tx) => {
      await this.manage(tx, ws);
      const r = await tx.query(`UPDATE evidence_artifacts SET approval_status = $3 WHERE artifact_id = $1 AND workspace_id = $2 AND approval_status = 'PENDING_REVIEW' RETURNING artifact_id`, [artifactId, ws, to]);
      if (!r.rows.length) throw new WsError('NOT_FOUND', 'That item is not waiting for review');
    }).catch(mapDbError);
  }

  async file(userId: string, ws: string, artifactId: string): Promise<{ bytes: Uint8Array; contentType: string; name: string }> {
    const m = await this.db.asUser(userId, async (tx) => {
      await this.manage(tx, ws);
      const r = await tx.query<{ key: string; ct: string | null; name: string | null }>(`SELECT raw_object_key AS key, content_type AS ct, sender_meta->>'name' AS name FROM evidence_artifacts WHERE artifact_id = $1 AND workspace_id = $2`, [artifactId, ws]);
      if (!r.rows[0]) throw new WsError('NOT_FOUND');
      return r.rows[0];
    }).catch(mapDbError);
    return { bytes: await this.store.get(m.key), contentType: m.ct ?? 'application/octet-stream', name: m.name ?? 'file' };
  }
}
