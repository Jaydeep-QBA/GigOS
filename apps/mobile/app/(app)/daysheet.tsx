import { todayIST } from '@stageledger/domain';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Linking, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../../src/auth/api';
import { syncQueue } from '../../src/sync/store';
import { useAuth } from '../../src/auth/AuthProvider';
import { shareBytes } from '../../src/invoicing/share';
import type { DaySheet, Gig } from '../../src/calendar/gigs-api';
import { defaultRange } from '../../src/calendar/viewmodel';
import { ackSummary, crewRows, curfewView, describeChange, feeText, rows, subtitle, upcomingConfirmed } from '../../src/daysheet/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { BaggageSection, ExpensesSection, PnlSection, TravelSection } from '../../src/finance/sections';
import { Button, ErrorText, Muted } from '../../src/ui/kit';
import { inputLine, riderSummary } from '../../src/advance/viewmodel';

const KIND_COLOR = { TRAVEL: colors.accent, LOGISTICS: colors.textMuted, SHOW: colors.ok, CURFEW: colors.danger } as const;

// Last sheet per gig, so a Day Sheet already opened stays readable with no signal. Full offline sync (PowerSync) replaces this.
const cache = new Map<string, DaySheet>();

export default function DaySheetScreen() {
  const { gigs: api, invoicing } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ gigId?: string }>();
  const [choices, setChoices] = useState<Gig[]>([]);
  const [gigId, setGigId] = useState<string | undefined>(params.gigId);
  const [sheet, setSheet] = useState<DaySheet | null>(gigId ? (cache.get(gigId) ?? null) : null);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acking, setAcking] = useState(false);
  const [reload, setReload] = useState(0); // bumped when an expense or travel change should refresh the sections below

  const load = useCallback(
    async (wanted?: string) => {
      setLoading(true);
      setError(null);
      try {
        const { from, to } = defaultRange(todayIST());
        const upcoming = upcomingConfirmed(await api.list(from, to), todayIST());
        setChoices(upcoming);
        const id = wanted ?? upcoming[0]?.id;
        setGigId(id);
        if (id) {
          const s = await api.daySheet(id);
          cache.set(id, s);
          setSheet(s);
        } else setSheet(null);
        setOffline(false);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'NETWORK') {
          setOffline(true);
          const cached = wanted ?? gigId ? cache.get((wanted ?? gigId) as string) : undefined;
          if (cached) setSheet(cached);
        } else setError('Could not load the Day Sheet. Pull down to try again.');
      } finally {
        setLoading(false);
      }
    },
    [api, gigId],
  );

  useFocusEffect(useCallback(() => void load(params.gigId ?? gigId), [params.gigId])); // eslint-disable-line react-hooks/exhaustive-deps

  async function acknowledge() {
    if (!sheet) return;
    setAcking(true);
    try {
      await api.acknowledge(sheet.gig.id);
      await load(sheet.gig.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK') {
        // Acknowledging twice is one acknowledgement, so it is safe to queue and send later.
        await syncQueue.enqueue({ kind: 'ACK', gigId: sheet.gig.id }, sheet.gig.title);
        setError('Saved on this phone. We will record that you have seen this when you are back online.');
      } else {
        setError('Could not record that. Please try again.');
      }
    } finally {
      setAcking(false);
    }
  }

  const list = useMemo(() => (sheet ? rows(sheet) : []), [sheet]);
  const curfew = sheet ? curfewView(sheet) : null;
  const acks = sheet?.crew && sheet.crew.length ? ackSummary(sheet.crew) : null;
  const hasChanges = !!sheet && sheet.changes.length > 0;

  return (
    <ScrollView contentContainerStyle={s.container} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => load(gigId)} tintColor={colors.accent} />}>
      {choices.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
          {choices.map((g) => (
            <Pressable key={g.id} onPress={() => load(g.id)} accessibilityRole="button" accessibilityState={{ selected: g.id === gigId }} style={[s.pill, g.id === gigId && s.pillOn]}>
              <Text style={s.pillText}>
                {g.eventDate.slice(8)}/{g.eventDate.slice(5, 7)} · {g.title}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {offline ? <Text style={s.offline}>Offline — showing the last Day Sheet you opened</Text> : null}
      <ErrorText>{error}</ErrorText>

      {!sheet ? (
        <Muted>{loading ? 'Loading…' : 'No upcoming confirmed gigs. Confirm a gig on the Calendar and its Day Sheet appears here.'}</Muted>
      ) : (
        <>
          <Text style={s.title}>{sheet.gig.title}</Text>
          <Text style={s.subtitle}>{subtitle(sheet.gig)}</Text>
          {sheet.gig.status === 'CANCELLED' ? <Text style={s.cancelled}>This gig has been cancelled</Text> : null}
          {feeText(sheet.gig) ? <Muted>Fee {feeText(sheet.gig)}</Muted> : null}

          {sheet.pending.length > 0 ? (
            <View style={s.diff} accessibilityRole="alert">
              <Text style={s.diffTitle}>Changed since you last checked</Text>
              {sheet.pending.map((p) => (
                <Text key={p.field} style={s.diffText}>
                  {describeChange(p)}
                </Text>
              ))}
              <Button title="Acknowledge" onPress={acknowledge} busy={acking} />
            </View>
          ) : hasChanges ? (
            <Text style={s.ok}>✓ You have acknowledged the latest changes</Text>
          ) : null}

          {acks ? (
            <View style={s.card}>
              <Text style={s.label}>Crew acknowledgements</Text>
              <Text style={[s.big, acks.waiting.length ? { color: colors.warn } : { color: colors.ok }]}>{acks.label}</Text>
              {sheet.crew && hasChanges
                ? crewRows(sheet.crew).map((c) => (
                    <View key={c.name + c.role} style={s.crewRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={s.value}>
                          {c.name} <Text style={s.role}>{c.role}</Text>
                        </Text>
                        <Muted>{c.alerts}</Muted>
                      </View>
                      <Text style={[s.state, c.state === 'ACKNOWLEDGED' ? { color: colors.ok } : c.state === 'CALL' ? { color: colors.danger } : { color: colors.warn }]}>{c.stateLabel}</Text>
                    </View>
                  ))
                : null}
            </View>
          ) : null}

          {curfew?.time ? (
            <View style={[s.card, curfew.warning && { borderColor: colors.danger }]}>
              <Text style={s.label}>Curfew meter</Text>
              <Text style={s.big}>{curfew.time}</Text>
              <Muted>
                {[curfew.window ? `Set window ${curfew.window}` : null, curfew.wrapUp ? `wrap-up cue ${curfew.wrapUp}` : null].filter(Boolean).join(' · ')}
              </Muted>
              {curfew.warning ? <Text style={s.cancelled}>{curfew.warning}</Text> : null}
            </View>
          ) : null}

          {sheet.gig.pocName || sheet.gig.pocPhone ? (
            <Pressable style={s.card} disabled={!sheet.gig.pocPhone} onPress={() => Linking.openURL(`tel:${sheet.gig.pocPhone}`)} accessibilityRole="button">
              <Text style={s.label}>On-site contact{sheet.gig.pocPhone ? ' · tap to call' : ''}</Text>
              <Text style={s.value}>{sheet.gig.pocName ?? sheet.gig.pocPhone}</Text>
            </Pressable>
          ) : null}

          <View style={s.card}>
            <Text style={s.label}>Timeline (IST)</Text>
            {list.length === 0 ? <Muted>No times set yet.</Muted> : null}
            {list.map((r, i) => (
              <View key={i} style={s.row}>
                <Text style={[s.time, { color: KIND_COLOR[r.kind] }]}>{r.time}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={s.value}>
                    {r.label}
                    {r.was ? <Text style={s.changed}>  CHANGED</Text> : null}
                  </Text>
                  {r.detail ? <Muted>{r.detail}</Muted> : null}
                  {r.was ? <Muted>was {r.was}</Muted> : null}
                </View>
              </View>
            ))}
          </View>

          {sheet.gig.dressCode || sheet.gig.hospitalityNotes ? (
            <View style={s.card}>
              {sheet.gig.dressCode ? (
                <>
                  <Text style={s.label}>Dress code</Text>
                  <Text style={s.value}>{sheet.gig.dressCode}</Text>
                </>
              ) : null}
              {sheet.gig.hospitalityNotes ? (
                <>
                  <Text style={[s.label, { marginTop: space.sm }]}>Hospitality</Text>
                  <Text style={s.value}>{sheet.gig.hospitalityNotes}</Text>
                </>
              ) : null}
            </View>
          ) : null}

          {sheet.rider ? (
            <View style={s.card}>
              <Text style={s.label}>Tech rider</Text>
              {riderSummary(sheet.rider).map((l) => <Muted key={l}>{l}</Muted>)}
              {sheet.rider.inputList.map((c) => <Text key={c.channel} style={s.value}>{inputLine(c)}</Text>)}
              {sheet.rider.requirements.map((q) => <Muted key={q}>Venue provides: {q}</Muted>)}
              {sheet.rider.hasPdf ? <Button title="Open rider PDF" secondary onPress={() => void (async () => { try { const f = await invoicing.gigRiderFile(sheet.gig.id, 'pdf'); if (!(await shareBytes(f.name, f.bytes, 'application/pdf'))) setError('Sharing is not available on this device.'); } catch { setError('Could not open the rider. It needs a connection.'); } })()} /> : null}
              {sheet.rider.hasPlot ? <Button title="Open stage plot" secondary onPress={() => void (async () => { try { const f = await invoicing.gigRiderFile(sheet.gig.id, 'plot'); if (!(await shareBytes(f.name, f.bytes, 'image/png'))) setError('Sharing is not available on this device.'); } catch { setError('Could not open the stage plot. It needs a connection.'); } })()} /> : null}
            </View>
          ) : null}

          <TravelSection sheet={sheet} onChanged={() => { setReload((n) => n + 1); void load(sheet.gig.id); }} />
          <BaggageSection gigId={sheet.gig.id} reloadKey={reload} />
          <ExpensesSection sheet={sheet} reloadKey={reload} onChanged={() => setReload((n) => n + 1)} />
          {sheet.canManage ? <PnlSection gigId={sheet.gig.id} reloadKey={reload} /> : null}

          {sheet.canManage && sheet.gig.workspaceType !== 'SOLO' ? <Button title="Manage lineup" onPress={() => router.push({ pathname: '/lineup', params: { gigId: sheet.gig.id, workspaceId: sheet.gig.workspaceId } })} secondary /> : null}
          {sheet.canManage ? <Button title="Create invoice" onPress={() => router.push({ pathname: '/invoice-new', params: { gigId: sheet.gig.id, workspaceId: sheet.gig.workspaceId } })} /> : null}
          <Button title="Share Day Sheet (PDF)" secondary onPress={() => void (async () => {
            try {
              const f = await invoicing.daySheetPdf(sheet.gig.id);
              if (!(await shareBytes(f.name, f.bytes, 'application/pdf'))) setError('Sharing is not available on this device.');
            } catch {
              setError('Could not make the PDF. Try again when you are online.');
            }
          })()} />
          <Button title="Band payouts" onPress={() => router.push({ pathname: '/payouts', params: { gigId: sheet.gig.id, workspaceId: sheet.gig.workspaceId } })} secondary />
          {sheet.canManage ? <Button title="Commission rules" onPress={() => router.push({ pathname: '/commission', params: { workspaceId: sheet.gig.workspaceId } })} secondary /> : null}
          <Button title="Stage view: delays and countdown" onPress={() => router.push({ pathname: '/stage', params: { gigId: sheet.gig.id } })} secondary />
          <Button title="Safe gig: emergency, location, private log" onPress={() => router.push({ pathname: '/safety', params: { gigId: sheet.gig.id, gigTitle: sheet.gig.title, venue: sheet.gig.venueName ?? '' } })} secondary />
          {sheet.canManage ? <Button title="Find a sub" onPress={() => router.push({ pathname: '/subs', params: { gigId: sheet.gig.id, workspaceId: sheet.gig.workspaceId } })} secondary /> : null}
          {sheet.canManage ? <Button title="Show advance (promoter link)" onPress={() => router.push({ pathname: '/advance', params: { gigId: sheet.gig.id, workspaceId: sheet.gig.workspaceId } })} secondary /> : null}
          {sheet.canManage ? <Button title="Agreement (contract)" onPress={() => router.push({ pathname: '/contract', params: { gigId: sheet.gig.id, workspaceId: sheet.gig.workspaceId } })} secondary /> : null}
          {sheet.canManage && sheet.gig.category === 'STUDIO_SESSION' ? <Button title="Session credits" onPress={() => router.push({ pathname: '/credits', params: { gigId: sheet.gig.id } })} secondary /> : null}
          {sheet.canManage ? <Button title="Invoices & tax profile" onPress={() => router.push({ pathname: '/invoices', params: { workspaceId: sheet.gig.workspaceId } })} secondary /> : null}
          {sheet.canManage ? <Button title="Edit times & details" onPress={() => router.push({ pathname: '/edit-times', params: { gigId: sheet.gig.id } })} secondary /> : null}
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  container: { padding: space.lg, gap: space.md },
  pill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.surface },
  pillOn: { backgroundColor: colors.accent },
  pillText: { color: colors.text, fontWeight: '700', fontSize: 13 },
  offline: { backgroundColor: colors.surfaceElevated, color: colors.warn, textAlign: 'center', padding: space.sm, fontSize: 12 },
  title: { color: colors.text, fontSize: 24, fontWeight: '800' },
  subtitle: { color: colors.textMuted, fontSize: 14 },
  cancelled: { color: colors.danger, fontWeight: '800', fontSize: 14 },
  ok: { color: colors.ok, fontSize: 12 },
  diff: { backgroundColor: '#3A2E0B', borderColor: colors.warn, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  diffTitle: { color: colors.warn, fontWeight: '800' },
  diffText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.xs },
  label: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  big: { color: colors.text, fontSize: 28, fontWeight: '800' },
  value: { color: colors.text, fontSize: 16, fontWeight: '600' },
  row: { flexDirection: 'row', gap: space.md, paddingVertical: space.sm },
  time: { width: 56, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  changed: { color: colors.warn, fontSize: 11, fontWeight: '800' },
  crewRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
  role: { color: colors.textMuted, fontSize: 12, fontWeight: '500' },
  state: { fontWeight: '800', fontSize: 13 },
});
