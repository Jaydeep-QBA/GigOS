import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, ScrollView } from 'react-native';
import { syncQueue } from '../../src/sync/store';
import type { EditPatchInput } from '../../src/sync/queue';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import type { Gig } from '../../src/calendar/gigs-api';
import { buildEditPatch, formFromGig, type EditErrors, type EditForm } from '../../src/daysheet/edit';
import { colors, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

export default function EditTimesScreen() {
  const { gigs: api } = useAuth();
  const router = useRouter();
  const { gigId } = useLocalSearchParams<{ gigId: string }>();
  const [gig, setGig] = useState<Gig | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [errors, setErrors] = useState<EditErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [baseVersion, setBaseVersion] = useState(1);
  const set = <K extends keyof EditForm>(k: K, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));

  useEffect(() => {
    api
      .daySheet(gigId)
      .then((s) => {
        setGig(s.gig);
        setBaseVersion(s.version);
        setForm(formFromGig(s.gig));
      })
      .catch(() => setError('Could not load this gig. Check your connection.'));
  }, [api, gigId]);

  async function save() {
    if (!gig || !form) return;
    const r = buildEditPatch(gig, form);
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    if (Object.keys(r.patch).length === 0) return router.back();
    setBusy(true);
    setError(null);
    try {
      await api.update(gig.id, r.patch);
      router.back();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK') {
        // No signal: keep the change on the phone and send it when we are back online (US-00.07).
        await syncQueue.enqueue(
          { kind: 'GIG_EDIT', gigId: gig.id, baseVersion, patch: r.patch as EditPatchInput, baseNotes: { hospitalityNotes: gig.hospitalityNotes ?? null, dressCode: gig.dressCode ?? null } },
          gig.title,
        );
        Alert.alert('Saved on this phone', 'There is no internet right now. We will send this change as soon as you are back online.');
        router.back();
        return;
      }
      setError(e instanceof ApiError && e.code === 'FORBIDDEN' ? 'Only the bandleader can edit this gig.' : 'The changes could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  if (!form) return <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl }}><ErrorText>{error}</ErrorText><Muted>Loading…</Muted></ScrollView>;

  const time = (label: string, k: keyof EditForm, err?: string) => (
    <Field label={`${label} (HH:MM, IST)`} value={form[k]} onChangeText={(v) => set(k, v)} keyboardType="numbers-and-punctuation" maxLength={5} error={err} />
  );

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>Edit {gig?.title}</Title>
      <Muted>Changing a time notifies everyone on the gig. They see what it was and what it is now, and confirm they have seen it.</Muted>
      {time('Load-in', 'loadIn', errors.loadIn)}
      {time('Soundcheck', 'soundcheck', errors.soundcheck)}
      {time('Set start', 'setStart', errors.setStart)}
      {time('Set end', 'setEnd', errors.setEnd)}
      {time('Curfew', 'curfew', errors.curfew)}
      <Field label="Venue" value={form.venueName} onChangeText={(v) => set('venueName', v)} maxLength={200} />
      <Field label="On-site contact name" value={form.pocName} onChangeText={(v) => set('pocName', v)} maxLength={120} />
      <Field label="On-site contact phone" value={form.pocPhone} onChangeText={(v) => set('pocPhone', v)} keyboardType="phone-pad" maxLength={20} error={errors.pocPhone} />
      <Field label="Dress code" value={form.dressCode} onChangeText={(v) => set('dressCode', v)} maxLength={200} />
      <Field label="Hospitality notes" value={form.hospitalityNotes} onChangeText={(v) => set('hospitalityNotes', v)} maxLength={1000} multiline />
      <ErrorText>{error}</ErrorText>
      <Button title="Save changes" onPress={save} busy={busy} />
      <Button title="Cancel" onPress={() => router.back()} secondary />
    </ScrollView>
  );
}
