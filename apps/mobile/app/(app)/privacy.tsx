import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type PrivacyState } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { privacyView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

/** Your data, your choices: download it, name a nominee, ask for deletion (with 48 hours' notice), and see every request (DPDP). */
export default function PrivacyScreen() {
  const { invoicing } = useAuth();
  const [state, setState] = useState<PrivacyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nom, setNom] = useState<{ name: string; phone: string; relationship: string } | null>(null);
  const [confirmErase, setConfirmErase] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await invoicing.privacy());
    } catch (e) {
      setError(serverMessage(e, 'Could not load your privacy settings.'));
    }
  }, [invoicing]);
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

  const v = state ? privacyView(state) : null;
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Privacy and my data</Title>
      <ErrorText>{error}</ErrorText>

      <View style={s.card}>
        <Text style={s.head}>Download my data</Text>
        <Muted>Everything linked to you, as files you can open, with the originals you uploaded.</Muted>
        <Button
          title="Download and share"
          busy={busy}
          onPress={() => act(async () => {
            const f = await invoicing.myData();
            if (!(await shareBytes(f.name, f.bytes, 'application/zip'))) setError('Sharing is not available on this device.');
          }, 'Could not prepare your data.')}
        />
      </View>

      <View style={s.card}>
        <Text style={s.head}>My nominee</Text>
        <Muted>Someone you trust who can ask to act on your rights if you die or cannot.</Muted>
        {v?.nominee && !nom ? <Text style={s.text}>{v.nominee}</Text> : null}
        {nom ? (
          <View style={{ gap: space.sm }}>
            <Field label="Name" value={nom.name} onChangeText={(x) => setNom({ ...nom, name: x })} />
            <Field label="Mobile number" keyboardType="phone-pad" value={nom.phone} onChangeText={(x) => setNom({ ...nom, phone: x })} />
            <Field label="Relationship" value={nom.relationship} onChangeText={(x) => setNom({ ...nom, relationship: x })} />
            <Button title="Save nominee" busy={busy} onPress={() => act(async () => { await invoicing.setNominee(nom); setNom(null); }, 'Could not save the nominee.')} />
            <Button title="Cancel" secondary onPress={() => setNom(null)} />
          </View>
        ) : (
          <>
            <Button title={state?.nominee ? 'Change nominee' : 'Name a nominee'} secondary onPress={() => setNom(state?.nominee ? { ...state.nominee } : { name: '', phone: '', relationship: '' })} />
            {state?.nominee ? <Button title="Remove nominee" secondary onPress={() => act(() => invoicing.removeNominee(), 'Could not remove the nominee.')} /> : null}
          </>
        )}
      </View>

      <View style={s.card}>
        <Text style={s.head}>Delete my account</Text>
        {v?.erasure.scheduled ? (
          <>
            <Text style={{ color: colors.warn }}>{v.erasure.text}</Text>
            <Button title="Cancel deletion" busy={busy} onPress={() => act(() => invoicing.cancelErasure(), 'Could not cancel.')} />
          </>
        ) : confirmErase ? (
          <>
            <Muted>We will tell you on WhatsApp, email and here, and delete after 48 hours. You can cancel any time before. Some records must be kept by law:</Muted>
            {v?.erasure.keep.map((k) => <Muted key={k}>{`• ${k}`}</Muted>)}
            <Button title="Yes, delete my account in 48 hours" busy={busy} onPress={() => act(async () => { await invoicing.requestErasure(); setConfirmErase(false); }, 'Could not schedule deletion.')} />
            <Button title="Keep my account" secondary onPress={() => setConfirmErase(false)} />
          </>
        ) : (
          <Button title="Delete my account" secondary onPress={() => setConfirmErase(true)} />
        )}
      </View>

      {v?.history.length ? (
        <View style={s.card}>
          <Text style={s.head}>My requests</Text>
          {v.history.map((h) => <Muted key={h.id}>{h.line}</Muted>)}
        </View>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  head: { color: colors.text, fontSize: 16, fontWeight: '800' },
  text: { color: colors.text, fontSize: 14 },
});
