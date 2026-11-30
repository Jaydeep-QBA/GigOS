import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type InvoiceKind, type InvoicePreview } from '../../src/invoicing/api';
import { buildInvoiceRequest, type InvoiceForm } from '../../src/invoicing/form';
import { previewView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

/** Invoice builder: choose full / advance / balance, see exactly what will be billed, then issue (US-07.05–07.08). */
export default function InvoiceNewScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { gigId, workspaceId } = useLocalSearchParams<{ gigId: string; workspaceId: string }>();
  const [form, setForm] = useState<InvoiceForm>({ kind: 'FULL', advancePercent: '50', creditDays: '' });
  const [preview, setPreview] = useState<InvoicePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ advancePercent?: string; creditDays?: string }>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = buildInvoiceRequest(form, undefined);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors({});
    try {
      setPreview(await invoicing.preview(gigId, r.request));
      setProblem(null);
    } catch (e) {
      setPreview(null);
      setProblem(serverMessage(e, 'Could not prepare the invoice.'));
    }
  }, [invoicing, gigId, form]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  async function attachAuthorization(expenseId: string) {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return setProblem('Allow photo access in Settings to attach the client’s approval.');
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
    if (r.canceled || !r.assets[0]) return;
    try {
      await invoicing.uploadAuthorization(expenseId, r.assets[0].uri);
      await load();
    } catch (e) {
      setProblem(serverMessage(e, 'Could not upload the approval.'));
    }
  }

  async function issue() {
    const r = buildInvoiceRequest(form, undefined);
    if (!r.ok) return setErrors(r.errors);
    setBusy(true);
    try {
      const inv = await invoicing.issue(gigId, r.request);
      router.replace({ pathname: '/invoice', params: { invoiceId: inv.id, workspaceId } });
    } catch (e) {
      setProblem(serverMessage(e, 'The invoice could not be issued.'));
    } finally {
      setBusy(false);
    }
  }

  const v = preview ? previewView(preview) : null;
  const needsClient = problem?.includes('who this gig is billed to');
  const needsProfile = problem?.includes('tax profile');
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>New invoice</Title>
      {preview ? <Muted>{preview.gig.title}</Muted> : null}
      <Segmented<InvoiceKind> value={form.kind} onChange={(kind) => setForm({ ...form, kind })} options={[{ value: 'FULL', label: 'Full' }, { value: 'ADVANCE', label: 'Advance' }, { value: 'BALANCE', label: 'Balance' }]} />
      {form.kind === 'ADVANCE' ? <Field label="Advance % of the fee" keyboardType="decimal-pad" value={form.advancePercent} onChangeText={(x) => setForm({ ...form, advancePercent: x })} error={errors.advancePercent} /> : null}
      <Field label="Agreed credit days (optional, up to 365)" keyboardType="number-pad" placeholder="e.g. 45" value={form.creditDays} onChangeText={(x) => setForm({ ...form, creditDays: x })} error={errors.creditDays} />

      <ErrorText>{problem}</ErrorText>
      {needsClient ? <Button title="Choose the client" onPress={() => router.push({ pathname: '/clients', params: { workspaceId, gigId } })} /> : null}
      {needsProfile ? <Button title="Complete tax profile" onPress={() => router.push({ pathname: '/tax-profile', params: { workspaceId } })} /> : null}

      {v ? (
        <>
          <View style={s.card}>
            <Text style={s.head}>{v.headline}</Text>
            {v.rows.map((r) => (
              <View key={r.label} style={s.row}>
                <Text style={[s.text, r.strong ? s.strong : null]}>{r.label}{r.note ? ` · ${r.note}` : ''}</Text>
                <Text style={[s.text, r.strong ? s.strong : null]}>{r.value}</Text>
              </View>
            ))}
            {v.tdsLine ? <Muted>{v.tdsLine}</Muted> : null}
            <Muted>{v.dueLine}</Muted>
            <Muted>{v.payLine}</Muted>
          </View>
          {v.warnings.map((w) => <Text key={w} style={s.warn}>{w}</Text>)}
          {v.expenseNotes.map((n) => (
            <View key={n.id} style={s.card}>
              <Text style={s.warn}>{n.text}</Text>
              {n.needsAuthorization ? <Button title="Attach the client’s written approval" secondary onPress={() => attachAuthorization(n.id)} /> : null}
            </View>
          ))}
          {preview && preview.unbilledNotIncluded > 0 ? <Muted>{preview.unbilledNotIncluded} approved expense(s) are not on this invoice.</Muted> : null}
          <Muted>Once issued, an invoice cannot be edited. Mistakes are fixed with a credit note.</Muted>
          <Button title={`Issue invoice · ${preview ? previewView(preview).rows.at(-1)?.value : ''}`} onPress={issue} busy={busy} />
        </>
      ) : null}
      <Button title="Cancel" onPress={() => router.back()} secondary />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  head: { color: colors.text, fontWeight: '800', fontSize: 15 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  text: { color: colors.text, fontSize: 14, flexShrink: 1 },
  strong: { fontWeight: '800', fontSize: 16 },
  warn: { color: colors.warn, fontSize: 13 },
});
