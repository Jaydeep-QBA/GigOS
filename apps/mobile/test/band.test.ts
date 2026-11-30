import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/auth/api';
import { createBandApi, type LineupEntry, type Member, type MyInvitation } from '../src/band/api';
import { buildInvite, buildLineupEntry, dayRangeIST, rupeesToPaise } from '../src/band/form';
import { addableMembers, bandWorkspaces, inviteDeliveryText, invitationText, lineupLine, maskPhone, memberLine, offerLine, sortMembers } from '../src/band/viewmodel';

describe('rupees typed by people', () => {
  it.each([['1,25,000', 12_500_000], ['18000.50', 1_800_050], ['₹ 2,250', 225_000], ['0', 0]])('%s → %i paise', (i, p) => expect(rupeesToPaise(i)).toBe(p));
  it.each(['abc', '-5', '1.234', '', '1,2,x'])('rejects %s', (i) => expect(rupeesToPaise(i)).toBeNull());
});

describe('invite form (US-00.04)', () => {
  const base = { phone: '98200 66001', role: 'ROLE_CREW' as const, instrument: ' Bass ', feeRupees: '20,000' };
  it('sends the 10 digits, the role, a trimmed instrument and the fee in paise', () => {
    expect(buildInvite(base, 'BAND')).toEqual({ ok: true, payload: { phone: '9820066001', role: 'ROLE_CREW', instrument: 'Bass', defaultFeePaise: 2_000_000 } });
  });
  it('accepts +91 and 0 prefixes', () => {
    for (const p of ['+91 98200-66001', '09820066001', '919820066001']) expect(buildInvite({ ...base, phone: p }, 'BAND').ok).toBe(true);
  });
  it('reports every problem at once', () => {
    const r = buildInvite({ ...base, phone: '12345', feeRupees: 'lots' }, 'BAND');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['fee', 'phone']);
  });
  it('a personal workspace can only invite an accountant, who has no fee', () => {
    expect(buildInvite(base, 'SOLO')).toMatchObject({ ok: false, errors: { role: 'Create a band to invite bandmates' } });
    expect(buildInvite({ ...base, role: 'ROLE_CA_READONLY' }, 'SOLO')).toEqual({ ok: true, payload: { phone: '9820066001', role: 'ROLE_CA_READONLY', instrument: 'Bass', defaultFeePaise: undefined } });
  });
});

describe('lineup form (US-03.12)', () => {
  it('needs a person and a role; payout is optional', () => {
    expect(buildLineupEntry({ memberId: 'u1', roleLabel: ' FOH ', payoutRupees: '12,000' })).toEqual({ ok: true, payload: { memberId: 'u1', roleLabel: 'FOH', payoutPaise: 1_200_000 } });
    expect(buildLineupEntry({ memberId: 'u1', roleLabel: 'Drums', payoutRupees: '' })).toMatchObject({ ok: true, payload: { payoutPaise: undefined } });
    const r = buildLineupEntry({ memberId: '', roleLabel: '', payoutRupees: 'x' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['member', 'payout', 'role']);
  });
  it('a declined gig can block the whole IST day everywhere', () => {
    expect(dayRangeIST('2026-12-14')).toEqual({ startsAt: '2026-12-14T00:00:00+05:30', endsAt: '2026-12-15T00:00:00+05:30' });
    expect(dayRangeIST('2026-12-31').endsAt).toBe('2027-01-01T00:00:00+05:30');
  });
});

const m = (o: Partial<Member>): Member => ({ userId: 'u', name: 'N', role: 'ROLE_CREW', instrument: null, isMe: false, ...o });

describe('Band screen wording', () => {
  it('sorts admins first, then crew, then the accountant', () => {
    const s = sortMembers([m({ name: 'Zed', role: 'ROLE_CREW' }), m({ name: 'CA', role: 'ROLE_CA_READONLY' }), m({ name: 'Meera', role: 'ROLE_ADMIN' }), m({ name: 'Arjun', role: 'ROLE_CREW' })]);
    expect(s.map((x) => x.name)).toEqual(['Meera', 'Arjun', 'Zed', 'CA']);
  });
  it('marks you, and shows the instrument', () => {
    expect(memberLine(m({ name: 'Meera', isMe: true, instrument: 'Vocals' }))).toBe('Meera (you) · Vocals');
    expect(memberLine(m({ name: null }))).toBe('Unknown');
  });
  it('explains how an invitation was delivered', () => {
    expect(inviteDeliveryText({ status: 'SENT', channel: 'WHATSAPP', error: null })).toEqual({ text: 'Sent on WhatsApp', tone: 'ok' });
    expect(inviteDeliveryText({ status: 'SENT', channel: 'SMS', error: null }).text).toBe('Sent by SMS');
    expect(inviteDeliveryText({ status: 'PENDING', channel: 'WHATSAPP', error: null }).tone).toBe('wait');
    expect(inviteDeliveryText({ status: 'FAILED', channel: 'SMS', error: 'x' }).tone).toBe('bad');
  });
  it('masks phone numbers in lists', () => expect(maskPhone('+919820066001')).toBe('+91 ••••• 6001'));
  it('words an invitation for the invitee', () => {
    const i: MyInvitation = { id: '1', workspaceId: 'w', workspaceName: 'The Kaveri Collective', workspaceType: 'BAND', role: 'ROLE_CREW', roleLabel: 'crew member', instrument: 'Bass', inviter: 'Meera', expiresAt: '' };
    expect(invitationText(i)).toBe('Meera invited you to join The Kaveri Collective as crew member (Bass)');
    expect(invitationText({ ...i, inviter: null, instrument: null })).toBe('Someone invited you to join The Kaveri Collective as crew member');
  });
  it('offers only workspaces where bandmates can be invited', () => {
    const w = [{ type: 'SOLO', role: 'ROLE_SOLO' }, { type: 'BAND', role: 'ROLE_ADMIN' }, { type: 'BAND', role: 'ROLE_CREW' }, { type: 'AGENCY', role: 'ROLE_ADMIN' }];
    expect(bandWorkspaces(w)).toEqual([{ type: 'BAND', role: 'ROLE_ADMIN' }, { type: 'AGENCY', role: 'ROLE_ADMIN' }]);
  });
  it('shows my answer and my own payout on a gig', () => {
    expect(offerLine('PENDING', 1_200_000)).toBe('Awaiting your reply · your payout ₹12,000');
    expect(offerLine('ACCEPTED', 0)).toBe('You accepted');
    expect(offerLine(null, 5)).toBeNull();
  });
  it('describes lineup rows and who can still be added', () => {
    const l: LineupEntry = { id: 's', userId: 'u1', name: 'Rohan', roleLabel: 'FOH', offerStatus: 'DECLINED', payoutPaise: 1_200_000 };
    expect(lineupLine(l)).toBe('Rohan · FOH · declined · ₹12,000');
    expect(addableMembers([m({ userId: 'u1' }), m({ userId: 'u2' }), m({ userId: 'u3', role: 'ROLE_CA_READONLY' })], [l]).map((x) => x.userId)).toEqual(['u2']);
  });
});

describe('band API client', () => {
  it('maps a "last admin" conflict to ApiError', async () => {
    const api = createBandApi('http://api', async () => 'T', async () => ({ status: 409, headers: { get: () => null }, json: async () => ({ error: 'LAST_ADMIN' }) }));
    const e = await api.removeMember('w', 'u').catch((x) => x as ApiError);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe('LAST_ADMIN' as never);
  });
  it('unwraps the invitation list', async () => {
    const api = createBandApi('http://api', async () => 'T', async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ invitations: [{ id: 'i' }] }) }));
    expect(await api.myInvitations()).toEqual([{ id: 'i' }]);
  });
});
