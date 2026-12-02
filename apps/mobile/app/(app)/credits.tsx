import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type CreditLine, type CreditSheet, type CreditSheetInput } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { creditSheetView, RIGHTS_LABEL } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

const blankLine = (): Omit<CreditLine, 'id'> => ({ musicianUserId: null, legalName: '', stageName: '', role: '', ipiId: '', iprsId: '', isamraId: '', rightsType: 'WORK_FOR_HIRE', publishingPct: null, feePaise: 0 });
const toInput = (s: CreditSheet): CreditSheetInput & { id: string } => ({
  id: s.id, trackTitle: s.trackTitle, composer: s.composer ?? '', producerName: s.producerName ?? '', producerPhone: s.producerPhone ?? '', producerEmail: s.producerEmail ?? '', label: s.label ?? '', studio: s.studio ?? '',
  lines: s.lines.map(({ id: _id, ...l }) => l),
});

/** Studio session credit sheets: fill them in, ask the producer to co-sign, and keep the signed PDF (US-10.01, 10.02). */
export default function CreditsScreen() {
  const { invoicing } = useAuth();
  const { gigId } = useLocalSearchParams<{ gigId: string }>();
  const [sheets, setSheets] = useState<CreditSheet[] | null>(null);
  const [edit, setEdit] = useState<(CreditSheetInput & { id: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSheets(await invoicing.creditSheets(gigId));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the credit sheets.'));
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

  const setLine = (i: number, patch: Partial<Omit<CreditLine, 'id'>>) => edit && setEdit({ ...edit, lines: edit.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) });

  if (edit) {
    const { id, ...body } = edit;
    return (
      <ScrollView contentContainerStyle={s.page}>
        <Title>Edit credit sheet</Title>
        <ErrorText>{error}</ErrorText>
        <Field label="Track title" value={edit.trackTitle} onChangeText={(x) => setEdit({ ...edit, trackTitle: x })} />
        <Field label="Composer" value={edit.composer ?? ''} onChangeText={(x) => setEdit({ ...edit, composer: x })} />
        <Field label="Studio" value={edit.studio ?? ''} onChangeText={(x) => setEdit({ ...edit, studio: x })} />
        <Field label="Label" value={edit.label ?? ''} onChangeText={(x) => setEdit({ ...edit, label: x })} />
        <Field label="Producer's name" value={edit.producerName ?? ''} onChangeText={(x) => setEdit({ ...edit, producerName: x })} />
        <Field label="Producer's mobile number" keyboardType="phone-pad" value={edit.producerPhone ?? ''} onChangeText={(x) => setEdit({ ...edit, producerPhone: x })} />
        <Field label="Producer's email (optional)" keyboardType="email-address" value={edit.producerEmail ?? ''} onChangeText={(x) => setEdit({ ...edit, producerEmail: x })} />
        {edit.lines.map((l, i) => (
          <View key={i} style={s.card}>
            <Text style={s.head}>Musician {i + 1}</Text>
            <Field label="Legal name" value={l.legalName} onChangeText={(x) => setLine(i, { legalName: x })} />
            <Field label="Stage name" value={l.stageName} onChangeText={(x) => setLine(i, { stageName: x })} />
            <Field label="Role (instrument or vocal)" value={l.role} onChangeText={(x) => setLine(i, { role: x })} />
            <Field label="IPRS ID" value={l.iprsId} onChangeText={(x) => setLine(i, { iprsId: x })} />
            <Field label="ISAMRA ID" value={l.isamraId} onChangeText={(x) => setLine(i, { isamraId: x })} />
            <Field label="IPI number" value={l.ipiId} onChangeText={(x) => setLine(i, { ipiId: x })} />
            <Field label="Session fee (₹)" keyboardType="numeric" value={l.feePaise ? String(l.feePaise / 100) : ''} onChangeText={(x) => setLine(i, { feePaise: Math.round((Number(x.replace(/[^0-9.]/g, '')) || 0) * 100) })} />
            <Button
              title={RIGHTS_LABEL[l.rightsType]}
              secondary
              onPress={() => setLine(i, l.rightsType === 'WORK_FOR_HIRE' ? { rightsType: 'PERFORMER_ROYALTY_RETAINED' } : { rightsType: 'WORK_FOR_HIRE', publishingPct: null })}
            />
            {l.rightsType === 'PERFORMER_ROYALTY_RETAINED' ? (
              <Field label="Publishing share % (optional)" keyboardType="numeric" value={l.publishingPct ? String(l.publishingPct) : ''} onChangeText={(x) => setLine(i, { publishingPct: x ? Number(x) || null : null })} />
            ) : null}
            <Button title="Remove this musician" secondary onPress={() => setEdit({ ...edit, lines: edit.lines.filter((_, n) => n !== i) })} />
          </View>
        ))}
        <Button title="Add a musician" secondary onPress={() => setEdit({ ...edit, lines: [...edit.lines, blankLine()] })} />
        <Button title="Save" busy={busy} onPress={() => act(async () => { if (id) await invoicing.saveCreditSheet(id, body); else await invoicing.addCreditTrack(gigId, body); setEdit(null); }, 'Could not save the sheet.', 'Saved.')} />
        <Button title="Cancel" secondary onPress={() => setEdit(null)} />
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Session credits</Title>
      <Muted>Lock the credits at the session. The producer co-signs with a code on their phone, no account needed.</Muted>
      <ErrorText>{error}</ErrorText>
      {info ? <Text style={{ color: colors.ok }}>{info}</Text> : null}
      {sheets && sheets.length === 0 ? <Muted>Credit sheets are made for studio sessions only.</Muted> : null}
      {sheets?.filter((x) => x.status !== 'SUPERSEDED').map((sh) => {
        const v = creditSheetView(sh);
        return (
          <View key={sh.id} style={s.card}>
            <Text style={s.head}>{v.title}</Text>
            <Text style={{ color: v.tone === 'ok' ? colors.ok : v.tone === 'warn' ? colors.warn : colors.textMuted }}>{v.status}</Text>
            {v.note ? <Muted>{v.note}</Muted> : null}
            {v.people.map((p) => <Muted key={p}>{`• ${p}`}</Muted>)}
            {v.canEdit ? <Button title="Edit sheet" secondary onPress={() => setEdit(toInput(sh))} /> : null}
            {v.canAsk ? (
              <>
                <Button title="Ask the producer on WhatsApp" busy={busy} onPress={() => act(() => invoicing.requestCosign(sh.id, 'WHATSAPP'), 'Could not send the request.', 'Sent. You will see it here once they sign.')} />
                {sh.producerEmail ? <Button title="Ask the producer by email" secondary busy={busy} onPress={() => act(() => invoicing.requestCosign(sh.id, 'EMAIL'), 'Could not send the request.', 'Sent. You will see it here once they sign.')} /> : null}
              </>
            ) : v.canEdit && v.missing.length ? <Muted>{`To ask for a co-sign, add ${v.missing.join(', ')}.`}</Muted> : null}
            {sh.status === 'AWAITING_PRODUCER' ? <Muted>The sheet is locked while it is with the producer.</Muted> : null}
            {sh.status === 'CO_SIGNED' ? (
              <>
                <Button title="Download the signed PDF" busy={busy} onPress={() => act(async () => { const f = await invoicing.creditPdf(sh.id); if (!(await shareBytes(f.name, f.bytes, 'application/pdf'))) setError('Sharing is not available on this device.'); }, 'Could not get the PDF.')} />
                <Button title="Change something (new version)" secondary busy={busy} onPress={() => act(async () => { setEdit(toInput(await invoicing.newCreditVersion(sh.id))); }, 'Could not start a new version.')} />
              </>
            ) : null}
          </View>
        );
      })}
      {sheets?.length ? <Button title="Add another track" secondary onPress={() => setEdit({ id: '', trackTitle: '', lines: [blankLine()] })} /> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  head: { color: colors.text, fontSize: 16, fontWeight: '800' },
});
