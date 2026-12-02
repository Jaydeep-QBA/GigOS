import { todayIST } from '@stageledger/domain';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type CommissionRole, type CommissionRule } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { ruleLine } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, Chips, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

const ROLES: { value: CommissionRole; label: string }[] = [
  { value: 'BOOKING_AGENT', label: 'Booking agent' },
  { value: 'MANAGER', label: 'Manager' },
  { value: 'COMBINED', label: 'Both' },
];

/** Manager and booking-agent commission rules, and a statement for any date range (US-06.04, 06.05). */
export default function CommissionScreen() {
  const { invoicing } = useAuth();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [rules, setRules] = useState<CommissionRule[]>([]);
  const [payee, setPayee] = useState('');
  const [role, setRole] = useState<CommissionRole>('MANAGER');
  const [pct, setPct] = useState('10');
  const [net, setNet] = useState(false);
  const [from, setFrom] = useState(`${todayIST().slice(0, 4)}-04-01`);
  const [to, setTo] = useState(todayIST());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRules(await invoicing.commissionRules(workspaceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the rules.'));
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
  const statement = (kind: 'csv' | 'pdf') => act(async () => {
    const f = await invoicing.commissionStatement(workspaceId, from, to, kind);
    if (!(await shareBytes(f.name, f.bytes, kind === 'pdf' ? 'application/pdf' : 'text/csv'))) setError('Sharing is not available on this device.');
  }, 'Could not make the statement.');

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Commission</Title>
      <Muted>These apply to every new gig you confirm. A confirmed gig keeps the rules it was confirmed with.</Muted>
      <ErrorText>{error}</ErrorText>
      {rules.map((r) => (
        <View key={r.ruleId} style={s.card}>
          <Text style={s.sub}>{ruleLine(r)}</Text>
          <Button title="Remove" secondary onPress={() => act(() => invoicing.removeCommissionRule(workspaceId, r.ruleId), 'Could not remove it.')} />
        </View>
      ))}
      <View style={s.card}>
        <Text style={s.sub}>Add a rule</Text>
        <Field label="Who gets it" value={payee} onChangeText={setPayee} />
        <Chips options={ROLES} value={role} onChange={(v) => setRole(v as CommissionRole)} />
        <Field label="Rate (%)" keyboardType="numeric" value={pct} onChangeText={setPct} />
        <Chips options={[{ value: 'GROSS', label: 'Of the fee' }, { value: 'NET', label: 'After expenses' }]} value={net ? 'NET' : 'GROSS'} onChange={(v) => setNet(v === 'NET')} />
        <Button title="Add rule" busy={busy} disabled={!payee.trim()}
          onPress={() => act(async () => { await invoicing.addCommissionRule(workspaceId, { payee: payee.trim(), role, bps: Math.round((Number(pct) || 0) * 100), base: net ? 'NET_AFTER_AGREED_EXPENSES' : 'GROSS_FEE' }); setPayee(''); }, 'Could not add the rule.')} />
      </View>
      <View style={s.card}>
        <Text style={s.sub}>Statement</Text>
        <Field label="From (YYYY-MM-DD)" value={from} onChangeText={setFrom} />
        <Field label="To (YYYY-MM-DD)" value={to} onChangeText={setTo} />
        <Button title="Share as PDF" busy={busy} onPress={() => statement('pdf')} />
        <Button title="Share as spreadsheet (CSV)" secondary busy={busy} onPress={() => statement('csv')} />
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
});
