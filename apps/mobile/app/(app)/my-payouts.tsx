import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type MyPayout } from '../../src/invoicing/api';
import { myPayoutRow } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { ErrorText, Muted, Title } from '../../src/ui/kit';

/** What I am owed by bands I play with, and the UTR of each payment (US-06.06 AC-4, US-06.07 AC-3). */
export default function MyPayoutsScreen() {
  const { invoicing } = useAuth();
  const [list, setList] = useState<MyPayout[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    invoicing.myBandPayouts().then(setList).catch((e) => setError(serverMessage(e, 'Could not load your payouts.')));
  }, [invoicing]));
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>What I am owed</Title>
      <ErrorText>{error}</ErrorText>
      {list && !list.length ? <Muted>Nothing yet. Amounts show here once the client has paid for a gig you played.</Muted> : null}
      {list?.map((p) => {
        const r = myPayoutRow(p);
        return (
          <View key={p.lineId} style={s.card}>
            <Text style={s.sub}>{r.title}</Text>
            {r.lines.map((l) => <Muted key={l}>{l}</Muted>)}
          </View>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.xs },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
});
