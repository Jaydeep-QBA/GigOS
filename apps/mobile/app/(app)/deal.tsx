import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { buildDeal, type DealForm } from '../../src/finance/form';
import { colors, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

export default function DealScreen() {
  const { finance } = useAuth();
  const router = useRouter();
  const { gigId } = useLocalSearchParams<{ gigId: string }>();
  const [form, setForm] = useState<DealForm | null>(null);
  const [errors, setErrors] = useState<{ fee?: string; commission?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    finance
      .pnl(gigId)
      .then((p) => setForm({ fee: String(p.grossFeePaise / 100), landed: p.structure === 'LANDED', commissionPercent: String(p.commissionBps / 100), commissionOnNet: p.commissionBase === 'NET_AFTER_AGREED_EXPENSES' }))
      .catch(() => setError('Could not load the deal. Only the bandleader can edit it.'));
  }, [finance, gigId]);

  async function save() {
    if (!form) return;
    const r = buildDeal(form);
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    setBusy(true);
    try {
      await finance.updateFinancials(gigId, r.patch);
      router.back();
    } catch {
      setError('The deal could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  if (!form) return <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl }}><ErrorText>{error}</ErrorText><Muted>Loading…</Muted></ScrollView>;
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>Edit the deal</Title>
      <Field label="Fee in ₹ (before GST)" value={form.fee} onChangeText={(v) => setForm({ ...form, fee: v })} keyboardType="numbers-and-punctuation" error={errors.fee} />
      <Muted>Deal type</Muted>
      <Segmented value={form.landed ? 'LANDED' : 'PLUS_TRAVEL'} onChange={(v) => setForm({ ...form, landed: v === 'LANDED' })} options={[{ value: 'PLUS_TRAVEL', label: 'Fee + travel' }, { value: 'LANDED', label: 'All-in landed' }]} />
      <Muted>{form.landed ? 'You pay for travel and stay out of the fee.' : 'Travel and stay billed to the client are passed through and do not reduce your margin.'}</Muted>
      <Field label="Manager / agent commission %" placeholder="15" value={form.commissionPercent} onChangeText={(v) => setForm({ ...form, commissionPercent: v })} keyboardType="decimal-pad" error={errors.commission} />
      <Muted>Commission is worked out on</Muted>
      <Segmented value={form.commissionOnNet ? 'NET' : 'GROSS'} onChange={(v) => setForm({ ...form, commissionOnNet: v === 'NET' })} options={[{ value: 'GROSS', label: 'Gross fee' }, { value: 'NET', label: 'Fee after travel' }]} />
      <ErrorText>{error}</ErrorText>
      <Button title="Save deal" onPress={save} busy={busy} />
      <Button title="Cancel" onPress={() => router.back()} secondary />
    </ScrollView>
  );
}
