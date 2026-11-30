import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import type { LineupEntry, Member } from '../../src/band/api';
import { buildLineupEntry, type LineupErrors } from '../../src/band/form';
import { addableMembers, lineupLine } from '../../src/band/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

export default function LineupScreen() {
  const { gigs: gigsApi, band: api } = useAuth();
  const { gigId, workspaceId } = useLocalSearchParams<{ gigId: string; workspaceId: string }>();
  const [members, setMembers] = useState<Member[]>([]);
  const [lineup, setLineup] = useState<LineupEntry[]>([]);
  const [memberId, setMemberId] = useState('');
  const [roleLabel, setRoleLabel] = useState('');
  const [payout, setPayout] = useState('');
  const [errors, setErrors] = useState<LineupErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [m, l] = await Promise.all([api.members(workspaceId), api.lineup(gigId)]);
      setMembers(m.members);
      setLineup(l);
    } catch {
      setError('Could not load the lineup. Check your connection.');
    }
  }, [api, gigId, workspaceId]);
  useEffect(() => void load(), [load]);
  void gigsApi;

  const options = addableMembers(members, lineup);

  async function add() {
    const r = buildLineupEntry({ memberId, roleLabel, payoutRupees: payout });
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    setBusy(true);
    setError(null);
    try {
      await api.addToLineup(gigId, r.payload);
      setMemberId('');
      setRoleLabel('');
      setPayout('');
      await load();
    } catch (e) {
      setError(e instanceof ApiError && e.code === ('DUPLICATE' as never) ? 'They are already on this gig in that role.' : 'Could not add them. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.lg, gap: space.md }} keyboardShouldPersistTaps="handled">
      <Title>Who is playing</Title>
      <Muted>Everyone you add gets the Day Sheet, change alerts, and an offer to accept or decline. They see only their own payout.</Muted>
      <View style={s.card}>
        {lineup.length === 0 ? <Muted>Nobody added yet.</Muted> : null}
        {lineup.map((e) => (
          <View key={e.id} style={s.row}>
            <Text style={[s.text, { flex: 1 }]}>{lineupLine(e)}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={async () => {
                await api.removeFromLineup(gigId, e.id).catch(() => setError('Could not remove them.'));
                await load();
              }}
            >
              <Text style={s.danger}>Remove</Text>
            </Pressable>
          </View>
        ))}
      </View>

      <View style={s.card}>
        <Text style={s.label}>Add to this gig</Text>
        {options.length === 0 ? (
          <Muted>Everyone in the band is already on this gig. Invite more people from the Band tab.</Muted>
        ) : (
          <>
            <Segmented value={memberId} onChange={setMemberId} options={options.map((m) => ({ value: m.userId, label: m.name ?? 'Unknown' }))} />
            <ErrorText>{errors.member}</ErrorText>
            <Field label="Role on this gig" placeholder="Drums, FOH, Lead guitar…" value={roleLabel} onChangeText={(v) => setRoleLabel(v)} maxLength={60} error={errors.role} />
            <Field label="Payout in ₹ (optional)" value={payout} onChangeText={setPayout} keyboardType="numbers-and-punctuation" error={errors.payout} />
            <ErrorText>{error}</ErrorText>
            <Button title="Add" onPress={add} busy={busy} />
          </>
        )}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  text: { color: colors.text, fontSize: 14, fontWeight: '600' },
  label: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  danger: { color: colors.danger, fontWeight: '700', fontSize: 13 },
});
