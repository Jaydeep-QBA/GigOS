import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { advanceLines, riderSummary } from '../../src/advance/viewmodel';
import type { Advance, GigRider, Rider } from '../../src/advance/types';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

/** The promoter's show advance: choose the rider, send the link, and see what they have answered (US-04.07, 04.08). */
export default function AdvanceScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { gigId, workspaceId } = useLocalSearchParams<{ gigId: string; workspaceId: string }>();
  const [advances, setAdvances] = useState<Advance[]>([]);
  const [rider, setRider] = useState<GigRider | null>(null);
  const [riders, setRiders] = useState<Rider[]>([]);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, r, all] = await Promise.all([invoicing.advances(gigId), invoicing.gigRider(gigId), invoicing.riders(workspaceId)]);
      setAdvances(a);
      setRider(r);
      setRiders(all);
    } catch (e) {
      setError(serverMessage(e, 'Could not load the advance.'));
    }
  }, [invoicing, gigId, workspaceId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  async function act(fn: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(serverMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const send = () => act(async () => {
    const r = await invoicing.createAdvance(gigId, phone.trim() || undefined);
    await Share.share({ message: `Please complete the show advance here (no sign-up needed): ${r.link}` });
  }, 'Could not make the link.');

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Show advance</Title>
      <Muted>The promoter opens a link on their phone: they answer the rider, confirm the times, send tickets and lock it with a code. They never see your fees or splits.</Muted>
      <ErrorText>{error}</ErrorText>

      <View style={s.card}>
        <Text style={s.sub}>Rider for this gig</Text>
        {rider ? riderSummary(rider).map((l) => <Muted key={l}>{l}</Muted>) : <Muted>No rider yet. Add one under Riders.</Muted>}
        {riders.flatMap((r) => r.versions.map((v) => ({ r, v }))).slice(0, 8).map(({ r, v }) => (
          <Button key={v.versionId} title={`Use ${r.name} v${v.version}`} secondary busy={busy} disabled={rider?.versionId === v.versionId && rider.source === 'GIG'} onPress={() => act(() => invoicing.setGigRider(gigId, v.versionId), 'Could not change the rider.')} />
        ))}
        {rider?.source === 'GIG' ? <Button title="Go back to the default" secondary busy={busy} onPress={() => act(() => invoicing.setGigRider(gigId, null), 'Could not change the rider.')} /> : null}
        <Button title="Manage riders" secondary onPress={() => router.push({ pathname: '/riders', params: { workspaceId } })} />
      </View>

      <View style={s.card}>
        <Text style={s.sub}>Send the promoter a link</Text>
        <Field label="Promoter's mobile (leave blank to use the client's)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
        <Button title="Make the link and share it" busy={busy} onPress={send} />
        <Button title="Review inbox" secondary onPress={() => router.push({ pathname: '/inbox', params: { workspaceId } })} />
      </View>

      {advances.map((a) => {
        const v = advanceLines(a, rider?.requirements.length ?? a.marks.length);
        return (
          <View key={a.advanceId} style={s.card}>
            <Text style={s.sub}>{v.status}</Text>
            <Muted>Code goes to {a.contactPhoneHint}</Muted>
            {v.lines.map((l) => <Muted key={l}>{l}</Muted>)}
            {v.warn.map((l) => <Text key={l} style={s.warn}>{l}</Text>)}
            {a.status === 'OPEN' && !a.expired ? <Button title="Cancel the link" secondary busy={busy} onPress={() => act(() => invoicing.revokeAdvance(a.advanceId), 'Could not cancel the link.')} /> : null}
            {a.status === 'CONFIRMED' ? (
              <Button title="Share the signed addendum (PDF)" secondary busy={busy}
                onPress={() => act(async () => { const f = await invoicing.advanceAddendum(a.advanceId); if (!(await shareBytes(f.name, f.bytes, 'application/pdf'))) setError('Sharing is not available on this device.'); }, 'Could not get the addendum.')} />
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
  warn: { color: colors.warn, fontSize: 13 },
});
