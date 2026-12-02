import * as DocumentPicker from 'expo-document-picker';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type TdsImportResult, type TdsLedger } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { importView, mailtoLink, tdsLedgerView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** TDS by year, quarter and deductor, with the Form 26AS / AIS check (US-08.03, US-08.04). Online only. */
export default function TdsScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [ledger, setLedger] = useState<TdsLedger | null>(null);
  const [result, setResult] = useState<TdsImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setLedger(await invoicing.tdsLedger(workspaceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the TDS ledger.'));
    }
  }, [invoicing, workspaceId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  async function pick() {
    setError(null);
    const r = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
    if (r.canceled || !r.assets[0]) return;
    setBusy(true);
    try {
      setResult(await invoicing.importTds(workspaceId, r.assets[0].uri));
      await load();
    } catch (e) {
      setError(serverMessage(e, 'Could not read that file.'));
    } finally {
      setBusy(false);
    }
  }

  async function exportCsv() {
    setBusy(true);
    setError(null);
    try {
      const f = await invoicing.tdsCsv(workspaceId);
      if (!(await shareBytes(f.name, f.bytes, 'text/csv'))) setError('Sharing is not available on this device.');
    } catch (e) {
      setError(serverMessage(e, 'Could not export the ledger.'));
    } finally {
      setBusy(false);
    }
  }

  const tone = (t: string) => (t === 'ok' ? colors.ok : t === 'danger' ? colors.danger : t === 'warn' ? colors.warn : colors.textMuted);
  const v = ledger ? tdsLedgerView(ledger) : null;
  const iv = result ? importView(result) : null;
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }}>
      <Title>TDS & Form 26AS</Title>
      <Muted>Check what clients deducted against your Form 26AS or AIS. Download the file from the Income Tax portal or TRACES and pick it here. We read it once and never ask for your portal login.</Muted>
      <ErrorText>{error}</ErrorText>
      <Button title="Check against 26AS / AIS file" onPress={pick} busy={busy} />
      <Muted>Accepted: AIS JSON or CSV, Form 26AS text file, Excel.</Muted>

      {iv ? (
        <View style={[s.card, { borderColor: iv.tone === 'ok' ? colors.ok : colors.warn }]}>
          <Text style={s.head}>Result</Text>
          <Text style={s.text}>{iv.headline}</Text>
          {iv.skipped ? <Muted>{iv.skipped}</Muted> : null}
          {iv.buckets.map((b) => (
            <View key={b.key} style={{ gap: space.sm }}>
              <Text style={[s.text, s.strong]}>{b.title} ({b.items.length})</Text>
              <Muted>{b.help}</Muted>
              {b.items.map((i) => (
                <View key={i.id} style={s.item}>
                  <Text style={s.text}>{i.text}</Text>
                  {i.note ? <Muted>{i.note}</Muted> : null}
                  {i.draft ? <Button title="Review email to the client" secondary onPress={() => void Linking.openURL(mailtoLink(i.draft!)).catch(() => setError('No mail app is set up on this phone.'))} /> : null}
                </View>
              ))}
            </View>
          ))}
          {iv.unclaimed.length ? (
            <View style={{ gap: space.xs }}>
              <Text style={[s.text, s.strong]}>In 26AS but not in your invoices</Text>
              {iv.unclaimed.map((u) => <Muted key={u}>{u}</Muted>)}
            </View>
          ) : null}
        </View>
      ) : null}

      <Text style={s.head}>TDS ledger</Text>
      {v ? <Text style={s.text}>{v.summary}</Text> : null}
      {v?.lastImport ? <Muted>{v.lastImport}</Muted> : null}
      {v?.empty ? <Muted>No TDS yet. It appears here when you issue an invoice to a client with a TAN.</Muted> : null}
      {v?.years.map((y) => (
        <View key={y.fy} style={{ gap: space.sm }}>
          <Text style={[s.text, s.strong]}>{y.title}</Text>
          {y.quarters.map((q) => (
            <View key={q.title} style={s.card}>
              <Text style={s.head}>{q.title}</Text>
              {q.deductors.map((d) => (
                <View key={d.title} style={{ gap: space.xs }}>
                  <Text style={[s.text, s.strong]}>{d.title}</Text>
                  {d.lines.map((l) => (
                    <View key={l.id} style={{ gap: 2 }}>
                      <View style={s.row}>
                        <Text style={s.text} onPress={() => router.push({ pathname: '/invoice', params: { invoiceId: l.invoiceId, workspaceId } })}>{l.label}</Text>
                        <Text style={{ color: tone(l.tone), fontSize: 13, fontWeight: '700' }}>{l.status}</Text>
                      </View>
                      <Muted>{l.amounts}</Muted>
                      {l.note ? <Muted>{l.note}</Muted> : null}
                    </View>
                  ))}
                </View>
              ))}
            </View>
          ))}
        </View>
      ))}
      <Button title="Export ledger as CSV (for your CA)" secondary onPress={exportCsv} busy={busy} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  item: { gap: space.xs, paddingVertical: space.xs },
  head: { color: colors.textMuted, fontSize: 12, fontWeight: '800', textTransform: 'uppercase' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  text: { color: colors.text, fontSize: 14 },
  strong: { fontWeight: '800' },
});
