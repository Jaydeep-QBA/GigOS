import { todayIST } from '@stageledger/domain';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type Cashflow, type ClientSpeed, type Snapshot } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { cashflowRows, loadLine, snapshotTiles, speedLines, troughLines, yieldLines } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** Home snapshot, cash flow, payment speed and the Tally export for the workspace you manage (US-11.01, 11.03, 11.04, 11.06). */
export default function InsightsScreen() {
  const { invoicing, gigs } = useAuth();
  const router = useRouter();
  const [ws, setWs] = useState<{ id: string; name: string }[]>([]);
  const [cur, setCur] = useState<string | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [flow, setFlow] = useState<Cashflow | null>(null);
  const [speed, setSpeed] = useState<ClientSpeed | null>(null);
  const [load, setLoad] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchAll = useCallback(async (id: string) => {
    setError(null);
    try {
      const s = await invoicing.snapshot(id);
      setSnap(s);
      if (s.money) {
        const [f, c] = await Promise.all([invoicing.cashflow(id), invoicing.clientSpeed(id)]);
        setFlow(f);
        setSpeed(c);
      } else {
        setFlow(null);
        setSpeed(null);
      }
      const today = todayIST();
      const spans = await invoicing.scheduleLoad(today, new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10));
      setLoad(loadLine(spans[0] ?? null));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the overview.'));
    }
  }, [invoicing]);

  useFocusEffect(
    useCallback(() => {
      gigs.workspaces().then((list) => {
        const w = list.map((x) => ({ id: x.id, name: x.name }));
        setWs(w);
        const id = cur ?? w[0]?.id ?? null;
        setCur(id);
        if (id) void fetchAll(id);
      }).catch((e) => setError(serverMessage(e, 'Could not load your workspaces.')));
    }, [gigs, fetchAll, cur]),
  );

  async function exportTally() {
    if (!cur) return;
    setBusy(true);
    setError(null);
    try {
      const t = todayIST();
      const fyStart = `${Number(t.slice(5, 7)) >= 4 ? t.slice(0, 4) : String(Number(t.slice(0, 4)) - 1)}-04-01`;
      const f = await invoicing.tallyXml(cur, fyStart, t);
      if (!(await shareBytes(f.name, f.bytes, 'application/xml'))) setError('Sharing is not available on this device.');
    } catch (e) {
      setError(serverMessage(e, 'Could not make the Tally file.'));
    } finally {
      setBusy(false);
    }
  }

  const tiles = snap ? snapshotTiles(snap) : [];
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>At a glance</Title>
      <ErrorText>{error}</ErrorText>
      {ws.length > 1 ? (
        <View style={s.row}>
          {ws.map((w) => (
            <Text key={w.id} onPress={() => { setCur(w.id); void fetchAll(w.id); }} style={{ color: cur === w.id ? colors.accent : colors.textMuted, fontWeight: '700' }}>{w.name}</Text>
          ))}
        </View>
      ) : null}
      {load ? <Text style={{ color: colors.warn }}>{load}</Text> : null}
      {snap && !snap.money ? <Muted>Money figures are for the people who manage this workspace.</Muted> : null}
      {tiles.map((t) => (
        <View key={t.key} style={s.card}>
          <Muted>{t.title}</Muted>
          <Text style={[s.big, { color: t.tone === 'ok' ? colors.ok : t.tone === 'warn' ? colors.warn : colors.text }]}>{t.big}</Text>
          {t.lines.map((l) => <Muted key={l}>{l}</Muted>)}
          {t.key === 'overdue' && snap?.overdue?.items.length ? <Button title="See the invoices" secondary onPress={() => router.push({ pathname: '/invoices', params: { workspaceId: cur } })} /> : null}
        </View>
      ))}

      {flow ? (
        <>
          <Text style={s.head}>Cash flow</Text>
          {cashflowRows(flow).map((r) => (
            <View key={r.days} style={s.card}>
              <Text style={s.sub}>Next and last {r.days} days</Text>
              {r.lines.map((l) => <Muted key={l}>{l}</Muted>)}
            </View>
          ))}
          {troughLines(flow).length ? (
            <View style={s.card}>
              <Text style={s.sub}>Thin weeks coming</Text>
              {troughLines(flow).map((l) => <Text key={l} style={{ color: colors.warn }}>{l}</Text>)}
            </View>
          ) : null}
          {yieldLines(flow).length ? (
            <View style={s.card}>
              <Text style={s.sub}>What each kind of gig really earns</Text>
              {yieldLines(flow).map((l) => <Muted key={l}>{l}</Muted>)}
            </View>
          ) : null}
        </>
      ) : null}

      {speed && speedLines(speed).length ? (
        <View style={s.card}>
          <Text style={s.sub}>How fast clients pay</Text>
          {speedLines(speed).map((l) => <Muted key={l}>{l}</Muted>)}
        </View>
      ) : null}

      {snap?.money ? <Button title="Export this year to Tally" secondary busy={busy} onPress={exportTally} /> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', gap: space.md, flexWrap: 'wrap' },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.xs },
  big: { fontSize: 28, fontWeight: '800' },
  head: { color: colors.text, fontSize: 18, fontWeight: '800', marginTop: space.md },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
});
