import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type NoticeState } from '../../src/invoicing/api';
import { noticeView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

/** A short, polite s.43B(h) reminder to a buyer who is past the MSME limit. Read it, edit it, then confirm (US-08.09). */
export default function NoticeScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { invoiceId } = useLocalSearchParams<{ invoiceId: string }>();
  const [state, setState] = useState<NoticeState | null>(null);
  const [channel, setChannel] = useState<'EMAIL' | 'WHATSAPP'>('EMAIL');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const n = await invoicing.notice(invoiceId);
      setState(n);
      setSubject(n.draft?.subject ?? '');
      setBody(n.draft?.body ?? '');
      setChannel(n.channels.email ? 'EMAIL' : 'WHATSAPP');
    } catch (e) {
      setError(serverMessage(e, 'Could not load the notice.'));
    }
  }, [invoicing, invoiceId]);
  useEffect(() => { void load(); }, [load]);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await invoicing.sendNotice(invoiceId, channel === 'EMAIL' ? { channel, subject, body } : { channel });
      setDone('Sent. A copy is saved with a fingerprint in your records.');
      await load();
    } catch (e) {
      setError(serverMessage(e, 'The notice could not be sent.'));
    } finally {
      setBusy(false);
    }
  }

  if (!state) return <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl }}><ErrorText>{error}</ErrorText><Muted>Loading…</Muted></ScrollView>;
  const v = noticeView(state);
  const ready = !v.blocked && !v.needsConsent && !v.wait;
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>Gentle payment reminder</Title>
      <Muted>A courteous note that reminds the buyer of section 43B(h). Nothing is sent until you press Send.</Muted>
      {v.blocked ? <Text style={{ color: colors.warn }}>{v.blocked}</Text> : null}
      {v.needsConsent ? <Text style={{ color: colors.warn }}>Allow messages to your clients first (open the invoice and use the reminders card).</Text> : null}
      {v.wait ? <Text style={{ color: colors.warn }}>{v.wait}</Text> : null}

      {state.draft && !v.blocked ? (
        <>
          {v.channels.length > 1 ? (
            <View style={{ gap: space.sm }}>
              {v.channels.map((c) => <Button key={c.key} title={`${c.label}${channel === c.key ? ' ✓' : ''}`} secondary={channel !== c.key} onPress={() => setChannel(c.key)} />)}
            </View>
          ) : null}
          <Muted>To: {v.channels.find((c) => c.key === channel)?.to}. The invoice goes with it{channel === 'EMAIL' ? ' as an attachment' : ''}.</Muted>
          {channel === 'EMAIL' ? (
            <>
              <Field label="Subject" value={subject} onChangeText={setSubject} />
              <Field label="Message" multiline value={body} onChangeText={setBody} />
            </>
          ) : (
            <View style={s.card}>
              <Muted>WhatsApp uses an approved message, so its wording cannot be changed:</Muted>
              <Text style={s.text}>{state.draft.whatsappText}</Text>
            </View>
          )}
          <ErrorText>{error}</ErrorText>
          {done ? <Text style={{ color: colors.ok }}>{done}</Text> : null}
          <Button title="Send now" onPress={send} busy={busy} disabled={!ready} />
        </>
      ) : <ErrorText>{error}</ErrorText>}

      {v.history.length ? (
        <View style={s.card}>
          <Text style={s.head}>Sent so far</Text>
          {v.history.map((h) => <Text key={h.id} style={{ color: h.tone === 'ok' ? colors.text : colors.danger, fontSize: 13 }}>{h.line}</Text>)}
        </View>
      ) : null}
      <Button title="Back to the invoice" secondary onPress={() => router.back()} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  head: { color: colors.textMuted, fontSize: 12, fontWeight: '800', textTransform: 'uppercase' },
  text: { color: colors.text, fontSize: 14 },
});
