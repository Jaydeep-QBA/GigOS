import { todayIST } from '@stageledger/domain';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type BandMember, type GigCommission, type GigPayouts, type PayoutLine, type SplitMode } from '../../src/invoicing/api';
import { readPastedPayment } from '../../src/invoicing/upi-paste';
import { gigCommissionLines, payoutRow, runLine, SPLIT_MODES } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, Chips, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

const rupeesToPaise = (x: string) => Math.round((Number(x.replace(/[^0-9.]/g, '')) || 0) * 100);

/** What each bandmate is owed for a gig, paying them by UPI and recording the UTR (US-06.06, 06.07). The app never moves money. */
export default function PayoutsScreen() {
  const { invoicing } = useAuth();
  const { gigId, workspaceId } = useLocalSearchParams<{ gigId: string; workspaceId: string }>();
  const [data, setData] = useState<GigPayouts | null>(null);
  const [mode, setMode] = useState<SplitMode>('EQUAL');
  const [fund, setFund] = useState('0');
  const [members, setMembers] = useState<BandMember[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [utr, setUtr] = useState('');
  const [amount, setAmount] = useState('');
  const [commission, setCommission] = useState<GigCommission | null>(null);
  const [pasted, setPasted] = useState('');
  const [pasteNotes, setPasteNotes] = useState<string[]>([]);
  const [paidOn, setPaidOn] = useState(todayIST());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await invoicing.bandPayouts(gigId);
      setData(d);
      try {
        // Only managers can read the rules; crew just see their own line.
        const [r, m] = await Promise.all([invoicing.bandRule(workspaceId, gigId), invoicing.bandMembers(workspaceId)]);
        setMode(r.mode);
        setFund(String(r.fundBps / 100));
        setMembers(m);
        setCommission(await invoicing.gigCommission(gigId).catch(() => null));
      } catch {
        setMembers([]);
        setCommission(null);
      }
    } catch (e) {
      setError(serverMessage(e, 'Could not load the payouts.'));
    }
  }, [invoicing, gigId, workspaceId]);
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

  const manager = members.length > 0;
  const locked = data?.run != null;
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Band payouts</Title>
      <ErrorText>{error}</ErrorText>
      {data && !data.eligible && data.reason ? <Muted>{data.reason}</Muted> : null}
      {data?.run ? runLine(data.run).map((l) => <Muted key={l}>{l}</Muted>) : null}

      {manager && !locked ? (
        <View style={s.card}>
          <Text style={s.sub}>How this gig is shared</Text>
          <Chips options={SPLIT_MODES} value={mode} onChange={(v) => setMode(v as SplitMode)} />
          {mode !== 'FIXED_FEE' ? <Field label="Band fund (% kept back)" keyboardType="numeric" value={fund} onChangeText={setFund} /> : null}
          <Button title="Save for this gig" secondary busy={busy} onPress={() => act(() => invoicing.saveBandRule(workspaceId, mode, Math.round((Number(fund) || 0) * 100), gigId), 'Could not save.')} />
          {mode === 'PERCENT_AFTER_FUND' ? members.map((m) => (
            <Field key={m.userId} label={`${m.name ?? 'Member'}: share of the rest (%)`} keyboardType="numeric" defaultValue={String(m.shareBps / 100)}
              onEndEditing={(e) => void act(() => invoicing.saveBandMember(workspaceId, m.userId, { shareBps: Math.round((Number(e.nativeEvent.text) || 0) * 100) }), 'Could not save the share.')} />
          )) : null}
        </View>
      ) : null}

      {manager && commission ? (
        <View style={s.card}>
          <Text style={s.sub}>Commission on this gig</Text>
          {gigCommissionLines(commission).map((x) => <Muted key={x}>{x}</Muted>)}
          {commission.stored ? (
            <>
              <Muted>{locked ? 'The band payouts below were already shared out, so a new figure here does not change them.' : 'If an expense was approved late or the fee changed, recalculate to refresh these figures.'}</Muted>
              <Button title="Recalculate commission" secondary busy={busy} onPress={() => act(() => invoicing.recalcCommission(gigId), 'Could not recalculate.')} />
            </>
          ) : null}
        </View>
      ) : null}

      {data?.lines.map((l: PayoutLine) => {
        const row = payoutRow(l);
        return (
          <View key={l.lineId} style={s.card}>
            <Text style={s.sub}>{row.title}</Text>
            {row.lines.map((x) => <Muted key={x}>{x}</Muted>)}
            {manager && l.remainingPaise > 0 ? (
              <>
                {l.upiLink ? <Button title="Pay with UPI" onPress={() => void Linking.openURL(l.upiLink as string)} /> : (
                  <Field label="Their UPI address" autoCapitalize="none" placeholder="name@bank" defaultValue={members.find((m) => m.userId === l.userId)?.upiVpa ?? ''}
                    onEndEditing={(e) => void act(() => invoicing.saveBandMember(workspaceId, l.userId, { upiVpa: e.nativeEvent.text.trim() || null }), 'That does not look like a UPI address.')} />
                )}
                <Button title="I paid this: record the UTR" secondary onPress={() => { setOpen(open === l.lineId ? null : l.lineId); setUtr(''); setAmount(''); setPasted(''); setPasteNotes([]); setPaidOn(todayIST()); }} />
                {open === l.lineId ? (
                  <>
                    <Field label="Paste the payment details (optional)" placeholder="Copy the details from your UPI app or the bank SMS" multiline value={pasted}
                      onChangeText={(v) => {
                        setPasted(v);
                        if (v.trim().length < 10) { setPasteNotes([]); return; }
                        const r = readPastedPayment(v, l.remainingPaise, todayIST());
                        setPasteNotes(r.warnings);
                        if (r.usable) { if (r.utr) setUtr(r.utr); if (r.amountRupees) setAmount(r.amountRupees); setPaidOn(r.paidOn ?? todayIST()); }
                      }} />
                    {pasteNotes.map((n) => <Muted key={n}>{n}</Muted>)}
                    <Field label="UTR from your payment app" autoCapitalize="characters" value={utr} onChangeText={setUtr} />
                    <Field label="Amount paid (leave empty for all that is left)" keyboardType="numeric" value={amount} onChangeText={setAmount} />
                    <Button title="Save payment" busy={busy} disabled={utr.trim().length < 6}
                      onPress={() => act(async () => { await invoicing.payBandLine(l.lineId, { utr: utr.trim(), paidOn, ...(amount ? { amountPaise: rupeesToPaise(amount) } : {}) }); setOpen(null); }, 'Could not record the payment.')} />
                  </>
                ) : null}
              </>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
});
