import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import { planFooter, planHeadline, usageRows, type PlanSummary } from '../../src/plans/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { ErrorText, Muted, Title } from '../../src/ui/kit';

const TONE = { ok: colors.accent, warn: colors.warn, over: colors.danger } as const;

/** Which plan this workspace is on and how much of this month's limits it has used (US-00.13). */
export default function PlanScreen() {
  const { gigs } = useAuth();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    gigs.plan(workspaceId).then(setPlan).catch((e) => setError(serverMessage(e, 'Could not load the plan.')));
  }, [gigs, workspaceId]));

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Plan and usage</Title>
      <ErrorText>{error}</ErrorText>
      {plan ? (
        <>
          <Text style={s.head}>{planHeadline(plan)}</Text>
          {usageRows(plan).map((r) => (
            <View key={r.label} style={s.card}>
              <Text style={s.label}>{r.label}</Text>
              <Text style={s.value}>{r.value}</Text>
              <View style={s.track}><View style={[s.bar, { width: `${Math.round(r.fill * 100)}%`, backgroundColor: TONE[r.tone] }]} /></View>
              {r.note ? <Muted>{r.note}</Muted> : null}
            </View>
          ))}
          {planFooter(plan).map((l) => <Muted key={l}>{l}</Muted>)}
        </>
      ) : !error ? <Muted>Loading…</Muted> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  head: { color: colors.text, fontSize: 16, fontWeight: '700' },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  label: { color: colors.textMuted, fontSize: 13 },
  value: { color: colors.text, fontSize: 20, fontWeight: '700' },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: 'hidden' },
  bar: { height: 8, borderRadius: 4 },
});
