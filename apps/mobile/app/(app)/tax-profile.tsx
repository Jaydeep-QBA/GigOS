import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type GstStatus } from '../../src/invoicing/api';
import { buildProfile, EMPTY_PROFILE, type ProfileErrors, type ProfileForm } from '../../src/invoicing/form';
import { colors, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

/** Who the invoices come from: legal name, GST status, PAN, Udyam, bank and UPI (US-07.01). PAN and bank number are stored encrypted. */
export default function TaxProfileScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [form, setForm] = useState<ProfileForm>(EMPTY_PROFILE);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ pan: string; bank: string | null } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoicing
      .taxProfile(workspaceId)
      .then((p) => {
        if (!p) return;
        // PAN and the bank number are never sent back in full, so they are re-entered when the profile is edited.
        setSaved({ pan: p.panMasked, bank: p.bank ? `account ending ${p.bank.last4}, ${p.bank.ifsc}` : null });
        setForm({ ...EMPTY_PROFILE, legalName: p.legalName, address: p.address, stateCode: p.stateCode, gstStatus: p.gstStatus, gstin: p.gstin ?? '', udyamNumber: p.udyamNumber ?? '', upiVpa: p.upiVpa ?? '', ifsc: p.bank?.ifsc ?? '' });
      })
      .catch((e) => setError(serverMessage(e, 'Could not load your tax profile.')));
  }, [invoicing, workspaceId]);

  const set = (k: keyof ProfileForm) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    const r = buildProfile(form);
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    setError(null);
    setBusy(true);
    try {
      await invoicing.saveTaxProfile(workspaceId, r.payload);
      router.back();
    } catch (e) {
      setError(serverMessage(e, 'The tax profile could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>Your tax profile</Title>
      <Muted>These details appear on every invoice. PAN and bank account number are stored encrypted.</Muted>
      <Field label="Name on invoices" value={form.legalName} onChangeText={set('legalName')} error={errors.legalName} />
      <Field label="Address" value={form.address} onChangeText={set('address')} multiline error={errors.address} />
      <Muted>GST registration</Muted>
      <Segmented<GstStatus>
        value={form.gstStatus}
        onChange={(v) => setForm((f) => ({ ...f, gstStatus: v }))}
        options={[{ value: 'UNREGISTERED', label: 'Not registered' }, { value: 'REGULAR', label: 'Registered' }, { value: 'COMPOSITION', label: 'Composition' }]}
      />
      {form.gstStatus !== 'UNREGISTERED' ? <Field label="Your GSTIN" autoCapitalize="characters" maxLength={15} value={form.gstin} onChangeText={set('gstin')} error={errors.gstin} /> : null}
      {!form.gstin.trim() ? <Field label="GST state code (2 digits)" placeholder="29" keyboardType="number-pad" maxLength={2} value={form.stateCode} onChangeText={set('stateCode')} error={errors.stateCode} /> : null}
      <Field label={saved ? `PAN (saved as ${saved.pan}; enter again to save changes)` : 'PAN'} autoCapitalize="characters" maxLength={10} value={form.pan} onChangeText={set('pan')} error={errors.pan} />
      <Field label="Udyam registration number (optional)" autoCapitalize="characters" placeholder="UDYAM-KR-03-0148920" value={form.udyamNumber} onChangeText={set('udyamNumber')} error={errors.udyamNumber} />
      {form.udyamNumber.trim() ? <Field label="Udyam registration date" placeholder="DD/MM/YYYY" value={form.udyamRegDate} onChangeText={set('udyamRegDate')} error={errors.udyamRegDate} /> : null}
      <Field label="UPI ID for payments (optional)" autoCapitalize="none" placeholder="name@bank" value={form.upiVpa} onChangeText={set('upiVpa')} error={errors.upiVpa} />
      <Muted>{saved?.bank ? `Bank details saved: ${saved.bank}. Enter them again only to change them.` : 'Bank details (for NEFT/RTGS on large invoices)'}</Muted>
      <Field label="Name on the bank account" value={form.accountName} onChangeText={set('accountName')} error={errors.accountName} />
      <Field label="Account number" keyboardType="number-pad" value={form.accountNumber} onChangeText={set('accountNumber')} error={errors.accountNumber} />
      <Field label="IFSC" autoCapitalize="characters" maxLength={11} value={form.ifsc} onChangeText={set('ifsc')} error={errors.ifsc} />
      <ErrorText>{error}</ErrorText>
      <Button title="Save tax profile" onPress={save} busy={busy} />
      <Button title="Cancel" onPress={() => router.back()} secondary />
    </ScrollView>
  );
}
