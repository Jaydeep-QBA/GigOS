import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { todayIST } from '@stageledger/domain';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type Gstr1Summary } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { defaultGstr1Range, gstr1RangeLabel, gstr1View, shiftGstr1Range, toggleGstr1Kind, type Gstr1Range } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** GSTR-1 papers for the CA: a month or quarter at a time, as a ZIP of CSVs plus the file the GST portal accepts. We do not file. */
export default function Gstr1Screen() {
  const { invoicing } = useAuth();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [range, setRange] = useState<Gstr1Range>(() => defaultGstr1Range(todayIST()));
  const [summary, setSummary] = useState<Gstr1Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setSummary(null);
    setError(null);
    try {
      setSummary(await invoicing.gstr1Summary(workspaceId, range.from, range.to));
    } catch (e) {
      setError(serverMessage(e, 'Could not load this period.'));
    }
  }, [invoicing, workspaceId, range]);
  useEffect(() => { void load(); }, [load]);

  async function share(format: 'zip' | 'json') {
    setBusy(true);
    setError(null);
    try {
      const f = await invoicing.gstr1File(workspaceId, range.from, range.to, format);
      if (!(await shareBytes(f.name, f.bytes, format === 'zip' ? 'application/zip' : 'application/json'))) setError('Sharing is not available on this device.');
    } catch (e) {
      setError(serverMessage(e, 'Could not prepare the file.'));
    } finally {
      setBusy(false);
    }
  }

  const v = summary ? gstr1View(summary) : null;
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>GSTR-1 for my CA</Title>
      <View style={s.pick}>
        <Button title="‹" secondary onPress={() => setRange(shiftGstr1Range(range, -1))} />
        <Text style={s.label}>{gstr1RangeLabel(range)}</Text>
        <Button title="›" secondary onPress={() => setRange(shiftGstr1Range(range, 1))} />
      </View>
      <Button title={range.kind === 'MONTH' ? 'Show the whole quarter instead' : 'Show one month instead'} secondary onPress={() => setRange(toggleGstr1Kind(range))} />
      <ErrorText>{error}</ErrorText>
      {v ? (
        <View style={s.card}>
          <Text style={s.head}>{v.headline}</Text>
          {v.reason ? <Text style={{ color: colors.warn }}>{v.reason}</Text> : null}
          {v.rows.map((r) => (
            <View key={r.label} style={s.row}>
              <Text style={s.text}>{r.label}</Text>
              <Text style={s.text}>{r.value}</Text>
            </View>
          ))}
        </View>
      ) : error ? null : <Muted>Loading…</Muted>}
      {v?.canExport ? (
        <>
          <Button title="Share papers for my CA (ZIP)" onPress={() => share('zip')} busy={busy} />
          <Button title="Share GST portal file (JSON)" secondary onPress={() => share('json')} busy={busy} />
        </>
      ) : null}
      {v ? <Muted>{v.note}</Muted> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  pick: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  label: { color: colors.text, fontSize: 18, fontWeight: '800' },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  head: { color: colors.text, fontSize: 16, fontWeight: '800' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  text: { color: colors.text, fontSize: 14 },
});
