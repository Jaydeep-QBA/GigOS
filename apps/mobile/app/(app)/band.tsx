import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import type { InviteRole, Members, MyInvitation } from '../../src/band/api';
import { buildInvite, type InviteErrors, type InviteForm } from '../../src/band/form';
import { bandWorkspaces, inviteDeliveryText, invitationText, maskPhone, memberLine, ROLE_TEXT, sortMembers } from '../../src/band/viewmodel';
import type { Workspace } from '../../src/calendar/gigs-api';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

const EMPTY: InviteForm = { phone: '', role: 'ROLE_CREW', instrument: '', feeRupees: '' };

const MESSAGES: Partial<Record<string, string>> = {
  LAST_ADMIN: 'A band must keep at least one admin. Make someone else an admin first.',
  ALREADY_MEMBER: 'That person is already in this band.',
  DUPLICATE_INVITE: 'That number already has a pending invitation.',
  CA_SEAT_TAKEN: 'This band already has an accountant.',
  INVITE_INVALID: 'This invitation is no longer available.',
  FORBIDDEN: 'Only a band admin can do that.',
  NETWORK: 'No internet connection.',
};

export default function BandScreen() {
  const router = useRouter();
  const { gigs: gigsApi, band: api } = useAuth();
  const [invitations, setInvitations] = useState<MyInvitation[]>([]);
  const [bands, setBands] = useState<Workspace[]>([]);
  const [wsId, setWsId] = useState<string | undefined>();
  const [data, setData] = useState<Members | null>(null);
  const [form, setForm] = useState<InviteForm>(EMPTY);
  const [errors, setErrors] = useState<InviteErrors>({});
  const [newBand, setNewBand] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fail = (e: unknown) => setError(e instanceof ApiError ? (MESSAGES[e.code] ?? 'That did not work. Please try again.') : 'That did not work. Please try again.');

  const load = useCallback(
    async (pick?: string) => {
      setLoading(true);
      setError(null);
      try {
        setInvitations(await api.myInvitations());
        const mine = bandWorkspaces(await gigsApi.workspaces());
        setBands(mine);
        const id = pick ?? (mine.find((b) => b.id === wsId) ? wsId : mine[0]?.id);
        setWsId(id);
        setData(id ? await api.members(id) : null);
      } catch (e) {
        fail(e);
      } finally {
        setLoading(false);
      }
    },
    [api, gigsApi, wsId],
  );

  useFocusEffect(useCallback(() => void load(), [load]));

  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
      await load(wsId);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const band = bands.find((b) => b.id === wsId);

  return (
    <ScrollView contentContainerStyle={s.container} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={loading} onRefresh={() => load(wsId)} tintColor={colors.accent} />}>
      {invitations.map((i) => (
        <View key={i.id} style={s.invite} accessibilityRole="alert">
          <Text style={s.inviteTitle}>You have been invited</Text>
          <Text style={s.text}>{invitationText(i)}</Text>
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <Button title="Accept" busy={busy} onPress={() => run(async () => { const r = await api.accept(i.id); setWsId(r.workspaceId); }, `You joined ${i.workspaceName}`)} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title="Decline" secondary onPress={() => run(() => api.decline(i.id))} />
            </View>
          </View>
        </View>
      ))}

      <ErrorText>{error}</ErrorText>
      {notice ? <Text style={s.ok}>{notice}</Text> : null}

      {bands.length === 0 ? (
        <View style={s.card}>
          <Title>Start a band</Title>
          <Muted>Create a band to invite your bandmates and crew. They get the schedule, their own payout and change alerts — never your fees.</Muted>
          <Field label="Band name" value={newBand} onChangeText={setNewBand} maxLength={100} />
          <Button title="Create band" busy={busy} disabled={!newBand.trim()} onPress={() => run(async () => { const r = await api.createBand(newBand.trim()); setNewBand(''); setWsId(r.id); })} />
        </View>
      ) : (
        <>
          {bands.length > 1 ? <Segmented value={wsId ?? ''} onChange={(v) => void load(v)} options={bands.map((b) => ({ value: b.id, label: b.name }))} /> : <Title>{band?.name}</Title>}

          <View style={s.card}>
            <Text style={s.label}>Members</Text>
            {data ? sortMembers(data.members).map((m) => (
              <View key={m.userId} style={s.memberRow}>
                <View style={{ flex: 1 }}>
                  <Text style={s.text}>{memberLine(m)}</Text>
                  <Muted>{ROLE_TEXT[m.role]}{data.canManage && m.defaultFeePaise ? ` · usual fee ₹${(m.defaultFeePaise / 100).toLocaleString('en-IN')}` : ''}</Muted>
                </View>
                {m.isMe ? (
                  <Pressable onPress={() => run(() => api.removeMember(wsId!, m.userId))} accessibilityRole="button"><Text style={s.danger}>Leave</Text></Pressable>
                ) : data.canManage && m.role !== 'ROLE_SOLO' ? (
                  <Pressable onPress={() => run(() => api.removeMember(wsId!, m.userId))} accessibilityRole="button"><Text style={s.danger}>Remove</Text></Pressable>
                ) : null}
              </View>
            )) : <Muted>Loading…</Muted>}
          </View>

          {data?.canManage ? (
            <>
              {data.invites && data.invites.length > 0 ? (
                <View style={s.card}>
                  <Text style={s.label}>Waiting to join</Text>
                  {data.invites.map((i) => {
                    const d = inviteDeliveryText(i.delivery);
                    return (
                      <View key={i.id} style={s.memberRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={s.text}>{maskPhone(i.phone)} · {ROLE_TEXT[i.role]}</Text>
                          <Text style={[s.muted, d.tone === 'ok' ? { color: colors.ok } : d.tone === 'bad' ? { color: colors.danger } : { color: colors.warn }]}>{d.text}</Text>
                        </View>
                        <Pressable onPress={() => run(() => api.revokeInvite(wsId!, i.id))} accessibilityRole="button"><Text style={s.danger}>Withdraw</Text></Pressable>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              <View style={s.card}>
                <Text style={s.label}>Invite someone</Text>
                <Muted>They will get a WhatsApp message (or SMS). They sign in with this number to join.</Muted>
                <Field label="Mobile number" placeholder="98200 12345" value={form.phone} onChangeText={(v) => setForm({ ...form, phone: v })} keyboardType="phone-pad" maxLength={18} error={errors.phone} />
                <Segmented<InviteRole> value={form.role} onChange={(role) => setForm({ ...form, role })} options={[{ value: 'ROLE_CREW', label: 'Crew' }, { value: 'ROLE_ADMIN', label: 'Admin' }, { value: 'ROLE_CA_READONLY', label: 'Accountant' }]} />
                <ErrorText>{errors.role}</ErrorText>
                {form.role !== 'ROLE_CA_READONLY' ? (
                  <>
                    <Field label="Instrument or role (optional)" value={form.instrument} onChangeText={(v) => setForm({ ...form, instrument: v })} maxLength={60} />
                    <Field label="Usual fee in ₹ (optional, only you see this)" value={form.feeRupees} onChangeText={(v) => setForm({ ...form, feeRupees: v })} keyboardType="numbers-and-punctuation" error={errors.fee} />
                  </>
                ) : null}
                <Button
                  title="Send invitation"
                  busy={busy}
                  onPress={() => {
                    const r = buildInvite(form, band?.type ?? 'BAND');
                    if (!r.ok) return setErrors(r.errors);
                    setErrors({});
                    void run(async () => { await api.invite(wsId!, r.payload); setForm(EMPTY); }, 'Invitation on its way');
                  }}
                />
              </View>
            </>
          ) : null}
        </>
      )}
      <Button title="My discography" secondary onPress={() => router.push('/discography')} />
      <Button title="What I am owed" secondary onPress={() => router.push('/my-payouts')} />
      {wsId && data?.canManage ? <Button title="Plan and usage" secondary onPress={() => router.push({ pathname: '/plan', params: { workspaceId: wsId } })} /> : null}
      <Button title="Privacy and my data" secondary onPress={() => router.push('/privacy')} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  container: { padding: space.lg, gap: space.md },
  invite: { backgroundColor: '#1B2A4A', borderColor: colors.accent, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  inviteTitle: { color: colors.accent, fontWeight: '800' },
  text: { color: colors.text, fontSize: 15, fontWeight: '600' },
  muted: { color: colors.textMuted, fontSize: 13 },
  ok: { color: colors.ok, fontSize: 13 },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  label: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  row: { flexDirection: 'row', gap: space.sm },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
  danger: { color: colors.danger, fontWeight: '700', fontSize: 13 },
});
