import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { syncQueue } from '../../src/sync/store';
import { ApiError } from '../../src/auth/api';
import { serverMessage } from '../../src/invoicing/api';
import { useAuth } from '../../src/auth/AuthProvider';
import { buildNewGig, type FormErrors, type GigForm } from '../../src/calendar/form';
import type { Workspace } from '../../src/calendar/gigs-api';
import { colors, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

const empty: GigForm = { workspaceId: '', title: '', dateInput: '', cityIata: '', venueName: '', status: 'INQUIRY', soundcheck: '', setStart: '', curfew: '22:00', feeRupees: '', landed: false };

export default function AddGigScreen() {
  const { gigs: api } = useAuth();
  const router = useRouter();
  const [form, setForm] = useState<GigForm>(empty);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [errors, setErrors] = useState<FormErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof GigForm>(k: K, v: GigForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    // Only workspaces where I can add gigs (solo owner or band admin) are offered.
    api
      .workspaces()
      .then((w) => {
        const mine = w.filter((x) => x.role === 'ROLE_SOLO' || x.role === 'ROLE_ADMIN');
        setWorkspaces(mine);
        setForm((f) => (f.workspaceId ? f : { ...f, workspaceId: mine[0]?.id ?? '' }));
      })
      .catch(() => setError('Could not load your workspaces. Check your connection.'));
  }, [api]);

  async function save() {
    const r = buildNewGig(form);
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    setBusy(true);
    setError(null);
    try {
      await api.create(r.payload);
      router.back();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CONFLICT') setError('This date clashes with another commitment. Save it as a hold or inquiry, then confirm from the calendar.');
      else if (e instanceof ApiError && e.code === 'NETWORK') {
        // No signal (a green room, a flight): keep the gig on the phone and add it when we are back online.
        await syncQueue.enqueue({ kind: 'GIG_CREATE', gig: r.payload }, r.payload.title);
        Alert.alert('Saved on this phone', 'There is no internet right now. We will add this gig as soon as you are back online. It may be refused then if you have reached your plan limit.');
        router.back();
      }
      else if (e instanceof ApiError && e.code === 'PLAN_LIMIT') setError(serverMessage(e, 'You have reached your plan limit for this month.')); // the form stays as typed, so nothing is lost
      else setError('The gig could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>New gig</Title>
      {workspaces.length > 1 ? (
        <View style={{ gap: space.xs }}>
          <Muted>Add to</Muted>
          <Segmented value={form.workspaceId} onChange={(v) => set('workspaceId', v)} options={workspaces.map((w) => ({ value: w.id, label: w.name }))} />
        </View>
      ) : null}
      <Field label="Title" value={form.title} onChangeText={(v) => set('title', v)} error={errors.title} maxLength={200} />
      <Field label="Date (DD/MM/YYYY)" placeholder="14/12/2026" value={form.dateInput} onChangeText={(v) => set('dateInput', v)} keyboardType="numbers-and-punctuation" maxLength={10} error={errors.date} />
      <View style={{ gap: space.xs }}>
        <Muted>Status</Muted>
        <Segmented
          value={form.status}
          onChange={(v) => set('status', v)}
          options={[
            { value: 'INQUIRY', label: 'Inquiry' },
            { value: 'FIRST_HOLD', label: '1st hold' },
            { value: 'SECOND_HOLD', label: '2nd hold' },
            { value: 'CONFIRMED', label: 'Confirmed' },
          ]}
        />
      </View>
      <Field label="City airport code" placeholder="BOM, BLR, PNQ…" value={form.cityIata} onChangeText={(v) => set('cityIata', v.toUpperCase())} autoCapitalize="characters" maxLength={3} error={errors.city} />
      <Field label="Venue (optional)" value={form.venueName} onChangeText={(v) => set('venueName', v)} maxLength={200} />
      <Field label="Soundcheck (HH:MM, IST)" placeholder="17:00" value={form.soundcheck} onChangeText={(v) => set('soundcheck', v)} keyboardType="numbers-and-punctuation" maxLength={5} error={errors.soundcheck} />
      <Field label="Set start (HH:MM, IST)" placeholder="20:30" value={form.setStart} onChangeText={(v) => set('setStart', v)} keyboardType="numbers-and-punctuation" maxLength={5} error={errors.setStart} />
      <Field label="Curfew (HH:MM, IST)" value={form.curfew} onChangeText={(v) => set('curfew', v)} keyboardType="numbers-and-punctuation" maxLength={5} error={errors.curfew} />
      <Field label="Fee in ₹ (optional)" placeholder="1,25,000" value={form.feeRupees} onChangeText={(v) => set('feeRupees', v)} keyboardType="numbers-and-punctuation" error={errors.fee} />
      {form.feeRupees.trim() ? (
        <Segmented
          value={form.landed ? 'LANDED' : 'PLUS_TRAVEL'}
          onChange={(v) => set('landed', v === 'LANDED')}
          options={[
            { value: 'PLUS_TRAVEL', label: 'Fee + travel' },
            { value: 'LANDED', label: 'All-in landed' },
          ]}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Save gig" onPress={save} busy={busy} disabled={!form.workspaceId} />
      <Button title="Cancel" onPress={() => router.back()} secondary />
    </ScrollView>
  );
}
