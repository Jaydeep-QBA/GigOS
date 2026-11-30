import { todayIST } from '@stageledger/domain';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import type { Category, Classification } from '../../src/finance/api';
import { buildExpense, newOpId, type ExpenseErrors, type ExpenseForm } from '../../src/finance/form';
import { CATEGORY_TEXT, CLASSIFICATION_TEXT } from '../../src/finance/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, Chips, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

const dmy = (iso: string) => `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export default function AddExpenseScreen() {
  const { finance } = useAuth();
  const router = useRouter();
  const p = useLocalSearchParams<{ gigId: string; category?: string; amount?: string }>();
  const opId = useRef(newOpId()).current; // one key per form: tapping Save twice, or retrying after a drop, never duplicates
  const [form, setForm] = useState<ExpenseForm>({
    category: (p.category as Category) ?? 'CAB_TOLL',
    merchant: '',
    dateInput: dmy(todayIST()),
    amount: p.amount ?? '',
    gst: '',
    classification: 'LANDED_COST',
    clientGstin: '',
  });
  const [errors, setErrors] = useState<ExpenseErrors>({});
  const [photo, setPhoto] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof ExpenseForm>(k: K, v: ExpenseForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function pick(camera: boolean) {
    setError(null);
    const perm = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return setError(camera ? 'Allow camera access in Settings to photograph a receipt.' : 'Allow photo access in Settings to attach a receipt.');
    // quality 0.6 keeps a receipt photo small enough for a weak connection backstage
    const r = camera ? await ImagePicker.launchCameraAsync({ quality: 0.6 }) : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6 });
    if (!r.canceled && r.assets[0]) setPhoto(r.assets[0].uri);
  }

  async function save() {
    setError(null);
    setBusy(true);
    try {
      let id = createdId;
      if (!id) {
        const r = buildExpense(form, opId);
        if (!r.ok) return setErrors(r.errors);
        setErrors({});
        id = (await finance.createExpense(p.gigId, r.payload)).expense.id;
        setCreatedId(id);
      }
      if (photo) await finance.uploadReceipt(id, photo);
      router.back();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'UNKNOWN';
      if (createdId || code === ('NETWORK' as never)) setError(createdId ? 'Saved, but the receipt photo did not upload. Tap Save to try the photo again.' : 'No internet connection. Please try again.');
      else setError('The expense could not be saved. Please check the details.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>Log an expense</Title>
      <Chips<Category> value={form.category} onChange={(v) => set('category', v)} options={(Object.keys(CATEGORY_TEXT) as Category[]).map((c) => ({ value: c, label: CATEGORY_TEXT[c] }))} />

      <Field label="Amount paid in ₹" placeholder="4,250" value={form.amount} onChangeText={(v) => set('amount', v)} keyboardType="numbers-and-punctuation" error={errors.amount} autoFocus={!p.amount} />
      <Field label="GST on the bill in ₹ (optional)" value={form.gst} onChangeText={(v) => set('gst', v)} keyboardType="numbers-and-punctuation" error={errors.gst} />
      <Field label="Merchant (optional)" placeholder="Ola, IndiGo, Hyatt…" value={form.merchant} onChangeText={(v) => set('merchant', v)} maxLength={200} />
      <Field label="Date on the bill (DD/MM/YYYY)" value={form.dateInput} onChangeText={(v) => set('dateInput', v)} keyboardType="numbers-and-punctuation" maxLength={10} error={errors.date} />

      <View style={{ gap: space.sm }}>
        <Text style={s.label}>Who bears this cost?</Text>
        {(Object.keys(CLASSIFICATION_TEXT) as Classification[]).map((c) => (
          <Button key={c} title={CLASSIFICATION_TEXT[c].title} secondary={form.classification !== c} onPress={() => set('classification', c)} />
        ))}
        <Muted>{CLASSIFICATION_TEXT[form.classification].help}</Muted>
      </View>
      {form.classification === 'PURE_AGENT_RULE33' ? (
        <Field label="Client’s GSTIN as printed on the bill" value={form.clientGstin} onChangeText={(v) => set('clientGstin', v.toUpperCase())} autoCapitalize="characters" maxLength={15} error={errors.gstin} />
      ) : null}

      <View style={s.card}>
        <Text style={s.label}>Receipt</Text>
        {photo ? <Image source={{ uri: photo }} style={s.photo} accessibilityLabel="Receipt photo preview" /> : <Muted>Attach a photo so the expense can be approved and billed.</Muted>}
        <View style={s.row}>
          <View style={{ flex: 1 }}><Button title="Take photo" secondary onPress={() => pick(true)} /></View>
          <View style={{ flex: 1 }}><Button title="From gallery" secondary onPress={() => pick(false)} /></View>
        </View>
      </View>

      <ErrorText>{error}</ErrorText>
      <Button title={createdId ? 'Upload photo' : 'Save expense'} onPress={save} busy={busy} />
      <Button title="Cancel" onPress={() => router.back()} secondary />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  label: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  row: { flexDirection: 'row', gap: space.sm },
  photo: { width: '100%', height: 180, borderRadius: radius.md, backgroundColor: colors.surfaceElevated },
});
