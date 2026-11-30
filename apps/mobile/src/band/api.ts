import { createHttp, type FetchLike } from '../auth/api';

export type MemberRole = 'ROLE_SOLO' | 'ROLE_ADMIN' | 'ROLE_CREW' | 'ROLE_CA_READONLY';
export type InviteRole = 'ROLE_ADMIN' | 'ROLE_CREW' | 'ROLE_CA_READONLY';

export interface Member {
  userId: string;
  name: string | null;
  role: MemberRole;
  instrument: string | null;
  isMe: boolean;
  /** Managers only. */
  defaultFeePaise?: number | null;
}

export interface PendingInvite {
  id: string;
  phone: string;
  role: InviteRole;
  instrument: string | null;
  defaultFeePaise: number | null;
  delivery: { status: 'PENDING' | 'SENT' | 'FAILED'; channel: 'WHATSAPP' | 'SMS'; error: string | null };
  expiresAt: string;
}

export interface Members {
  role: MemberRole;
  canManage: boolean;
  members: Member[];
  invites?: PendingInvite[];
}

export interface MyInvitation {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceType: string;
  role: InviteRole;
  roleLabel: string;
  instrument: string | null;
  inviter: string | null;
  expiresAt: string;
}

export interface LineupEntry {
  id: string;
  userId: string;
  name: string | null;
  roleLabel: string;
  offerStatus: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'SUB_CASCADED';
  payoutPaise: number | null;
}

export interface InvitePayload {
  phone: string;
  role: InviteRole;
  instrument?: string;
  defaultFeePaise?: number;
}

export function createBandApi(baseUrl: string, getToken: () => Promise<string | null>, fetchImpl?: FetchLike) {
  const call = createHttp(baseUrl, fetchImpl, getToken);
  return {
    createBand: (name: string) => call<{ id: string }>('POST', '/workspaces', { name, type: 'BAND' }),
    members: (wsId: string) => call<Members>('GET', `/workspaces/${wsId}/members`),
    invite: (wsId: string, p: InvitePayload) => call<{ id: string }>('POST', `/workspaces/${wsId}/invites`, p),
    revokeInvite: (wsId: string, inviteId: string) => call<void>('DELETE', `/workspaces/${wsId}/invites/${inviteId}`),
    changeMember: (wsId: string, userId: string, patch: { role?: 'ROLE_ADMIN' | 'ROLE_CREW'; instrument?: string; defaultFeePaise?: number }) =>
      call<void>('PATCH', `/workspaces/${wsId}/members/${userId}`, patch),
    removeMember: (wsId: string, userId: string) => call<void>('DELETE', `/workspaces/${wsId}/members/${userId}`),
    myInvitations: () => call<{ invitations: MyInvitation[] }>('GET', '/me/invitations').then((r) => r.invitations),
    accept: (id: string) => call<{ workspaceId: string }>('POST', `/me/invitations/${id}/accept`),
    decline: (id: string) => call<void>('POST', `/me/invitations/${id}/decline`),
    lineup: (gigId: string) => call<{ lineup: LineupEntry[] }>('GET', `/gigs/${gigId}/lineup`).then((r) => r.lineup),
    addToLineup: (gigId: string, p: { memberId: string; roleLabel: string; payoutPaise?: number }) => call<{ id: string }>('POST', `/gigs/${gigId}/lineup`, p),
    removeFromLineup: (gigId: string, splitId: string) => call<void>('DELETE', `/gigs/${gigId}/lineup/${splitId}`),
    respond: (gigId: string, answer: 'ACCEPTED' | 'DECLINED') => call<{ status: string; suggestBlackout: boolean }>('POST', `/gigs/${gigId}/respond`, { answer }),
  };
}

export type BandApi = ReturnType<typeof createBandApi>;
