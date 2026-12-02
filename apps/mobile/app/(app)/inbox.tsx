import { addDays, todayIST } from '@stageledger/domain';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { Gig } from '../../src/calendar/gigs-api';
import { proposalCard, type Proposal } from '../../src/ingest/types';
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
  const { invoicing, gigs } = useAuth();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [upcoming, setUpcoming] = useState<Gig[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [files, wa] = await Promise.all([invoicing.reviewInbox(workspaceId), invoicing.whatsappInbox(workspaceId)]);
      setItems(files);
      setProposals(wa);
    } catch (e) {
      setError(serverMessage(e, 'Could not load the inbox.'));
    }
  }, [invoicing, workspaceId]);

  async function chooseGig(id: string) {
    setChoosing(id);
    try {
      const t = todayIST();
      const all = await gigs.list(t, addDays(t, 120));
      setUpcoming(all.filter((g) => g.workspaceId === workspaceId && g.status !== 'CANCELLED').slice(0, 6));
    } catch {
      setUpcoming([]);
    }
  }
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
      {items && items.length === 0 && proposals.length === 0 ? <Muted>Nothing is waiting for you.</Muted> : null}
      {proposals.length ? <Text style={s.sub}>From WhatsApp</Text> : null}
      {proposals.map((p) => {
        const c = proposalCard(p);
        return (
          <View key={p.id} style={s.card}>
            <Text style={s.sub}>{c.title}</Text>
            {c.lines.map((l, i) => <Muted key={i}>{l}</Muted>)}
            {c.canApprove && p.kind === 'GIG_ENQUIRY' ? <Button title={c.approveLabel} busy={busy} onPress={() => act(() => invoicing.approveEnquiry(workspaceId, p.id), 'Could not add it.')} /> : null}
            {c.canApprove && p.kind === 'TRAVEL' ? (
              choosing === p.id ? (
                <>
                  <Muted>{upcoming.length ? 'Which gig is this for?' : 'No upcoming gigs to add it to.'}</Muted>
                  {upcoming.map((g) => <Button key={g.id} title={`${g.eventDate.slice(8)}/${g.eventDate.slice(5, 7)} · ${g.title}`} secondary busy={busy} onPress={() => act(async () => { await invoicing.approveBooking(workspaceId, p.id, g.id); setChoosing(null); }, 'Could not add it. It may be missing a time or route.')} />)}
                </>
              ) : <Button title={c.approveLabel} busy={busy} onPress={() => void chooseGig(p.id)} />
            ) : null}
            <Button title={c.canApprove ? 'Not for me' : 'Done'} secondary busy={busy} onPress={() => act(() => invoicing.dismissProposal(workspaceId, p.id), 'Could not clear it.')} />
          </View>
        );
      })}
      {items && items.length ? <Text style={s.sub}>Files</Text> : null}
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
