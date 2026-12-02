import { RecordingPresets, createAudioPlayer, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Image, Linking, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { locationShareText } from '@stageledger/domain';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import { ensureKey, loadKey, phoneVault, restoreKey } from '../../src/showday/keystore';
import type { EmergencyNumber, Incident, SafetyContact } from '../../src/showday/types';
import { bytesText, fromB64, keyFromRecoveryCode, open, recoveryCode, seal, textBytes, toB64 } from '../../src/showday/vault';
import { fitsEntry, incidentRow, KEY_WARNING, MAX_VOICE_SECONDS, recordingLabel } from '../../src/showday/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

/** Safe-Gig toolkit: emergency numbers, a trusted contact, one-tap location share, and a private incident log (US-04.10). */
export default function SafetyScreen() {
  const { invoicing } = useAuth();
  const { gigId, gigTitle, venue } = useLocalSearchParams<{ gigId?: string; gigTitle?: string; venue?: string }>();
  const [numbers, setNumbers] = useState<EmergencyNumber[]>([]);
  const [note, setNote] = useState('');
  const [contact, setContact] = useState<SafetyContact | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [entry, setEntry] = useState('');
  const [recovery, setRecovery] = useState<string | null>(null);
  const [restore, setRestore] = useState('');
  const [shown, setShown] = useState<Record<string, string>>({});
  const [media, setMedia] = useState<Record<string, { kind: 'PHOTO' | 'AUDIO'; uri: string }>>({});
  const playerRef = useRef<ReturnType<typeof createAudioPlayer> | null>(null);
  const mediaRef = useRef<Record<string, { kind: 'PHOTO' | 'AUDIO'; uri: string }>>({});
  const [playing, setPlaying] = useState<string | null>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const rec = useAudioRecorderState(recorder, 500);
  const [hasKey, setHasKey] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { mediaRef.current = media; }, [media]);

  const load = useCallback(async () => {
    try {
      const [e, c, i, k] = await Promise.all([invoicing.emergency(), invoicing.safetyContact(), invoicing.incidents(), loadKey()]);
      setNumbers(e.numbers);
      setNote(e.note);
      setContact(c);
      setIncidents(i);
      setHasKey(!!k || i.length === 0);
    } catch (err) {
      setError(serverMessage(err, 'Could not load. Emergency numbers below still work without a connection.'));
    }
  }, [invoicing]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => () => {
    // Leaving the screen removes the opened copies.
    for (const m of Object.values(mediaRef.current)) { try { new File(m.uri).delete(); } catch { /* already gone */ } }
  }, []);
  useEffect(() => { if (numbers.length === 0) setNumbers([{ number: '112', label: 'All emergencies (police, fire, ambulance)' }]); }, [numbers.length]);

  async function act(fn: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(serverMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const saveContact = () => act(async () => { setContact(await invoicing.setSafetyContact(name, phone)); setName(''); setPhone(''); }, 'Could not save the contact.');

  const shareLocation = () => act(async () => {
    if (!contact) throw new Error('Add a trusted contact first.');
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') throw new Error('Allow location access to share where you are.');
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    const message = locationShareText({ name: null, gigTitle: gigTitle ?? 'a gig', venue: venue ?? null, lat: pos.coords.latitude, lng: pos.coords.longitude, at: new Date() });
    const digits = contact.phone.replace(/\D/g, '');
    // WhatsApp first, because that is what the contact is most likely to see quickly; the share sheet is the fallback.
    const wa = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
    if (await Linking.canOpenURL(wa)) await Linking.openURL(wa);
    else await Share.share({ message });
  }, 'Could not get your location.');

  const addEntry = (kind: 'TEXT' | 'PHOTO' | 'AUDIO', plain: Uint8Array) => act(async () => {
    if (!fitsEntry(plain.length)) throw new Error('That is too large to save. Try a shorter one.');
    const { key, created } = await ensureKey();
    if (created) setRecovery(recoveryCode(key));
    const sealed = await seal(key, plain, phoneVault);
    await invoicing.addIncident({ kind, gigId: gigId ?? null, nonceB64: sealed.nonceB64, cipherB64: toB64(sealed.cipher), plainSha256: sealed.plainSha256, capturedAt: new Date().toISOString() });
    setEntry('');
    await load();
  }, 'Could not save the entry.');

  const addPhoto = () => act(async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (perm.status !== 'granted') throw new Error('Allow the camera to photograph what happened.');
    const r = await ImagePicker.launchCameraAsync({ quality: 0.7 });
    if (r.canceled || !r.assets[0]) return;
    const bytes = new Uint8Array(await (await fetch(r.assets[0].uri)).arrayBuffer());
    await addEntry('PHOTO', bytes);
  }, 'Could not save the photo.');

  // A voice note is recorded to a temporary file, sealed like any other entry, and the file is deleted straight after.
  const toggleRecording = () => act(async () => {
    if (!rec.isRecording) {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) throw new Error('Allow the microphone to record a voice note.');
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record({ forDuration: MAX_VOICE_SECONDS });
      return;
    }
    await recorder.stop();
    await finishRecording();
  }, 'Could not record.');

  async function finishRecording() {
    const uri = recorder.uri;
    await setAudioModeAsync({ allowsRecording: false });
    if (!uri) return;
    const f = new File(uri);
    const bytes = await f.bytes();
    try { f.delete(); } catch { /* the cache is cleared by the system anyway */ }
    await addEntry('AUDIO', bytes);
  }

  const reveal = (i: Incident) => act(async () => {
    const key = await loadKey();
    if (!key) throw new Error('This phone does not have your key. Enter your recovery code below.');
    const r = await invoicing.incident(i.incidentId);
    const plain = open(key, r.incident.nonceB64, fromB64(r.cipherB64));
    if (i.kind === 'TEXT') {
      setShown((s) => ({ ...s, [i.incidentId]: bytesText(plain) }));
      return;
    }
    // Photos and voice notes are opened into a temporary file that only this app can read, and removed when you leave this screen.
    const f = new File(Paths.cache, `incident-${i.incidentId}.${i.kind === 'AUDIO' ? 'm4a' : 'jpg'}`);
    if (f.exists) f.delete();
    f.create();
    f.write(plain);
    setMedia((m) => ({ ...m, [i.incidentId]: { kind: i.kind === 'AUDIO' ? 'AUDIO' : 'PHOTO', uri: f.uri } }));
  }, 'Could not open this entry. The key may not match.');

  const play = (id: string) => {
    const m = media[id];
    if (!m) return;
    if (playing === id) { playerRef.current?.pause(); setPlaying(null); return; }
    playerRef.current?.remove();
    const p = createAudioPlayer({ uri: m.uri });
    p.addListener('playbackStatusUpdate', (st) => { if (st.didJustFinish) setPlaying(null); });
    playerRef.current = p;
    p.play();
    setPlaying(id);
  };

  const useRecovery = () => act(async () => {
    const k = keyFromRecoveryCode(restore);
    if (!k) throw new Error('That recovery code is not complete. It is 64 letters and numbers.');
    await restoreKey(k);
    setRestore('');
    setHasKey(true);
  }, 'Could not use that code.');

  const remove = (i: Incident) => Alert.alert('Delete this entry?', 'It is removed from your log. This cannot be undone.', [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => void act(async () => { await invoicing.deleteIncident(i.incidentId); await load(); }, 'Could not delete.') },
  ]);

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Safe gig</Title>
      <ErrorText>{error}</ErrorText>

      <View style={s.card}>
        <Text style={s.sub}>Emergency</Text>
        {note ? <Muted>{note}</Muted> : null}
        {numbers.map((n) => <Button key={n.number} title={`Call ${n.number}: ${n.label}`} secondary={n.number !== '112'} onPress={() => void Linking.openURL(`tel:${n.number}`)} />)}
      </View>

      <View style={s.card}>
        <Text style={s.sub}>Trusted contact</Text>
        {contact ? (
          <>
            <Muted>{contact.name}, {contact.phone}</Muted>
            <Button title="Share where I am now" busy={busy} onPress={shareLocation} />
            <Button title="Remove contact" secondary busy={busy} onPress={() => act(async () => { await invoicing.clearSafetyContact(); setContact(null); }, 'Could not remove the contact.')} />
          </>
        ) : <Muted>Someone who should know where you are on a late night. They get a message from you with a map link, only when you tap the button.</Muted>}
        <Field label={contact ? 'Replace with: name' : 'Name'} value={name} onChangeText={setName} />
        <Field label="Mobile number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
        <Button title="Save contact" secondary busy={busy} disabled={!name.trim() || !phone.trim()} onPress={saveContact} />
      </View>

      <View style={s.card}>
        <Text style={s.sub}>Private incident log</Text>
        <Muted>Notes and photos are locked on this phone before they are saved. Not your band admin, not a promoter, not us can read them. Each one is stamped with when it was received, so you can show it was written at the time.</Muted>
        {recovery ? (
          <View style={s.key}>
            <Text style={s.keyText} selectable>{recovery}</Text>
            <Muted>{KEY_WARNING}</Muted>
            <Button title="I have written it down" secondary onPress={() => setRecovery(null)} />
          </View>
        ) : null}
        <Field label="What happened" value={entry} onChangeText={setEntry} multiline />
        <Button title="Save note" busy={busy} disabled={!entry.trim()} onPress={() => addEntry('TEXT', textBytes(entry.trim()))} />
        <Button title="Take a photo" secondary busy={busy} onPress={addPhoto} />
        <Button title={recordingLabel(rec.durationMillis / 1000, rec.isRecording)} secondary={!rec.isRecording} busy={busy} onPress={toggleRecording} />
        {!hasKey ? (
          <>
            <Muted>This phone does not have your key. Enter the recovery code you wrote down to read older entries.</Muted>
            <Field label="Recovery code" value={restore} onChangeText={setRestore} autoCapitalize="none" />
            <Button title="Use recovery code" secondary busy={busy} onPress={useRecovery} />
          </>
        ) : null}
        {incidents.map((i) => {
          const r = incidentRow(i);
          return (
            <View key={i.incidentId} style={s.entry}>
              <Text style={s.sub}>{r.title}</Text>
              <Muted>{r.sub}</Muted>
              {shown[i.incidentId] ? <Text style={s.body}>{shown[i.incidentId]}</Text> : media[i.incidentId] ? (
                media[i.incidentId]!.kind === 'PHOTO'
                  ? <Image source={{ uri: media[i.incidentId]!.uri }} style={s.photo} resizeMode="contain" accessibilityLabel="Photo from the incident log" />
                  : <Button title={playing === i.incidentId ? 'Stop' : 'Play voice note'} secondary onPress={() => play(i.incidentId)} />
              ) : <Button title="Open" secondary busy={busy} onPress={() => reveal(i)} />}
              <Button title="Delete" secondary onPress={() => remove(i)} />
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
  body: { color: colors.text, fontSize: 15, lineHeight: 21 },
  key: { borderWidth: 1, borderColor: colors.warn, borderRadius: radius.md, padding: space.md, gap: space.sm },
  keyText: { color: colors.warn, fontSize: 16, fontWeight: '700', letterSpacing: 1 },
  photo: { width: '100%', height: 260, backgroundColor: colors.bg, borderRadius: radius.md },
  entry: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.sm, gap: space.sm },
});
