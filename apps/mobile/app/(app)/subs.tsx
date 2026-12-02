import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import type { Sub, SubSlot } from '../../src/subs/types';
import { eventLine, offerWord, slotHeadline, TIMER_CHOICES } from '../../src/subs/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

/** Find a sub for a gig: one by one (Auto-Book) or everyone at once (Shotgun), and watch it live (US-03.13, 03.14, 03.15). */
export default function SubsScreen() {
  const { invoicing } = useAuth();
  const { gigId, workspaceId, roleLabel: roleParam, splitId } = useLocalSearchParams<{ gigId?: string; workspaceId: string; roleLabel?: string; splitId?: string }>();
  const [subs, setSubs] = useState<Sub[]>([]);
  const [slots, setSlots] = useState<SubSlot[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState(roleParam ?? '');
  const [city, setCity] = useState('');
  const [rank, setRank] = useState('');
  const [timer, setTimer] = useState('120');
  const [pay, setPay] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([invoicing.subs(workspaceId), gigId ? invoicing.subSlots(gigId) : Promise.resolve([] as SubSlot[])]);
      setSubs(a);
      setSlots(b);
    } catch (e) {
      setError(serverMessage(e, 'Could not load subs. Check your connection.'));
    }
  }, [invoicing, workspaceId, gigId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // While a call is open the feed refreshes by itself.
  useEffect(() => {
    if (!slots.some((s) => s.status === 'OPEN')) return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [slots, load]);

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

  const rupees = pay.trim() ? Math.round(Number(pay) * 100) : undefined;
  const start = (mode: 'AUTO' | 'SHOTGUN') => act(() => invoicing.startSubCall(gigId!, { mode, ...(role.trim() ? { roleLabel: role.trim() } : {}), timerMinutes: Number(timer), ...(rupees !== undefined && Number.isFinite(rupees) ? { payoutPaise: rupees } : {}), ...(splitId ? { replacesSplitId: splitId } : {}) }), 'Could not start the call.');

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Subs</Title>
      <ErrorText>{error}</ErrorText>

      {gigId ? (
        <View style={s.card}>
          <Text style={s.sub}>Find a sub for this gig</Text>
          <Muted>Auto-Book asks your first-call sub, then the next if they say no or do not answer in time. Shotgun asks everyone free that day at once; the first yes wins.</Muted>
          <Field label="Role" value={role} onChangeText={setRole} />
          <Field label="Pay (rupees)" value={pay} onChangeText={setPay} keyboardType="decimal-pad" />
          <Muted>How long each sub has to answer</Muted>
          <Segmented options={[...TIMER_CHOICES]} value={timer} onChange={setTimer} />
          <Button title="Auto-Book, one by one" busy={busy} onPress={() => start('AUTO')} />
          <Button title="Shotgun, ask everyone now" secondary busy={busy} onPress={() => start('SHOTGUN')} />
        </View>
      ) : null}

      {slots.map((sl) => {
        const h = slotHeadline(sl);
        return (
          <View key={sl.slotId} style={s.card}>
            <Text style={[s.big, { color: h.tone === 'ok' ? colors.text : h.tone === 'bad' ? colors.danger : h.tone === 'warn' ? colors.warn : colors.text }]}>{h.title}</Text>
            {h.detail.map((d) => <Muted key={d}>{d}</Muted>)}
            {sl.offers.map((o) => (
              <View key={o.offerId} style={s.row}>
                <Text style={s.name}>{o.step}. {o.subName}</Text>
                <Muted>{offerWord(o.status)}</Muted>
                {o.status === 'PENDING' && sl.status === 'OPEN' ? (
                  <Button title="Get link to send myself" secondary busy={busy} onPress={() => act(async () => { const link = await invoicing.subLink(sl.slotId, o.offerId); await Share.share({ message: `${sl.roleLabel} needed. Please answer here: ${link}` }); }, 'Could not make a link.')} />
                ) : null}
              </View>
            ))}
            {sl.events.length ? <Muted>{sl.events.map(eventLine).join('\n')}</Muted> : null}
            {sl.status === 'OPEN' ? <Button title="Cancel this call" secondary busy={busy} onPress={() => act(() => invoicing.cancelSubCall(sl.slotId), 'Could not cancel.')} /> : null}
            {sl.suggestShotgun ? <Button title="Try Shotgun instead" busy={busy} onPress={() => start('SHOTGUN')} /> : null}
          </View>
        );
      })}

      <View style={s.card}>
        <Text style={s.sub}>Your subs</Text>
        {subs.length === 0 ? <Muted>No subs yet. Add the people you would call, in the order you would call them.</Muted> : null}
        {subs.map((x) => (
          <View key={x.subId} style={s.row}>
            <Text style={s.name}>{x.roleLabel}: {x.name}</Text>
            <Muted>{x.phone}{x.cityIata ? `, ${x.cityIata}` : ''}, call {x.callRank}</Muted>
            <Button title="Remove" secondary busy={busy} onPress={() => act(() => invoicing.removeSub(workspaceId, x.subId), 'Could not remove.')} />
          </View>
        ))}
        <Field label="Name" value={name} onChangeText={setName} />
        <Field label="Mobile (WhatsApp) number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
        <Field label="Role, for example Guitar" value={role} onChangeText={setRole} />
        <Field label="City code, for example PNQ (optional)" value={city} onChangeText={setCity} autoCapitalize="characters" />
        <Field label="Call order, 1 is first (optional)" value={rank} onChangeText={setRank} keyboardType="number-pad" />
        <Button title="Add sub" secondary busy={busy} disabled={!name.trim() || !phone.trim() || !role.trim()}
          onPress={() => act(async () => { await invoicing.addSub(workspaceId, { name, phone, roleLabel: role, ...(city.trim().length === 3 ? { cityIata: city.trim() } : {}), ...(rank.trim() ? { callRank: Number(rank) } : {}) }); setName(''); setPhone(''); setCity(''); setRank(''); }, 'Could not add the sub.')} />
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
  big: { fontSize: 20, fontWeight: '800' },
  name: { color: colors.text, fontSize: 15, fontWeight: '700' },
  row: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.sm, gap: 4 },
});
