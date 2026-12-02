import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type GatewayEvent } from '../../src/invoicing/api';
import { gatewayEventsView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { ErrorText, Muted, Title } from '../../src/ui/kit';

/** Online payments the gateway told us about that could not be matched to an invoice, for the artist to sort out. */
export default function GatewayEventsScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [events, setEvents] = useState<GatewayEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEvents((await invoicing.gatewayEvents(workspaceId)).events);
    } catch (e) {
      setError(serverMessage(e, 'Could not load online payments.'));
    }
  }, [invoicing, workspaceId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const v = events ? gatewayEventsView(events) : null;
  const byId = new Map((events ?? []).map((e) => [e.id, e]));
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Online payments to check</Title>
      <ErrorText>{error}</ErrorText>
      {v?.empty ? <Muted>{v.empty}</Muted> : null}
      {v?.rows.map((r) => {
        const e = byId.get(r.id);
        return (
          <Pressable key={r.id} style={s.card} accessibilityRole="button" disabled={!e?.invoiceId} onPress={() => e?.invoiceId && router.push({ pathname: '/invoice', params: { invoiceId: e.invoiceId, workspaceId } })}>
            <Text style={s.text}>{r.line}</Text>
            <Text style={{ color: r.tone === 'warn' ? colors.warn : colors.textMuted, fontSize: 13 }}>{r.why}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.xs },
  text: { color: colors.text, fontSize: 14, fontWeight: '700' },
});
