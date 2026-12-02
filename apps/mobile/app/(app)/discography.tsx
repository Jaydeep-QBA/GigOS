import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type DiscographyItem } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { discographyView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** Every co-signed session credit, kept with the person across bands, with a CSV for IPRS or ISAMRA (US-10.03). */
export default function DiscographyScreen() {
  const { invoicing } = useAuth();
  const [items, setItems] = useState<DiscographyItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      invoicing.discography().then(setItems).catch((e) => setError(serverMessage(e, 'Could not load your discography.')));
    }, [invoicing]),
  );

  async function share(get: () => Promise<{ name: string; bytes: Uint8Array }>, type: string) {
    setBusy(true);
    setError(null);
    try {
      const f = await get();
      if (!(await shareBytes(f.name, f.bytes, type))) setError('Sharing is not available on this device.');
    } catch (e) {
      setError(serverMessage(e, 'Could not prepare the file.'));
    } finally {
      setBusy(false);
    }
  }

  const rows = items ? discographyView(items) : [];
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>My discography</Title>
      <Muted>Credits the producer has co-signed. They stay here even if you leave the band.</Muted>
      <ErrorText>{error}</ErrorText>
      {items && rows.length === 0 ? <Muted>Nothing co-signed yet.</Muted> : null}
      {rows.map((r, i) => (
        <View key={r.id} style={s.card}>
          <Text style={s.head}>{r.title}</Text>
          <Muted>{r.sub}</Muted>
          {items?.[i] ? <Button title="Get the signed PDF" secondary busy={busy} onPress={() => share(() => invoicing.creditPdf(items[i]!.sheetId), 'application/pdf')} /> : null}
        </View>
      ))}
      {rows.length ? <Button title="Export CSV for IPRS or ISAMRA" busy={busy} onPress={() => share(() => invoicing.discographyCsv(), 'text/csv')} /> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  head: { color: colors.text, fontSize: 16, fontWeight: '800' },
});
