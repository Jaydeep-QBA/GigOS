import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { parseInputList, parseRequirements } from '../../src/advance/form';
import type { Rider } from '../../src/advance/types';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

/** Tech riders as saved versions with an input list, requirements, a PDF and a stage plot (US-04.07). */
export default function RidersScreen() {
  const { invoicing } = useAuth();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [riders, setRiders] = useState<Rider[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [inputs, setInputs] = useState('');
  const [reqs, setReqs] = useState('');
  const [notes, setNotes] = useState('');

  const load = useCallback(async () => {
    try {
      setRiders(await invoicing.riders(workspaceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not load your riders.'));
    }
  }, [invoicing, workspaceId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  async function act(fn: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(serverMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const attach = (versionId: string, kind: 'pdf' | 'plot') => act(async () => {
    if (kind === 'pdf') {
      const r = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
      const uri = r.assets?.[0]?.uri;
      if (r.canceled || !uri) return;
      await invoicing.uploadRiderFile(versionId, 'pdf', uri);
    } else {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) throw new Error('Allow photo access to pick the stage plot.');
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 });
      const uri = r.assets?.[0]?.uri;
      if (r.canceled || !uri) return;
      await invoicing.uploadRiderFile(versionId, 'plot', uri);
    }
  }, 'Could not attach the file.');

  function saveVersion(riderId: string) {
    const il = parseInputList(inputs);
    if (il.error) return setError(il.error);
    void act(async () => {
      await invoicing.addRiderVersion(workspaceId, riderId, { label: label.trim(), inputList: il.list, requirements: parseRequirements(reqs), notes: notes.trim() || null });
      setLabel(''); setInputs(''); setReqs(''); setNotes(''); setOpen(null);
    }, 'Could not save the version.');
  }

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Riders</Title>
      <Muted>Each change is a new version. A gig keeps the version it was set up with, and crew see it on the Day Sheet.</Muted>
      <ErrorText>{error}</ErrorText>
      {riders.map((r) => (
        <View key={r.riderId} style={s.card}>
          <Text style={s.sub}>{r.name}{r.isDefault ? ' (default)' : ''}</Text>
          {r.versions.map((v) => (
            <View key={v.versionId} style={s.item}>
              <Text style={s.line}>Version {v.version}: {v.label}</Text>
              <Muted>{v.inputList.length} channels, {v.requirements.length} venue items. {v.hasPdf ? 'PDF attached.' : 'No PDF.'} {v.hasPlot ? 'Stage plot attached.' : 'No stage plot.'}</Muted>
              {!v.hasPdf ? <Button title="Attach rider PDF" secondary busy={busy} onPress={() => attach(v.versionId, 'pdf')} /> : null}
              {!v.hasPlot ? <Button title="Attach stage plot" secondary busy={busy} onPress={() => attach(v.versionId, 'plot')} /> : null}
            </View>
          ))}
          {!r.isDefault ? <Button title="Make default" secondary busy={busy} onPress={() => act(() => invoicing.setDefaultRider(workspaceId, r.riderId), 'Could not change the default.')} /> : null}
          {open === r.riderId ? (
            <>
              <Field label="Version label (for example v2.5)" value={label} onChangeText={setLabel} />
              <Field label="Input list, one per line: source | mic | stand" value={inputs} onChangeText={setInputs} multiline numberOfLines={5} placeholder={'Kick | Beta 52 | Short boom\nVocals | SM58 | Tall boom'} />
              <Field label="What the venue must provide, one per line" value={reqs} onChangeText={setReqs} multiline numberOfLines={4} placeholder={'2 x active monitors\nDrum riser 8ft by 8ft'} />
              <Field label="Notes (optional)" value={notes} onChangeText={setNotes} />
              <Button title="Save as the next version" busy={busy} disabled={!label.trim()} onPress={() => saveVersion(r.riderId)} />
            </>
          ) : <Button title="New version" onPress={() => setOpen(r.riderId)} />}
        </View>
      ))}
      <View style={s.card}>
        <Text style={s.sub}>New rider</Text>
        <Field label="Name (for example Technical Rider & Stage Plot)" value={name} onChangeText={setName} />
        <Button title="Add rider" busy={busy} disabled={!name.trim()} onPress={() => act(async () => { await invoicing.createRider(workspaceId, name.trim()); setName(''); }, 'Could not add the rider.')} />
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
  line: { color: colors.text, fontSize: 14 },
  item: { gap: space.xs, paddingVertical: space.xs },
});
