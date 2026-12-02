import { formatINR } from '@stageledger/domain';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type Register, type TaxStatus } from '../../src/invoicing/api';
import { invoiceView, registerLine, thresholdBanner } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** Every invoice and credit note, with totals for the CA, plus the GST registration limit tracker (US-07.02, 07.12). */
export default function InvoicesScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [reg, setReg] = useState<Register | null>(null);
  const [tax, setTax] = useState<TaxStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      invoicing.register(workspaceId).then(setReg).catch((e) => setError(serverMessage(e, 'Could not load invoices.')));
      invoicing.taxStatus(workspaceId).then(setTax).catch(() => undefined);
    }, [invoicing, workspaceId]),
  );

  const banner = tax ? thresholdBanner(tax) : null;
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }}>
      <Title>Invoices</Title>
      {banner ? <Text style={{ color: banner.tone === 'danger' ? colors.danger : colors.warn, fontWeight: '700' }}>{banner.text}</Text> : null}
      <ErrorText>{error}</ErrorText>
      {reg && reg.invoices.length === 0 ? <Muted>No invoices yet. Open a gig on the Day Sheet to create one.</Muted> : null}
      {reg?.invoices.map((i) => {
        const v = invoiceView(i);
        return (
          <Pressable key={i.id} style={s.card} accessibilityRole="button" onPress={() => router.push({ pathname: '/invoice', params: { invoiceId: i.id, workspaceId } })}>
            <View style={s.row}>
              <Text style={s.name}>{registerLine(i)}</Text>
            </View>
            <View style={s.row}>
              <Text style={s.muted}>{v.status}</Text>
              <Text style={s.name}>{i.kind === 'CREDIT_NOTE' ? `− ${formatINR(i.grossPaise)}` : formatINR(i.grossPaise)}</Text>
            </View>
          </Pressable>
        );
      })}
      {reg && reg.invoices.length ? (
        <View style={s.card}>
          <Text style={s.muted}>Totals, net of credit notes</Text>
          <View style={s.row}><Text style={s.muted}>Taxable value</Text><Text style={s.name}>{formatINR(reg.totals.taxablePaise)}</Text></View>
          <View style={s.row}><Text style={s.muted}>GST</Text><Text style={s.name}>{formatINR(reg.totals.cgstPaise + reg.totals.sgstPaise + reg.totals.igstPaise)}</Text></View>
          <View style={s.row}><Text style={s.muted}>Still to receive</Text><Text style={s.name}>{formatINR(reg.totals.outstandingPaise)}</Text></View>
        </View>
      ) : null}
      <Button title="Tax profile" secondary onPress={() => router.push({ pathname: '/tax-profile', params: { workspaceId } })} />
      <Button title="Clients" secondary onPress={() => router.push({ pathname: '/clients', params: { workspaceId } })} />
      <Button title="Records for court" secondary onPress={() => router.push({ pathname: '/evidence', params: { workspaceId } })} />
      <Button title="TDS & 26AS" secondary onPress={() => router.push({ pathname: '/tds', params: { workspaceId } })} />
      <Button title="Online payments to check" secondary onPress={() => router.push({ pathname: '/gateway-events', params: { workspaceId } })} />
      <Button title="GSTR-1 for my CA" secondary onPress={() => router.push({ pathname: '/gstr1', params: { workspaceId } })} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  name: { color: colors.text, fontSize: 14, fontWeight: '700', flexShrink: 1 },
  muted: { color: colors.textMuted, fontSize: 13 },
});
