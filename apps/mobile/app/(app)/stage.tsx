import * as Notifications from 'expo-notifications';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import type { DriftState } from '../../src/showday/types';
import { cueNotifications, countdownText, DELAY_STEPS, delayLine, stageHeadline } from '../../src/showday/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** Show-day view for the stage manager: how late we are, what still fits before the curfew, and the wrap-up countdown (US-04.09). */
export default function StageScreen() {
  const { invoicing } = useAuth();
  const { gigId } = useLocalSearchParams<{ gigId: string }>();
  const [st, setSt] = useState<DriftState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      setSt(await invoicing.drift(gigId));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the stage view. Check your connection.'));
    }
  }, [invoicing, gigId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => { const t = setInterval(() => setTick(Date.now()), 15_000); return () => clearInterval(t); }, []);

  // The 10, 5 and 2 minute cues are local alerts, so they still fire if the signal drops in a venue.
  useEffect(() => {
    if (!st) return;
    void (async () => {
      try {
        const perm = await Notifications.getPermissionsAsync();
        if (perm.status !== 'granted') return;
        for (const m of [10, 5, 2]) await Notifications.cancelScheduledNotificationAsync(`stage-${gigId}-${m}`).catch(() => {});
        for (const c of cueNotifications(st.title, st.cues, new Date())) {
          const minutes = Number(/^(\d+)/.exec(c.title)?.[1]);
          await Notifications.scheduleNotificationAsync({ identifier: `stage-${gigId}-${minutes}`, content: { title: c.title, body: c.body, sound: true }, trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: c.at } });
        }
      } catch {
        // Alerts are a convenience; the countdown on screen still works.
      }
    })();
  }, [st, gigId]);

  async function act(fn: () => Promise<DriftState | void>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r) setSt(r);
    } catch (e) {
      setError(serverMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (!st) return <ScrollView contentContainerStyle={s.page}><Title>Stage view</Title><ErrorText>{error}</ErrorText><Muted>Loading…</Muted></ScrollView>;
  const h = stageHeadline(st);
  const minutesLeft = st.plan.wrapUpAt ? Math.round((Date.parse(st.plan.wrapUpAt) - tick) / 60_000) : null;
  const color = h.tone === 'ok' ? colors.text : h.tone === 'warn' ? colors.warn : colors.danger;
  const apply = st.plan.recommended === 'SHORTEN' ? 'SHORTEN' : st.plan.recommended === 'KEEP_LENGTH' ? 'KEEP_LENGTH' : null;

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>{st.title}</Title>
      <ErrorText>{error}</ErrorText>
      <View style={s.card}>
        <Text style={[s.big, { color }]}>{h.title}</Text>
        {h.detail.map((l) => <Text key={l} style={s.line}>{l}</Text>)}
        {minutesLeft !== null ? <Text style={s.clock}>{countdownText(minutesLeft)}</Text> : null}
      </View>

      <View style={s.card}>
        <Text style={s.sub}>We are running late by</Text>
        <View style={s.row}>
          {DELAY_STEPS.map((m) => (
            <View key={m} style={s.cell}><Button title={`+${m}`} secondary busy={busy} onPress={() => act(() => invoicing.recordDelay(gigId, { kind: 'EARLIER_ACT_LATE', minutes: (st.plan.delayMinutes || 0) + m }), 'Could not record the delay.')} /></View>
          ))}
        </View>
        <Muted>Each tap adds to the delay on record. Use "On time" if it has been caught up.</Muted>
        <Button title="On time again" secondary busy={busy} onPress={() => act(() => invoicing.recordDelay(gigId, { kind: 'OTHER', minutes: 0 }), 'Could not record that.')} />
        <Button title="Soundcheck started late: use the real start time" secondary busy={busy} onPress={() => act(() => invoicing.recordDelay(gigId, { kind: 'SOUNDCHECK_LATE', actualAt: new Date().toISOString() }), 'The gig needs a soundcheck time for this.')} />
      </View>

      {st.canManage && apply ? (
        <View style={s.card}>
          <Text style={s.sub}>Change the set time</Text>
          <Muted>This updates the Day Sheet and tells the crew what changed.</Muted>
          <Button title={apply === 'SHORTEN' ? 'Shorten the set and tell the crew' : 'Move the set and tell the crew'} busy={busy} onPress={() => act(() => invoicing.applyDrift(gigId, apply), 'Could not change the set time.')} />
        </View>
      ) : null}

      <Button title="Share the schedule update" secondary onPress={() => void Share.share({ message: st.update })} />

      {st.delays.length ? (
        <View style={s.card}>
          <Text style={s.sub}>Log</Text>
          {[...st.delays].reverse().map((d) => <Muted key={d.seq}>{delayLine(d)}</Muted>)}
        </View>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  big: { fontSize: 30, fontWeight: '800' },
  line: { color: colors.text, fontSize: 17 },
  clock: { color: colors.text, fontSize: 22, fontWeight: '700', marginTop: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  cell: { minWidth: 72 },
});
