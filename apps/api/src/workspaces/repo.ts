import type { Db } from '../auth/users.js';
import { noteRlsViolation } from '../ops/metrics.js';

export type WsErrorCode =
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'INVALID'
  | 'ALREADY_MEMBER'
  | 'DUPLICATE_INVITE'
  | 'CA_SEAT_TAKEN'
  | 'LAST_ADMIN'
  | 'INVITE_INVALID'
  | 'DUPLICATE';

export class WsError extends Error {
  constructor(
    readonly code: WsErrorCode,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** Translate database errors (constraint names and raised messages) into stable domain errors. */
export function mapDbError(e: unknown): never {
  const m = (e as Error).message ?? '';
  if (/LAST_ADMIN/.test(m)) throw new WsError('LAST_ADMIN', 'A workspace must keep at least one admin');
  if (/one_ca_per_workspace|one_pending_ca_invite/.test(m)) throw new WsError('CA_SEAT_TAKEN', 'This workspace already has an accountant');
  if (/one_pending_invite/.test(m)) throw new WsError('DUPLICATE_INVITE', 'That number already has a pending invitation');
  if (/INVITE_INVALID/.test(m)) throw new WsError('INVITE_INVALID', 'This invitation is not available');
  if (/gig_lineup_splits_gig_id_user_id_role_label_key/.test(m)) throw new WsError('DUPLICATE', 'Already on this gig in that role');
  if (/row-level security|permission denied|RECEIPT_FORBIDDEN/i.test(m)) {
    if (/row-level security/i.test(m)) noteRlsViolation();
    throw new WsError('FORBIDDEN');
  }
  throw e;
}

const ROLE_LABEL: Record<string, string> = { ROLE_ADMIN: 'band admin', ROLE_CREW: 'crew member', ROLE_CA_READONLY: 'accountant (read-only)', ROLE_SOLO: 'owner' };
export const roleLabel = (r: string) => ROLE_LABEL[r] ?? r;

export interface MemberOut {
  userId: string;
  name: string | null;
  role: string;
  instrument: string | null;
  isMe: boolean;
  /** Managers only — members' default fees are private. */
  defaultFeePaise?: number | null;
}

export interface InviteOut {
  id: string;
  phone: string;
  role: string;
  instrument: string | null;
  defaultFeePaise: number | null;
  status: string;
  delivery: { status: string; channel: string; error: string | null };
  expiresAt: string;
}

export interface MyInvitation {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceType: string;
  role: string;
  roleLabel: string;
  instrument: string | null;
  inviter: string | null;
  expiresAt: string;
}

const ISO = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Workspaces, members and invitations. Everything runs under the caller's row-level security. */
export class WorkspaceRepo {
  constructor(private readonly db: Db) {}

  create(userId: string, input: { name: string; type: 'BAND' | 'AGENCY' }): Promise<{ id: string }> {
    return this.db
      .asUser(userId, async (tx) => {
        const w = await tx.query<{ workspace_id: string }>(`INSERT INTO workspaces (type, name, owner_user_id) VALUES ($1, $2, $3) RETURNING workspace_id`, [input.type, input.name, userId]);
        const id = (w.rows[0] as { workspace_id: string }).workspace_id;
        await tx.query(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'ROLE_ADMIN')`, [id, userId]);
        return { id };
      })
      .catch(mapDbError);
  }

  /** The caller's role in the workspace, or null if they are not a member (so we answer 404, not 403). */
  private async roleIn(tx: Db, wsId: string): Promise<string | null> {
    return (await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r ?? null;
  }

  private async requireManager(tx: Db, wsId: string): Promise<{ type: string }> {
    const role = await this.roleIn(tx, wsId);
    if (!role) throw new WsError('NOT_FOUND');
    if (role !== 'ROLE_ADMIN' && role !== 'ROLE_SOLO') throw new WsError('FORBIDDEN');
    const w = await tx.query<{ type: string }>(`SELECT type FROM workspaces WHERE workspace_id = $1`, [wsId]);
    return w.rows[0] as { type: string };
  }

  members(userId: string, wsId: string): Promise<{ role: string; canManage: boolean; members: MemberOut[]; invites?: InviteOut[] }> {
    return this.db
      .asUser(userId, async (tx) => {
        const role = await this.roleIn(tx, wsId);
        if (!role) throw new WsError('NOT_FOUND');
        const canManage = role === 'ROLE_ADMIN' || role === 'ROLE_SOLO';
        // The directory shows names, roles and instruments to every member; fees come only from the manager-only table read.
        const dir = await tx.query<{ user_id: string; stage_name: string | null; legal_name: string | null; role: string; default_instrument: string | null }>(
          `SELECT user_id, stage_name, legal_name, role, default_instrument FROM member_directory WHERE workspace_id = $1 ORDER BY role, stage_name`,
          [wsId],
        );
        const fees = new Map<string, number | null>();
        if (canManage) {
          const f = await tx.query<{ user_id: string; fee: string | null }>(`SELECT user_id, default_fee_paise::text AS fee FROM workspace_members WHERE workspace_id = $1`, [wsId]);
          for (const r of f.rows) fees.set(r.user_id, r.fee === null ? null : Number(r.fee));
        }
        const members: MemberOut[] = dir.rows.map((r) => ({
          userId: r.user_id,
          name: r.stage_name ?? r.legal_name,
          role: r.role,
          instrument: r.default_instrument,
          isMe: r.user_id === userId,
          ...(canManage ? { defaultFeePaise: fees.get(r.user_id) ?? null } : {}),
        }));
        const out: { role: string; canManage: boolean; members: MemberOut[]; invites?: InviteOut[] } = { role, canManage, members };
        if (canManage) {
          const inv = await tx.query<{ invite_id: string; phone_e164: string; role: string; default_instrument: string | null; fee: string | null; status: string; delivery_status: string; delivery_channel: string; delivery_error: string | null; exp: string }>(
            `SELECT invite_id, phone_e164, role, default_instrument, default_fee_paise::text AS fee, status, delivery_status, delivery_channel, delivery_error, ${ISO('expires_at')} AS exp
             FROM invitations WHERE workspace_id = $1 AND status = 'PENDING' ORDER BY created_at`,
            [wsId],
          );
          out.invites = inv.rows.map((i) => ({
            id: i.invite_id, phone: i.phone_e164, role: i.role, instrument: i.default_instrument, defaultFeePaise: i.fee === null ? null : Number(i.fee), status: i.status,
            delivery: { status: i.delivery_status, channel: i.delivery_channel, error: i.delivery_error }, expiresAt: i.exp,
          }));
        }
        return out;
      })
      .catch(mapDbError);
  }

  invite(userId: string, wsId: string, i: { phone: string; role: 'ROLE_ADMIN' | 'ROLE_CREW' | 'ROLE_CA_READONLY'; instrument?: string; defaultFeePaise?: number }): Promise<{ id: string }> {
    return this.db
      .asUser(userId, async (tx) => {
        const ws = await this.requireManager(tx, wsId);
        // Personal workspaces have exactly one owner; the only person you can add is your accountant.
        if (ws.type === 'SOLO' && i.role !== 'ROLE_CA_READONLY') throw new WsError('INVALID', 'Create a band to invite bandmates; a personal workspace can only have an accountant');
        if ((await tx.query<{ r: boolean }>(`SELECT app.phone_is_member($1, $2) AS r`, [wsId, i.phone])).rows[0]?.r) throw new WsError('ALREADY_MEMBER', 'That person is already a member');
        if (i.role === 'ROLE_CA_READONLY' && (await tx.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND role = 'ROLE_CA_READONLY'`, [wsId])).rows.length) {
          throw new WsError('CA_SEAT_TAKEN', 'This workspace already has an accountant');
        }
        const r = await tx.query<{ invite_id: string }>(
          `INSERT INTO invitations (workspace_id, phone_e164, role, default_instrument, default_fee_paise, invited_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING invite_id`,
          [wsId, i.phone, i.role, i.instrument ?? null, i.defaultFeePaise ?? null, userId],
        );
        return { id: (r.rows[0] as { invite_id: string }).invite_id };
      })
      .catch(mapDbError);
  }

  revokeInvite(userId: string, wsId: string, inviteId: string): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        await this.requireManager(tx, wsId);
        const r = await tx.query(`UPDATE invitations SET status = 'REVOKED', resolved_at = now() WHERE invite_id = $1 AND workspace_id = $2 AND status = 'PENDING' RETURNING invite_id`, [inviteId, wsId]);
        if (!r.rows.length) throw new WsError('NOT_FOUND');
      })
      .catch(mapDbError);
  }

  changeMember(userId: string, wsId: string, targetId: string, patch: { role?: 'ROLE_ADMIN' | 'ROLE_CREW'; instrument?: string; defaultFeePaise?: number }): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        await this.requireManager(tx, wsId);
        const cur = await tx.query<{ role: string }>(`SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [wsId, targetId]);
        if (!cur.rows[0]) throw new WsError('NOT_FOUND');
        if (patch.role && (cur.rows[0].role === 'ROLE_SOLO' || cur.rows[0].role === 'ROLE_CA_READONLY')) throw new WsError('INVALID', 'This member’s role cannot be changed');
        await tx.query(
          `UPDATE workspace_members SET role = COALESCE($3, role), default_instrument = COALESCE($4, default_instrument), default_fee_paise = COALESCE($5, default_fee_paise)
           WHERE workspace_id = $1 AND user_id = $2`,
          [wsId, targetId, patch.role ?? null, patch.instrument ?? null, patch.defaultFeePaise ?? null],
        );
      })
      .catch(mapDbError);
  }

  /** Remove someone, or leave yourself. Future gigs are cleared by the database; past payouts stay. */
  removeMember(userId: string, wsId: string, targetId: string): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        const role = await this.roleIn(tx, wsId);
        if (!role) throw new WsError('NOT_FOUND');
        if (targetId !== userId) await this.requireManager(tx, wsId);
        const cur = await tx.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [wsId, targetId]);
        if (!cur.rows.length) throw new WsError('NOT_FOUND');
        await tx.query(`DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [wsId, targetId]);
      })
      .catch(mapDbError);
  }

  myInvitations(userId: string): Promise<MyInvitation[]> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ invite_id: string; ws_id: string; ws_name: string; ws_type: string; role: string; instrument: string | null; inviter: string | null; exp: string }>(
        `SELECT invite_id, ws_id, ws_name, ws_type, role, instrument, inviter, ${ISO('expires_at')} AS exp FROM app.my_invitations()`,
      );
      return r.rows.map((i) => ({ id: i.invite_id, workspaceId: i.ws_id, workspaceName: i.ws_name, workspaceType: i.ws_type, role: i.role, roleLabel: roleLabel(i.role), instrument: i.instrument, inviter: i.inviter, expiresAt: i.exp }));
    });
  }

  accept(userId: string, inviteId: string): Promise<{ workspaceId: string }> {
    return this.db
      .asUser(userId, async (tx) => ({ workspaceId: ((await tx.query<{ w: string }>(`SELECT app.accept_invitation($1) AS w`, [inviteId])).rows[0] as { w: string }).w }))
      .catch(mapDbError);
  }

  decline(userId: string, inviteId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => void (await tx.query(`SELECT app.decline_invitation($1)`, [inviteId]))).catch(mapDbError);
  }
}
