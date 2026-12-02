import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { InboxItem } from '../../src/advance/types';
import { inboxRow } from '../../src/advance/viewmodel';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** Files that arrive from outside wait here until you approve them: nothing reaches a Day Sheet unchecked (NFR-06). */
export default function InboxScreen() {
  const { invoicing } = useAuth();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await invoicing.reviewInbox(workspaceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the inbox.'));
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

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Review inbox</Title>
      <ErrorText>{error}</ErrorText>
      {items && items.length === 0 ? <Muted>Nothing is waiting for you.</Muted> : null}
      {items?.map((i) => {
        const r = inboxRow(i);
        return (
          <View key={i.artifactId} style={s.card}>
            <Text style={s.sub}>{r.title}</Text>
            <Muted>{r.sub}</Muted>
            <Button title="Open" secondary busy={busy} onPress={() => act(async () => { const f = await invoicing.inboxFile(workspaceId, i.artifactId); if (!(await shareBytes(i.name || f.name, f.bytes, i.contentType ?? 'application/octet-stream'))) setError('Sharing is not available on this device.'); }, 'Could not open the file.')} />
            <Button title="Approve" busy={busy} onPress={() => act(() => invoicing.decideInbox(workspaceId, i.artifactId, 'APPROVED'), 'Could not approve it.')} />
            <Button title="Archive" secondary busy={busy} onPress={() => act(() => invoicing.decideInbox(workspaceId, i.artifactId, 'ARCHIVED'), 'Could not archive it.')} />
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
