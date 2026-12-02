import { todayIST } from '@stageledger/domain';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Linking, Pressable, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import type { Conflict, Gig } from '../../src/calendar/gigs-api';
import { conflictIndex, defaultRange, describeConflict, feeLabel, groupByDate, holdLabel, STATUS_LABEL, timeLine, type StatusFilter } from '../../src/calendar/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { dayRangeIST } from '../../src/band/form';
import { offerLine } from '../../src/band/viewmodel';
import { Button, ErrorText, Muted } from '../../src/ui/kit';

const STATUS_COLOR = { CONFIRMED: colors.ok, FIRST_HOLD: colors.warn, SECOND_HOLD: colors.warn, INQUIRY: colors.textMuted, COMPLETED: colors.textMuted, CANCELLED: colors.danger } as const;
const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'HOLDS', label: 'Holds' },
  { value: 'CONFIRMED', label: 'Confirmed' },
];

// Last successful load, so a dropped connection still shows something. Full offline-first (PowerSync) replaces this.
let lastLoad: { gigs: Gig[]; conflicts: Conflict[] } | null = null;

export default function CalendarScreen() {
  const { gigs: api, band } = useAuth();
  const router = useRouter();
  const [gigs, setGigs] = useState<Gig[]>(lastLoad?.gigs ?? []);
  const [conflicts, setConflicts] = useState<Conflict[]>(lastLoad?.conflicts ?? []);
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [hasAgency, setHasAgency] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Confirming into a blocking clash needs a reason (US-03.06 AC-2).
  const [pending, setPending] = useState<{ gig: Gig; conflicts: Conflict[]; reason: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { from, to } = defaultRange(todayIST());
    try {
      const [g, c] = await Promise.all([api.list(from, to), api.conflicts(from, to)]);
      lastLoad = { gigs: g, conflicts: c };
      api.workspaces().then((w) => setHasAgency(w.some((x) => x.type === 'AGENCY'))).catch(() => undefined);
      setGigs(g);
      setConflicts(c);
      setOffline(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK') setOffline(true);
      else setError('Could not load your calendar. Pull down to try again.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useFocusEffect(useCallback(() => void load(), [load]));

  async function setStatus(gig: Gig, to: 'CONFIRMED' | 'FIRST_HOLD', overrideReason?: string) {
    setError(null);
    try {
      await api.setStatus(gig.id, to, overrideReason);
      setPending(null);
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CONFLICT') {
        setPending({ gig, conflicts: ((e.details as { conflicts?: Conflict[] })?.conflicts ?? []), reason: overrideReason ?? '' });
      } else setError(e instanceof ApiError && e.code === 'NETWORK' ? 'No internet connection.' : 'That change could not be saved.');
    }
  }

  const [declined, setDeclined] = useState<Gig | null>(null);

  async function answer(gig: Gig, a: 'ACCEPTED' | 'DECLINED') {
    setError(null);
    try {
      await band.respond(gig.id, a);
      if (a === 'DECLINED') setDeclined(gig); // offer to block the date everywhere (US-03.12 AC-3)
      await load();
    } catch {
      setError('Could not send your answer. Check your connection.');
    }
  }

  async function blockDate(gig: Gig) {
    try {
      const r = dayRangeIST(gig.eventDate);
      await api.addBlackout(r.startsAt, r.endsAt, 'Declined a gig');
    } catch {
      setError('Could not block that date.');
    }
    setDeclined(null);
    await load();
  }

  async function challenge(gig: Gig) {
    try {
      const d = await api.challengeDraft(gig.id);
      // Opens WhatsApp with the message ready to edit and send — nothing is sent automatically.
      await Linking.openURL(`https://wa.me/?text=${encodeURIComponent(d.text)}`);
    } catch {
      setError('Could not prepare the message.');
    }
  }

  const sections = useMemo(() => groupByDate(gigs, filter).map((s) => ({ title: s.label, data: s.gigs })), [gigs, filter]);
  const clashes = useMemo(() => conflictIndex(conflicts), [conflicts]);
  const byId = useMemo(() => new Map(gigs.map((g) => [g.id, g])), [gigs]);
  const now = new Date();

  return (
    <View style={{ flex: 1 }}>
      <View style={s.top}>
        <View style={s.filters}>
          {FILTERS.map((f) => (
            <Pressable key={f.value} onPress={() => setFilter(f.value)} accessibilityRole="button" accessibilityState={{ selected: filter === f.value }} style={[s.pill, filter === f.value && s.pillOn]}>
              <Text style={s.pillText}>{f.label}</Text>
            </Pressable>
          ))}
        </View>
        <Pressable onPress={() => router.push('/add-gig')} accessibilityRole="button" style={s.add}>
          <Text style={s.addText}>+ Add gig</Text>
        </Pressable>
        <Pressable onPress={() => router.push('/insights')} accessibilityRole="button" style={s.add}>
          <Text style={s.addText}>At a glance</Text>
        </Pressable>
        {hasAgency ? (
          <Pressable onPress={() => router.push('/agency')} accessibilityRole="button" style={s.add}>
            <Text style={s.addText}>Agency</Text>
          </Pressable>
        ) : null}
      </View>

      {offline ? <Text style={s.offline}>Offline — showing your last loaded calendar</Text> : null}
      {conflicts.length > 0 ? (
        <View style={s.banner} accessibilityRole="alert">
          <Text style={s.bannerTitle}>{conflicts.length === 1 ? '1 scheduling clash' : `${conflicts.length} scheduling clashes`}</Text>
          {conflicts.slice(0, 3).map((c, i) => (
            <Text key={i} style={s.bannerText}>
              {describeConflict(c)}
            </Text>
          ))}
        </View>
      ) : null}
      <ErrorText>{error}</ErrorText>

      <SectionList
        sections={sections}
        keyExtractor={(g) => g.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={colors.accent} />}
        contentContainerStyle={{ padding: space.lg, gap: space.sm }}
        ListEmptyComponent={!loading ? <Muted>No gigs yet. Tap “+ Add gig”, or forward a message to the StageLedger WhatsApp number.</Muted> : null}
        renderSectionHeader={({ section }) => <Text style={s.day}>{section.title}</Text>}
        renderItem={({ item: g }) => {
          const hold = holdLabel(g, now);
          const fee = feeLabel(g);
          const behind = g.behindGigId ? byId.get(g.behindGigId) : undefined;
          const clash = clashes.get(g.id);
          return (
            <View style={[s.card, clash && { borderColor: colors.danger }]}>
              <View style={s.row}>
                <Text style={s.title}>{g.title}</Text>
                <Text style={[s.chip, { color: STATUS_COLOR[g.status] }]}>{STATUS_LABEL[g.status]}</Text>
              </View>
              <Muted>
                {[g.workspaceName, g.cityIata, g.venueName].filter(Boolean).join(' · ')}
              </Muted>
              {timeLine(g) ? <Muted>{timeLine(g)}</Muted> : null}
              {hold ? <Text style={s.hold}>{hold}</Text> : null}
              {behind ? <Muted>Behind “{behind.title}”</Muted> : null}
              {clash ? <Text style={s.clash}>Clash — {clash[0]}</Text> : null}
              {fee ? <Text style={s.fee}>{fee}</Text> : null}
              {offerLine(g.myOffer, g.myPayoutPaise) ? <Text style={s.offer}>{offerLine(g.myOffer, g.myPayoutPaise)}</Text> : null}
              {g.myOffer === 'PENDING' ? (
                <View style={s.answerRow}>
                  <View style={{ flex: 1 }}><Button title="Accept" onPress={() => answer(g, 'ACCEPTED')} /></View>
                  <View style={{ flex: 1 }}><Button title="Decline" onPress={() => answer(g, 'DECLINED')} secondary /></View>
                </View>
              ) : null}
              {g.status === 'CONFIRMED' ? <Button title="Open Day Sheet" onPress={() => router.push({ pathname: '/daysheet', params: { gigId: g.id } })} secondary /> : null}
              {g.status === 'SECOND_HOLD' ? <Button title="Challenge 1st hold" onPress={() => challenge(g)} secondary /> : null}
              {g.status === 'FIRST_HOLD' || g.status === 'SECOND_HOLD' || g.status === 'INQUIRY' ? (
                <Button title="Confirm" onPress={() => setStatus(g, 'CONFIRMED')} />
              ) : null}
            </View>
          );
        }}
      />

      {declined ? (
        <View style={s.sheet}>
          <Text style={s.bannerTitle}>You declined “{declined.title}”</Text>
          <Text style={s.bannerText}>Block {declined.eventDate} across all your bands so you are not offered other gigs that day?</Text>
          <Button title="Block this date" onPress={() => blockDate(declined)} />
          <Button title="No thanks" onPress={() => setDeclined(null)} secondary />
        </View>
      ) : null}

      {pending ? (
        <View style={s.sheet}>
          <Text style={s.bannerTitle}>This clashes with another commitment</Text>
          {pending.conflicts.map((c, i) => (
            <Text key={i} style={s.bannerText}>
              {describeConflict(c)}
            </Text>
          ))}
          <TextInput
            value={pending.reason}
            onChangeText={(reason) => setPending({ ...pending, reason })}
            placeholder="Why confirm anyway? (e.g. a sub covers the other gig)"
            placeholderTextColor={colors.textMuted}
            style={s.input}
            accessibilityLabel="Reason for confirming despite the clash"
          />
          <Button title="Confirm anyway" onPress={() => setStatus(pending.gig, 'CONFIRMED', pending.reason.trim())} disabled={!pending.reason.trim()} />
          <Button title="Cancel" onPress={() => setPending(null)} secondary />
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space.lg, paddingBottom: 0 },
  filters: { flexDirection: 'row', gap: space.sm },
  pill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.surface },
  pillOn: { backgroundColor: colors.accent },
  pillText: { color: colors.text, fontWeight: '700', fontSize: 13 },
  add: { backgroundColor: colors.accent, paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.md },
  addText: { color: colors.text, fontWeight: '800' },
  offline: { backgroundColor: colors.surfaceElevated, color: colors.warn, textAlign: 'center', padding: space.sm, marginTop: space.sm, fontSize: 12 },
  banner: { backgroundColor: '#3A1620', borderColor: colors.danger, borderWidth: 1, margin: space.lg, marginBottom: 0, padding: space.md, borderRadius: radius.md, gap: 4 },
  bannerTitle: { color: colors.danger, fontWeight: '800' },
  bannerText: { color: colors.text, fontSize: 13 },
  day: { color: colors.textMuted, fontWeight: '800', fontSize: 12, letterSpacing: 0.6, textTransform: 'uppercase', marginTop: space.md },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.xs },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.sm },
  title: { color: colors.text, fontSize: 17, fontWeight: '700', flex: 1 },
  chip: { fontWeight: '800', fontSize: 12 },
  hold: { color: colors.warn, fontWeight: '700', fontSize: 13 },
  clash: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  fee: { color: colors.text, fontWeight: '800', fontSize: 16 },
  offer: { color: colors.accent, fontWeight: '700', fontSize: 13 },
  answerRow: { flexDirection: 'row', gap: space.sm },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.surfaceElevated, borderTopColor: colors.danger, borderTopWidth: 2, padding: space.lg, gap: space.sm },
  input: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, color: colors.text, padding: space.md, fontSize: 15 },
});
