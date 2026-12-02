import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type Contract, type ContractClauses, type ContractDoc } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { contractView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

const num = (x: string) => (x.trim() === '' ? 0 : Number(x.replace(/[^0-9.]/g, '')) || 0);

/** Make an engagement agreement from the gig, change its values (not its wording), and send it to the client to e-sign (US-09.05). */
export default function ContractScreen() {
  const { invoicing } = useAuth();
  const { gigId, workspaceId } = useLocalSearchParams<{ gigId: string; workspaceId: string }>();
  const [list, setList] = useState<Contract[] | null>(null);
  const [edit, setEdit] = useState<{ id: string; c: ContractClauses } | null>(null);
  const [doc, setDoc] = useState<ContractDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await invoicing.contracts(gigId));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the agreement.'));
    }
  }, [invoicing, gigId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  async function act(fn: () => Promise<unknown>, fallback: string, done?: string) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await fn();
      if (done) setInfo(done);
      await load();
    } catch (e) {
      setError(serverMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  }
  const save = (file: () => Promise<{ name: string; bytes: Uint8Array }>, type: string) => act(async () => { const f = await file(); if (!(await shareBytes(f.name, f.bytes, type))) setError('Sharing is not available on this device.'); }, 'Could not get the file.');

  const current = list?.filter((c) => c.status !== 'CANCELLED').at(-1) ?? null;

  if (edit) {
    const c = edit.c;
    const setTier = (i: number, patch: Partial<{ minDaysBefore: number; feePercent: number }>) => setEdit({ ...edit, c: { ...c, cancellation: c.cancellation.map((t, n) => (n === i ? { ...t, ...patch } : t)) } });
    return (
      <ScrollView contentContainerStyle={s.page}>
        <Title>Agreement values</Title>
        <Muted>You can change the numbers. The legal wording stays as written.</Muted>
        <ErrorText>{error}</ErrorText>
        <Field label="Advance (%)" keyboardType="numeric" value={String(c.advancePercent)} onChangeText={(x) => setEdit({ ...edit, c: { ...c, advancePercent: num(x) } })} />
        <Field label="Balance due after the event (days, 0 = on the day)" keyboardType="numeric" value={String(c.balanceDueDays)} onChangeText={(x) => setEdit({ ...edit, c: { ...c, balanceDueDays: num(x) } })} />
        <Field label="Soundcheck (minutes)" keyboardType="numeric" value={String(c.soundcheckMinutes)} onChangeText={(x) => setEdit({ ...edit, c: { ...c, soundcheckMinutes: num(x) } })} />
        {c.cancellation.map((t, i) => (
          <View key={i} style={s.card}>
            <Text style={s.head}>Cancellation step {i + 1}</Text>
            <Field label="From this many days before the event" keyboardType="numeric" value={String(t.minDaysBefore)} onChangeText={(x) => setTier(i, { minDaysBefore: num(x) })} />
            <Field label="Share of the fee payable (%)" keyboardType="numeric" value={String(t.feePercent)} onChangeText={(x) => setTier(i, { feePercent: num(x) })} />
          </View>
        ))}
        <Button title={c.subPolicy === 'WITH_CONSENT' ? 'A replacement may play, with consent' : 'No replacement allowed'} secondary onPress={() => setEdit({ ...edit, c: { ...c, subPolicy: c.subPolicy === 'WITH_CONSENT' ? 'NOT_ALLOWED' : 'WITH_CONSENT' } })} />
        <Button title={c.recordingForPromotion ? 'Client may record to promote the event' : 'No recording by the client'} secondary onPress={() => setEdit({ ...edit, c: { ...c, recordingForPromotion: !c.recordingForPromotion } })} />
        <Button title={c.forceMajeure ? 'Force majeure clause: on' : 'Force majeure clause: off'} secondary onPress={() => setEdit({ ...edit, c: { ...c, forceMajeure: !c.forceMajeure } })} />
        <Button title={c.safeVenue ? 'Safe venue clause: on' : 'Safe venue clause: off'} secondary onPress={() => setEdit({ ...edit, c: { ...c, safeVenue: !c.safeVenue } })} />
        <Button title="Save" busy={busy} onPress={() => act(async () => { await invoicing.updateContract(edit.id, edit.c); setEdit(null); }, 'Could not save.', 'Saved.')} />
        <Button title="Cancel" secondary onPress={() => setEdit(null)} />
      </ScrollView>
    );
  }

  const v = current ? contractView(current) : null;
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Agreement</Title>
      <ErrorText>{error}</ErrorText>
      {info ? <Text style={{ color: colors.ok }}>{info}</Text> : null}
      {list && !current ? (
        <>
          <Muted>Make an agreement from this gig's fee, timings and client. The client signs on their phone with a code, no account needed.</Muted>
          <Button title="Create the agreement" busy={busy} onPress={() => act(() => invoicing.createContract(gigId), 'Could not create the agreement.')} />
        </>
      ) : null}
      {current && v ? (
        <View style={s.card}>
          <Text style={s.head}>{v.title}</Text>
          <Text style={{ color: v.tone === 'ok' ? colors.ok : v.tone === 'warn' ? colors.warn : colors.textMuted }}>{v.status}</Text>
          <Muted>{v.money}</Muted>
          {v.schedule.map((x) => <Muted key={x}>{`• Cancelling ${x}`}</Muted>)}
          {v.notes.map((x) => <Text key={x} style={{ color: colors.warn }}>{x}</Text>)}
          <Button title="Read the agreement" secondary onPress={() => act(async () => setDoc(await invoicing.contractPreview(current.id)), 'Could not load the text.')} />
          {v.canEdit ? <Button title="Change the values" secondary onPress={() => setEdit({ id: current.id, c: current.clauses })} /> : null}
          {v.canSend ? (
            <>
              <Button title={current.status === 'SENT' ? 'Send the link again on WhatsApp' : 'Send to the client on WhatsApp'} busy={busy} onPress={() => act(() => invoicing.sendContract(current.id, 'WHATSAPP'), 'Could not send.', 'Sent. You will see it here once they sign.')} />
              {current.signerEmail ? <Button title="Send by email instead" secondary busy={busy} onPress={() => act(() => invoicing.sendContract(current.id, 'EMAIL'), 'Could not send.', 'Sent. You will see it here once they sign.')} /> : null}
            </>
          ) : v.canEdit ? <Muted>Add the client's mobile number to send it. They sign with a code sent there.</Muted> : null}
          {current.status === 'SIGNED' ? (
            <>
              <Button title="Download the signed PDF" busy={busy} onPress={() => save(() => invoicing.contractPdf(current.id), 'application/pdf')} />
              <Button title="Download the audit trail" secondary busy={busy} onPress={() => save(() => invoicing.contractAudit(current.id), 'application/json')} />
              {v.advance ? <Button title={v.advance} onPress={() => router.push({ pathname: '/invoice-new', params: { gigId, workspaceId } })} /> : null}
            </>
          ) : null}
          {v.canCancel ? <Button title="Cancel this agreement" secondary busy={busy} onPress={() => act(() => invoicing.cancelContract(current.id), 'Could not cancel.')} /> : null}
          {v.canStartAgain ? <Button title="Start a new agreement" busy={busy} onPress={() => act(async () => { await invoicing.cancelContract(current.id).catch(() => undefined); await invoicing.createContract(gigId, current.clauses); }, 'Could not start again.')} /> : null}
        </View>
      ) : null}
      {doc ? (
        <View style={s.card}>
          <Text style={s.head}>{doc.title}</Text>
          {doc.intro.map((p) => <Muted key={p}>{p}</Muted>)}
          {doc.sections.map((sec) => (
            <View key={sec.heading} style={{ gap: 2 }}>
              <Text style={s.sub}>{sec.heading}</Text>
              {sec.paragraphs.map((p) => <Muted key={p}>{p}</Muted>)}
            </View>
          ))}
          <Muted>{doc.footer}</Muted>
          <Button title="Close" secondary onPress={() => setDoc(null)} />
        </View>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  head: { color: colors.text, fontSize: 16, fontWeight: '800' },
  sub: { color: colors.text, fontSize: 14, fontWeight: '700', marginTop: space.sm },
});
