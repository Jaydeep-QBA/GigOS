import * as DocumentPicker from 'expo-document-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type OdrPreview } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { odrView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

/** MSME recovery: see what you can claim, read and edit the notice, then export the ODR filing pack (US-08.08). */
export default function OdrScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { invoiceId, workspaceId } = useLocalSearchParams<{ invoiceId: string; workspaceId: string }>();
  const [preview, setPreview] = useState<OdrPreview | null>(null);
  const [cover, setCover] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const p = await invoicing.odr(invoiceId);
      setPreview(p);
      setCover(p.notice?.cover ?? '');
    } catch (e) {
      setError(serverMessage(e, 'Could not load the recovery pack.'));
    }
  }, [invoicing, invoiceId]);
  useEffect(() => { void load(); }, [load]);

  async function pickCertificate() {
    setError(null);
    const r = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
    if (r.canceled || !r.assets[0]) return;
    setBusy(true);
    try {
      await invoicing.uploadUdyam(workspaceId, r.assets[0].uri);
      await load();
    } catch (e) {
      setError(serverMessage(e, 'Could not upload the certificate. Make sure it is a PDF and your Udyam number is saved in the tax profile.'));
    } finally {
      setBusy(false);
    }
  }

  async function refreshNotice() {
    try {
      const p = await invoicing.odrPreview(invoiceId, cover);
      setPreview(p);
      setError(null);
    } catch (e) {
      setError(serverMessage(e, 'Could not update the notice.'));
    }
  }

  async function exportPack() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const pack = await invoicing.exportOdr(invoiceId, cover.trim() && cover !== preview?.notice?.cover ? cover : undefined);
      const shared = await shareBytes(pack.name, pack.bytes, 'application/zip');
      setDone(`Pack ready (fingerprint ${pack.sha256.slice(0, 12)}…). ${shared ? 'Save or send it, then upload the files on the ODR portal.' : 'Sharing is not available on this device.'}`);
      await load();
    } catch (e) {
      setError(serverMessage(e, 'The pack could not be built.'));
    } finally {
      setBusy(false);
    }
  }

  if (!preview) return <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl }}><ErrorText>{error}</ErrorText><Muted>Loading…</Muted></ScrollView>;
  const v = odrView(preview);
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>Recover a late payment</Title>
      <Muted>{v.disclaimer}</Muted>
      {v.figures.length ? (
        <View style={s.card}>
          {v.figures.map((r) => (
            <View key={r.label} style={s.row}>
              <Text style={[s.text, r.strong ? s.strong : null]}>{r.label}</Text>
              <Text style={[s.text, r.strong ? s.strong : null]}>{r.value}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {v.blocked ? (
        <View style={[s.card, { borderColor: colors.warn }]}>
          <Text style={{ color: colors.warn, fontWeight: '700' }}>{v.blocked.reason}</Text>
          {v.blocked.needsCertificate ? <Button title="Upload Udyam certificate (PDF)" onPress={pickCertificate} busy={busy} /> : null}
        </View>
      ) : null}
      {v.noticeTitle ? (
        <View style={s.card}>
          <Text style={s.label}>Payment notice to the buyer</Text>
          <Text style={s.text}>{v.noticeTitle}</Text>
          <Field label="Opening paragraph (you can edit this)" multiline value={cover} onChangeText={setCover} />
          <Button title="Update preview" secondary onPress={refreshNotice} />
          {v.noticeDetails.map((d) => <Muted key={d}>{d}</Muted>)}
        </View>
      ) : null}
      <View style={s.card}>
        <Text style={s.label}>What is in the pack</Text>
        {v.files.map((f) => <Muted key={f}>{f}</Muted>)}
      </View>
      {v.lastExport ? <Muted>{v.lastExport}</Muted> : null}
      <ErrorText>{error}</ErrorText>
      {done ? <Text style={{ color: colors.ok }}>{done}</Text> : null}
      {!v.blocked ? <Button title="Export ODR pack (ZIP)" onPress={exportPack} busy={busy} /> : null}
      <Button title="Back to invoice" secondary onPress={() => router.back()} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  label: { color: colors.textMuted, fontSize: 12, fontWeight: '800', textTransform: 'uppercase' },
  text: { color: colors.text, fontSize: 14, flexShrink: 1 },
  strong: { fontWeight: '800', fontSize: 16 },
});
