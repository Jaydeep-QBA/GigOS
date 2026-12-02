import { aiQuota, entitlements, gigLimit, PLAN_LABEL, todayIST, type AiQuota, type GigLimit, type Plan } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export interface PlanLimits { aiDocCap?: number; freeAiDocCap?: number }

/** Gigs created this month (India time) in a workspace, counting cancelled ones so a limit cannot be dodged by cancelling. */
export async function gigsThisMonth(tx: Db, workspaceId: string, now: Date): Promise<{ plan: Plan; used: number }> {
  const r = await tx.query<{ plan: Plan; n: string }>(
    `SELECT w.plan, (SELECT count(*) FROM gigs g WHERE g.workspace_id = w.workspace_id
        AND date_trunc('month', g.created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', $2::timestamptz AT TIME ZONE 'Asia/Kolkata'))::text AS n
     FROM workspaces w WHERE w.workspace_id = $1`, [workspaceId, now.toISOString()]);
  if (!r.rows[0]) return { plan: 'FREE', used: 0 };
  return { plan: r.rows[0].plan, used: Number(r.rows[0].n) };
}

export interface PlanSummary {
  plan: Plan; planLabel: string;
  gigs: GigLimit;
  ai: AiQuota;
  /** Crew, guest promoter and accountant seats never cost anything. */
  freeSeats: string[];
  period: string;
}

export class PlanService {
  constructor(private readonly db: Db, private readonly limits: PlanLimits = {}, private readonly now: () => Date = () => new Date()) {}

  summary(userId: string, ws: string): Promise<PlanSummary> {
    const now = this.now();
    const period = todayIST(now).slice(0, 7);
    return this.db.asUser(userId, async (tx) => {
      const m = await tx.query<{ manage: boolean }>(`SELECT app.can_manage($1) AS manage FROM workspaces WHERE workspace_id = $1`, [ws]);
      if (!m.rows[0]) throw new WsError('NOT_FOUND');
      if (!m.rows[0].manage) throw new WsError('FORBIDDEN');
      const g = await gigsThisMonth(tx, ws, now);
      const u = await tx.query<{ used: number }>(`SELECT used FROM usage_counters WHERE workspace_id = $1 AND period = $2 AND kind = 'AI_DOC'`, [ws, period]);
      return {
        plan: g.plan, planLabel: PLAN_LABEL[g.plan], gigs: gigLimit(g.plan, g.used, this.limits), ai: aiQuota(g.plan, u.rows[0]?.used ?? 0, this.limits),
        freeSeats: ['Crew', 'Guest promoter', 'Accountant (read-only)'], period,
      };
    }).catch(mapDbError);
  }

  /**
   * A forwarded document is always hashed and stored. This decides whether the AI reads it now or it waits for a person.
   * The count goes up in one statement that refuses to pass the cap, so two documents at once cannot both take the last place.
   */
  async routeDocument(workspaceId: string, sha256Hex: string, now: Date = this.now()): Promise<'EXTRACT' | 'MANUAL_REVIEW'> {
    return this.db.transaction(async (tx) => {
      const p = await tx.query<{ plan: Plan }>(`SELECT plan FROM workspaces WHERE workspace_id = $1`, [workspaceId]);
      if (!p.rows[0]) throw new WsError('NOT_FOUND');
      const cap = entitlements(p.rows[0].plan, this.limits).aiDocsPerMonth;
      const period = todayIST(now).slice(0, 7);
      const r = await tx.query(
        `INSERT INTO usage_counters (workspace_id, period, kind, used) VALUES ($1, $2, 'AI_DOC', 1)
         ON CONFLICT (workspace_id, period, kind) DO UPDATE SET used = usage_counters.used + 1 WHERE usage_counters.used < $3 RETURNING used`, [workspaceId, period, cap]);
      if (r.rows.length) return 'EXTRACT' as const;
      await tx.query(`UPDATE evidence_artifacts SET approval_status = 'MANUAL_REVIEW' WHERE workspace_id = $1 AND sha256_hex = $2 AND approval_status = 'PENDING_REVIEW'`, [workspaceId, sha256Hex]);
      return 'MANUAL_REVIEW' as const;
    });
  }
}
