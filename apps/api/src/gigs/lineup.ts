import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export interface LineupEntry {
  id: string;
  userId: string;
  name: string | null;
  roleLabel: string;
  offerStatus: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'SUB_CASCADED';
  /** Managers see everyone's payout; each person sees only their own (US-00.06). */
  payoutPaise: number | null;
}

/** Who is playing a gig, and each person's answer to the offer (US-03.12). Runs under the caller's row-level security. */
export class LineupRepo {
  constructor(private readonly db: Db) {}

  private async requireManagerOfGig(tx: Db, gigId: string): Promise<{ workspaceId: string }> {
    const r = await tx.query<{ workspace_id: string; ok: boolean }>(`SELECT workspace_id, app.can_manage(workspace_id) AS ok FROM gigs WHERE gig_id = $1`, [gigId]);
    if (!r.rows[0]) throw new WsError('NOT_FOUND');
    if (!r.rows[0].ok) throw new WsError('FORBIDDEN');
    return { workspaceId: r.rows[0].workspace_id };
  }

  list(userId: string, gigId: string): Promise<LineupEntry[]> {
    return this.db
      .asUser(userId, async (tx) => {
        const g = await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1`, [gigId]);
        if (!g.rows.length) throw new WsError('NOT_FOUND');
        const r = await tx.query<{ split_id: string; user_id: string; name: string | null; role_label: string; offer_status: LineupEntry['offerStatus']; payout: string }>(
          `SELECT s.split_id, s.user_id, COALESCE(d.stage_name, d.legal_name) AS name, s.role_label, s.offer_status, s.payout_paise::text AS payout
           FROM gig_lineup_splits s LEFT JOIN member_directory d ON d.user_id = s.user_id AND d.workspace_id = s.workspace_id
           WHERE s.gig_id = $1 ORDER BY s.role_label, name`,
          [gigId],
        );
        return r.rows.map((x) => ({ id: x.split_id, userId: x.user_id, name: x.name, roleLabel: x.role_label, offerStatus: x.offer_status, payoutPaise: Number(x.payout) }));
      })
      .catch(mapDbError);
  }

  add(userId: string, gigId: string, a: { memberId: string; roleLabel: string; payoutPaise?: number }): Promise<{ id: string }> {
    return this.db
      .asUser(userId, async (tx) => {
        const { workspaceId } = await this.requireManagerOfGig(tx, gigId);
        // Only current members who can play (not the accountant) may be put on a gig.
        const m = await tx.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND role <> 'ROLE_CA_READONLY'`, [workspaceId, a.memberId]);
        if (!m.rows.length) throw new WsError('INVALID', 'Only band members can be added to a gig');
        const r = await tx.query<{ split_id: string }>(
          `INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, payout_paise) VALUES ($1,$2,$3,$4,$5) RETURNING split_id`,
          [gigId, workspaceId, a.memberId, a.roleLabel, a.payoutPaise ?? 0],
        );
        return { id: (r.rows[0] as { split_id: string }).split_id };
      })
      .catch(mapDbError);
  }

  remove(userId: string, gigId: string, splitId: string): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        await this.requireManagerOfGig(tx, gigId);
        const r = await tx.query(`DELETE FROM gig_lineup_splits WHERE split_id = $1 AND gig_id = $2 RETURNING split_id`, [splitId, gigId]);
        if (!r.rows.length) throw new WsError('NOT_FOUND');
      })
      .catch(mapDbError);
  }

  /** Accept or decline my place on a gig. A decline is the cue for the app to offer "block this date everywhere" (US-03.12 AC-3). */
  respond(userId: string, gigId: string, answer: 'ACCEPTED' | 'DECLINED'): Promise<{ status: string; suggestBlackout: boolean }> {
    return this.db
      .asUser(userId, async (tx) => {
        const r = await tx.query(`UPDATE gig_lineup_splits SET offer_status = $3 WHERE gig_id = $1 AND user_id = $2 RETURNING split_id`, [gigId, userId, answer]);
        if (!r.rows.length) throw new WsError('NOT_FOUND');
        return { status: answer, suggestBlackout: answer === 'DECLINED' };
      })
      .catch(mapDbError);
  }
}
