import { stateName } from '@stageledger/domain';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type Client } from '../../src/invoicing/api';
import { buildClient, type ClientErrors, type ClientForm } from '../../src/invoicing/form';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

const EMPTY: ClientForm = { entityName: '', phone: '', email: '', address: '', gstin: '', tan: '' };

/** Clients and promoters. When opened from a gig, tapping one bills that gig to them (US-07.03). */
export default function ClientsScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { workspaceId, gigId } = useLocalSearchParams<{ workspaceId: string; gigId?: string }>();
  const [clients, setClients] = useState<Client[]>([]);
  const [form, setForm] = useState<ClientForm | null>(null);
  const [errors, setErrors] = useState<ClientErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      invoicing.clients(workspaceId).then(setClients).catch((e) => setError(serverMessage(e, 'Could not load clients.')));
    }, [invoicing, workspaceId]),
  );

  async function choose(c: Client) {
    if (!gigId) return;
    try {
      await invoicing.assignClient(gigId, c.id);
      router.back();
    } catch (e) {
      setError(serverMessage(e, 'Could not set the client for this gig.'));
    }
  }

  async function toggleReminders(c: Client) {
    try {
      await invoicing.setClientReminders(workspaceId, c.id, !c.remindersPaused);
      setClients((cs) => cs.map((x) => (x.id === c.id ? { ...x, remindersPaused: !c.remindersPaused } : x)));
    } catch (e) {
      setError(serverMessage(e, 'Could not change reminders for this client.'));
    }
  }

  async function add() {
    if (!form) return;
    const r = buildClient(form);
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    setBusy(true);
    try {
      const c = await invoicing.addClient(workspaceId, r.payload);
      setClients((cs) => [c, ...cs]);
      setForm(null);
      if (gigId) await choose(c);
    } catch (e) {
      setError(serverMessage(e, 'The client could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>{gigId ? 'Who is this gig billed to?' : 'Clients'}</Title>
      {clients.length === 0 && !form ? <Muted>No clients yet. Add the promoter or organiser you invoice.</Muted> : null}
      {clients.map((c) => (
        <Pressable key={c.id} disabled={!gigId} onPress={() => choose(c)} style={s.card} accessibilityRole={gigId ? 'button' : 'text'}>
          <Text style={s.name}>{c.entityName}</Text>
          <Muted>{c.gstin ? `GSTIN ${c.gstin} · ${stateName(c.registeredStateCode ?? '')}` : 'No GSTIN — billed as a consumer'}</Muted>
          {!gigId ? (
            <Pressable accessibilityRole="button" onPress={() => toggleReminders(c)}>
              <Text style={s.link}>{c.remindersPaused ? 'Reminders paused — resume' : 'Pause payment reminders'}</Text>
            </Pressable>
          ) : null}
        </Pressable>
      ))}
      {form ? (
        <View style={{ gap: space.md }}>
          <Field label="Name of the client" value={form.entityName} onChangeText={(v) => setForm({ ...form, entityName: v })} error={errors.entityName} />
          <Field label="Mobile number (for payment reminders)" keyboardType="phone-pad" value={form.phone} onChangeText={(v) => setForm({ ...form, phone: v })} error={errors.phone} />
          <Field label="Email (for payment reminders)" autoCapitalize="none" keyboardType="email-address" value={form.email} onChangeText={(v) => setForm({ ...form, email: v })} error={errors.email} />
          <Field label="Billing address (optional)" value={form.address} onChangeText={(v) => setForm({ ...form, address: v })} multiline />
          <Field label="Client GSTIN (if registered)" autoCapitalize="characters" maxLength={15} value={form.gstin} onChangeText={(v) => setForm({ ...form, gstin: v })} error={errors.gstin} />
          <Field label="Client TAN (for TDS tracking)" autoCapitalize="characters" maxLength={10} value={form.tan} onChangeText={(v) => setForm({ ...form, tan: v })} error={errors.tan} />
          <Button title="Save client" onPress={add} busy={busy} />
          <Button title="Cancel" onPress={() => setForm(null)} secondary />
        </View>
      ) : (
        <Button title="+ Add client" onPress={() => setForm(EMPTY)} secondary />
      )}
      <ErrorText>{error}</ErrorText>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: 4 },
  name: { color: colors.text, fontSize: 16, fontWeight: '700' },
  link: { color: colors.accent, fontWeight: '700', marginTop: 4 },
});
