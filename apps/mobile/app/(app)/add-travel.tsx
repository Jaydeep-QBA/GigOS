import { todayIST } from '@stageledger/domain';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { detailLines, headline, toPayload, whyNot, type ProposedLeg } from '../../src/travel/paste';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import type { LegMode } from '../../src/finance/api';
import { buildLeg, type LegErrors, type LegForm } from '../../src/finance/form';
import { colors, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

export default function AddTravelScreen() {
  const { finance } = useAuth();
  const router = useRouter();
  const { gigId, date } = useLocalSearchParams<{ gigId: string; date?: string }>();
  const t = date ?? todayIST();
  const [form, setForm] = useState<LegForm>({ mode: 'FLIGHT', carrier: '', flightNumber: '', pnr: '', from: '', to: '', dateInput: `${t.slice(8)}/${t.slice(5, 7)}/${t.slice(0, 4)}`, depTime: '', arrTime: '', hotelName: '', confirmation: '' });
  const [errors, setErrors] = useState<LegErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof LegForm>(k: K, v: LegForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const [pasted, setPasted] = useState('');
  const [reading, setReading] = useState(false);
  const [readNote, setReadNote] = useState<string | null>(null);
  const [proposals, setProposals] = useState<ProposedLeg[]>([]);

  async function readPasted() {
    setReading(true);
    setReadNote(null);
    try {
      const legs = await finance.parseTravel(gigId, pasted);
      setProposals(legs);
      setReadNote(legs.length ? 'Check the details, then add each one.' : 'We could not find a flight, train or hotel in that text. Add it with the form below.');
    } catch (e) {
      setReadNote(e instanceof ApiError && e.code === 'NETWORK' ? 'No internet connection.' : 'Could not read that text.');
    } finally {
      setReading(false);
    }
  }

  async function addProposed(p: ProposedLeg, i: number) {
    try {
      await finance.addTravel(gigId, toPayload(p));
      setProposals((all) => all.filter((_, j) => j !== i));
      setReadNote('Added to your Day Sheet.');
    } catch (e) {
      setReadNote(e instanceof ApiError && e.code === 'NETWORK' ? 'No internet connection.' : 'Could not add that. Please check the details.');
    }
  }

  async function save() {
    const r = buildLeg(form);
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    setBusy(true);
    setError(null);
    try {
      await finance.addTravel(gigId, r.payload);
      router.back();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'NETWORK' ? 'No internet connection.' : 'Could not save this. Please check the details.');
    } finally {
      setBusy(false);
    }
  }

  const f = form.mode === 'FLIGHT';
  const h = form.mode === 'HOTEL';
  const time = '24-hour HH:MM, IST';

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>Add travel</Title>
      <Muted>It appears on your Day Sheet in the right place. Flights also feed the instrument-baggage check.</Muted>
      <Field label="Paste a booking confirmation (optional)" placeholder="Paste the text of your e-ticket or hotel voucher" value={pasted} onChangeText={setPasted} multiline maxLength={20000} />
      <Button title="Read it" secondary busy={reading} disabled={pasted.trim().length < 10} onPress={() => void readPasted()} />
      {readNote ? <Muted>{readNote}</Muted> : null}
      {proposals.map((p, i) => (
        <View key={i} style={{ backgroundColor: colors.surface, borderRadius: 12, padding: space.lg, gap: space.xs }}>
          <Text style={{ color: colors.text, fontWeight: '700' }}>{headline(p)}</Text>
          {detailLines(p).map((l) => <Muted key={l}>{l}</Muted>)}
          {whyNot(p) ? <Muted>{whyNot(p) as string}</Muted> : <Button title="Add this to my Day Sheet" onPress={() => void addProposed(p, i)} />}
        </View>
      ))}
      <Segmented<LegMode> value={form.mode} onChange={(v) => set('mode', v)} options={[{ value: 'FLIGHT', label: 'Flight' }, { value: 'HOTEL', label: 'Hotel' }, { value: 'CAB', label: 'Cab' }, { value: 'TRAIN', label: 'Train' }]} />
      {f ? (
        <>
          <Field label="Airline code" placeholder="6E, AI, QP, IX" value={form.carrier} onChangeText={(v) => set('carrier', v.toUpperCase())} autoCapitalize="characters" maxLength={2} error={errors.carrier} />
          <Field label="Flight number" placeholder="6142" value={form.flightNumber} onChangeText={(v) => set('flightNumber', v)} maxLength={6} error={errors.flightNumber} />
        </>
      ) : null}
      {h ? <Field label="Hotel" value={form.hotelName} onChangeText={(v) => set('hotelName', v)} maxLength={200} error={errors.hotelName} /> : null}
      {f || form.mode === 'TRAIN' ? <Field label="Booking reference / PNR (optional)" value={form.pnr} onChangeText={(v) => set('pnr', v.toUpperCase())} autoCapitalize="characters" maxLength={10} /> : null}
      {h ? <Field label="Confirmation number (optional)" value={form.confirmation} onChangeText={(v) => set('confirmation', v)} maxLength={40} /> : null}
      {f || form.mode === 'TRAIN' ? (
        <>
          <Field label="From (airport / station code)" placeholder="BLR" value={form.from} onChangeText={(v) => set('from', v.toUpperCase())} autoCapitalize="characters" maxLength={3} error={errors.from} />
          <Field label="To" placeholder="PNQ" value={form.to} onChangeText={(v) => set('to', v.toUpperCase())} autoCapitalize="characters" maxLength={3} error={errors.to} />
        </>
      ) : null}
      <Field label={h ? 'Check-in date (DD/MM/YYYY)' : 'Date (DD/MM/YYYY)'} value={form.dateInput} onChangeText={(v) => set('dateInput', v)} keyboardType="numbers-and-punctuation" maxLength={10} error={errors.date} />
      <Field label={h ? `Check-in time (${time})` : `Departs (${time})`} placeholder="10:15" value={form.depTime} onChangeText={(v) => set('depTime', v)} keyboardType="numbers-and-punctuation" maxLength={5} error={errors.depTime} />
      <Field label={h ? 'Check-out time (optional)' : 'Arrives (optional)'} placeholder="11:45" value={form.arrTime} onChangeText={(v) => set('arrTime', v)} keyboardType="numbers-and-punctuation" maxLength={5} error={errors.arrTime} />
      <ErrorText>{error}</ErrorText>
      <Button title="Save" onPress={save} busy={busy} />
      <Button title="Cancel" onPress={() => router.back()} secondary />
    </ScrollView>
  );
}
