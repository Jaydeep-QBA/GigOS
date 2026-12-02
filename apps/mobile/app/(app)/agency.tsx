import { formatDateIN, todayIST } from '@stageledger/domain';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { istInstant, parseSlots, parseStops } from '../../src/agency/form';
import type { Act, AgencyReport, Festival, FestivalView, Roster, RouteCheck, Tour, TourSummary } from '../../src/agency/types';
import { festivalLines, reportRow, reportTotals, rosterRow, routeLines, tourRow } from '../../src/agency/viewmodel';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { colors, radius, space } from '../../src/theme';
import { Button, Chips, ErrorText, Field, Muted, Segmented, Title } from '../../src/ui/kit';

type Tab = 'roster' | 'tours' | 'festivals' | 'report';
const TABS: { value: Tab; label: string }[] = [
  { value: 'roster', label: 'Roster' },
  { value: 'tours', label: 'Tours' },
  { value: 'festivals', label: 'Festivals' },
  { value: 'report', label: 'Report' },
];
const plus = (days: number) => new Date(Date.parse(todayIST()) + days * 86_400_000).toISOString().slice(0, 10);

/** Roster, tour routing, festival curfews and the agency report for an agency workspace (US-11.07). */
export default function AgencyScreen() {
  const { invoicing, gigs } = useAuth();
  const [ws, setWs] = useState<string | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>('roster');
  const [acts, setActs] = useState<Act[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [newAct, setNewAct] = useState('');
  const [from, setFrom] = useState(todayIST());
  const [to, setTo] = useState(plus(60));
  const [on, setOn] = useState('');
  const [roster, setRoster] = useState<Roster | null>(null);

  const [tourAct, setTourAct] = useState<string>('');
  const [tourName, setTourName] = useState('');
  const [stopsText, setStopsText] = useState('');
  const [routeCheck, setRouteCheck] = useState<RouteCheck | null>(null);
  const [tours, setTours] = useState<TourSummary[]>([]);
  const [openTour, setOpenTour] = useState<Tour | null>(null);

  const [fests, setFests] = useState<Festival[]>([]);
  const [fName, setFName] = useState('');
  const [fDate, setFDate] = useState(plus(30));
  const [fCurfew, setFCurfew] = useState('23:00');
  const [slotsText, setSlotsText] = useState('');
  const [fest, setFest] = useState<FestivalView | null>(null);
  const [slipMin, setSlipMin] = useState('20');
  const [slipSlot, setSlipSlot] = useState('');

  const [report, setReport] = useState<AgencyReport | null>(null);

  const reload = useCallback(async (id: string) => {
    try {
      const a = await invoicing.acts(id);
      setActs(a);
      setTourAct((cur) => cur || a[0]?.actId || '');
      setTours(await invoicing.tours(id));
      setFests(await invoicing.festivals(id));
    } catch (e) {
      setError(serverMessage(e, 'Could not load the agency.'));
    }
  }, [invoicing]);

  useFocusEffect(useCallback(() => {
    gigs.workspaces().then((list) => {
      const a = list.find((w) => w.type === 'AGENCY');
      setWs(a?.id ?? null);
      if (a) void reload(a.id);
    }).catch((e) => setError(serverMessage(e, 'Could not load your workspaces.')));
  }, [gigs, reload]));

  async function act(fn: () => Promise<unknown>, fallback: string) {
    if (!ws) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      await reload(ws);
    } catch (e) {
      setError(serverMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (ws === undefined) return <ScrollView contentContainerStyle={s.page}><Title>Agency</Title><ErrorText>{error}</ErrorText></ScrollView>;
  if (ws === null) return <ScrollView contentContainerStyle={s.page}><Title>Agency</Title><Muted>You do not manage an agency workspace.</Muted></ScrollView>;
  const workspace = ws;
  const actOptions = acts.map((a) => ({ value: a.actId, label: a.name }));

  return (
    <ScrollView contentContainerStyle={s.page}>
      <Title>Agency</Title>
      <ErrorText>{error}</ErrorText>
      <Segmented options={TABS} value={tab} onChange={(v) => setTab(v as Tab)} />

      {tab === 'roster' ? (
        <>
          <View style={s.card}>
            <Text style={s.sub}>Acts</Text>
            {acts.map((a) => (
              <View key={a.actId} style={s.row}>
                <Text style={s.line}>{a.name}{a.homeCityIata ? ` (${a.homeCityIata})` : ''}</Text>
                <Button title="Remove" secondary onPress={() => act(() => invoicing.archiveAct(workspace, a.actId), 'Could not remove the act.')} />
              </View>
            ))}
            <Field label="New act" value={newAct} onChangeText={setNewAct} />
            <Button title="Add act" busy={busy} disabled={!newAct.trim()} onPress={() => act(async () => { await invoicing.addAct(workspace, newAct.trim()); setNewAct(''); }, 'Could not add the act.')} />
          </View>
          <View style={s.card}>
            <Text style={s.sub}>Who is free</Text>
            <Field label="From (YYYY-MM-DD)" value={from} onChangeText={setFrom} />
            <Field label="To (YYYY-MM-DD)" value={to} onChangeText={setTo} />
            <Field label="Check one date (optional)" value={on} onChangeText={setOn} placeholder="2027-02-14" />
            <Button title="Show roster" busy={busy} onPress={() => act(async () => setRoster(await invoicing.roster(workspace, from, to)), 'Could not load the roster.')} />
            {roster?.acts.map((a) => {
              const r = rosterRow(a, /^\d{4}-\d{2}-\d{2}$/.test(on) ? on : null);
              return (
                <View key={a.actId} style={s.item}>
                  <Text style={[s.line, r.tone === 'ok' ? s.ok : r.tone === 'warn' ? s.warn : null]}>{r.title}</Text>
                  {r.lines.map((l) => <Muted key={l}>{l}</Muted>)}
                  {a.days.map((d) => <Muted key={d.date}>{formatDateIN(d.date)}: {d.state === 'BOOKED' ? 'Booked' : 'On hold'}, {d.gigs.map((g) => g.title).join('; ')}</Muted>)}
                </View>
              );
            })}
          </View>
        </>
      ) : null}

      {tab === 'tours' ? (
        <>
          <View style={s.card}>
            <Text style={s.sub}>Plan a tour</Text>
            {actOptions.length ? <Chips options={actOptions} value={tourAct} onChange={setTourAct} /> : <Muted>Add an act on the Roster tab first.</Muted>}
            <Field label="Tour name" value={tourName} onChangeText={setTourName} />
            <Field label="Stops, one per line: date, city code, venue, optional Rs fee" value={stopsText} onChangeText={setStopsText} multiline numberOfLines={5} placeholder={'2027-02-01 BOM Blue Frog Rs 250000\n2027-02-03 BLR Biergarten'} />
            <Button title="Check the route" secondary busy={busy} disabled={!tourAct}
              onPress={() => { const p = parseStops(stopsText); if (p.error) return setError(p.error); void act(async () => setRouteCheck(await invoicing.checkTour(workspace, tourAct, p.stops)), 'Could not check the route.'); }} />
            {routeCheck ? routeLines(routeCheck).map((l) => <Text key={l} style={routeCheck.ok ? s.ok : s.warn}>{l}</Text>) : null}
            <Button title="Save the tour" busy={busy} disabled={!tourAct || !tourName.trim()}
              onPress={() => { const p = parseStops(stopsText); if (p.error) return setError(p.error); void act(async () => { setOpenTour(await invoicing.createTour(workspace, tourAct, tourName.trim(), p.stops)); setTourName(''); setStopsText(''); setRouteCheck(null); }, 'Could not save the tour.'); }} />
          </View>
          {tours.map((t) => (
            <View key={t.tourId} style={s.card}>
              <Text style={s.sub}>{t.name}, {t.actName}</Text>
              <Muted>{t.stops} stops{t.firstDate ? `, ${formatDateIN(t.firstDate)} to ${formatDateIN(t.lastDate ?? t.firstDate)}` : ''}. {t.status === 'HELD' ? 'Holds placed.' : 'Draft.'}</Muted>
              <Button title="Open" secondary onPress={() => act(async () => setOpenTour(await invoicing.tour(t.tourId)), 'Could not open the tour.')} />
            </View>
          ))}
          {openTour ? (
            <View style={s.card}>
              <Text style={s.sub}>{tourRow(openTour).title}</Text>
              {tourRow(openTour).lines.map((l) => <Muted key={l}>{l}</Muted>)}
              {routeLines(openTour.check).map((l) => <Text key={l} style={openTour.check.ok ? s.ok : s.warn}>{l}</Text>)}
              {!tourRow(openTour).held ? (
                <Button title="Place a hold for every stop" busy={busy} onPress={() => act(async () => { const r = await invoicing.holdTour(openTour.tourId); setOpenTour(r.tour); }, 'Could not place the holds.')} />
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}

      {tab === 'festivals' ? (
        <>
          <View style={s.card}>
            <Text style={s.sub}>New festival</Text>
            <Field label="Name" value={fName} onChangeText={setFName} />
            <Field label="Date (YYYY-MM-DD)" value={fDate} onChangeText={setFDate} />
            <Field label="Curfew (IST, HH:MM; 00:00 is midnight at the end of the day)" value={fCurfew} onChangeText={setFCurfew} />
            <Button title="Create festival" busy={busy} disabled={!fName.trim()}
              onPress={() => { const c = istInstant(fDate, fCurfew, fCurfew === '00:00' ? 1 : 0); if (!c) return setError('That curfew time is not valid.'); void act(async () => { setFest(await invoicing.festival((await invoicing.createFestival(workspace, { name: fName.trim(), eventDate: fDate, curfewAt: c })).festivalId)); setFName(''); }, 'Could not create the festival.'); }} />
          </View>
          {fests.map((f) => (
            <View key={f.festivalId} style={s.card}>
              <Text style={s.sub}>{f.name}</Text>
              <Muted>{formatDateIN(f.eventDate)}. Changeover {f.changeoverMinutes} min, crossing the site {f.actTravelMinutes} min.</Muted>
              <Button title="Open" secondary onPress={() => act(async () => { setFest(await invoicing.festival(f.festivalId)); setSlipSlot(''); }, 'Could not open the festival.')} />
            </View>
          ))}
          {fest ? (
            <View style={s.card}>
              <Text style={s.sub}>{fest.festival.name}</Text>
              <Field label="Running order: stage | act | 15:00-16:00" value={slotsText} onChangeText={setSlotsText} multiline numberOfLines={6} placeholder={'Main | Aarav | 15:00-16:00\nSide | Beats | 17:45-18:15'} />
              <Button title="Save running order" busy={busy} disabled={!slotsText.trim()}
                onPress={() => { const p = parseSlots(slotsText, fest.festival.eventDate); if (p.error) return setError(p.error); void act(async () => { setFest(await invoicing.setFestivalSlots(fest.festival.festivalId, p.slots)); setSlotsText(''); }, 'Could not save the running order.'); }} />
              <Text style={s.sub}>If a set runs late</Text>
              <Chips options={fest.check.slots.map((x) => ({ value: x.id, label: `${x.stage}: ${x.act}` }))} value={slipSlot} onChange={setSlipSlot} />
              <Field label="Minutes late" keyboardType="numeric" value={slipMin} onChangeText={setSlipMin} />
              <Button title="See what it does" secondary busy={busy} disabled={!slipSlot}
                onPress={() => act(async () => setFest(await invoicing.festivalSlip(fest.festival.festivalId, slipSlot, Math.round(Number(slipMin) || 0))), 'Could not check the delay.')} />
              {(() => {
                const v = festivalLines(fest.check);
                return (
                  <>
                    <Text style={fest.check.ok ? s.ok : s.warn}>{v.header}</Text>
                    {v.rows.map((r, i) => (
                      <View key={i} style={s.item}>
                        <Text style={s.line}>{r.stage}: {r.line}</Text>
                        {r.issues.map((x) => <Text key={x} style={s.warn}>{x}</Text>)}
                      </View>
                    ))}
                    {v.trim.map((t) => <Text key={t} style={s.warn}>{t}</Text>)}
                  </>
                );
              })()}
            </View>
          ) : null}
        </>
      ) : null}

      {tab === 'report' ? (
        <View style={s.card}>
          <Text style={s.sub}>Commission and payouts by act</Text>
          <Field label="From (YYYY-MM-DD)" value={from} onChangeText={setFrom} />
          <Field label="To (YYYY-MM-DD)" value={to} onChangeText={setTo} />
          <Button title="Show report" busy={busy} onPress={() => act(async () => setReport(await invoicing.agencyReport(workspace, from, to)), 'Could not load the report.')} />
          {report ? (
            <>
              {report.acts.map((a) => { const r = reportRow(a); return <View key={a.actId} style={s.item}><Text style={s.line}>{r.title}</Text>{r.lines.map((l) => <Muted key={l}>{l}</Muted>)}</View>; })}
              {reportTotals(report).map((l) => <Text key={l} style={s.line}>{l}</Text>)}
              <Button title="Share as spreadsheet (CSV)" secondary busy={busy}
                onPress={() => act(async () => { const f = await invoicing.agencyReportCsv(workspace, from, to); if (!(await shareBytes(f.name, f.bytes, 'text/csv'))) setError('Sharing is not available on this device.'); }, 'Could not make the CSV.')} />
            </>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sub: { color: colors.text, fontSize: 15, fontWeight: '700' },
  line: { color: colors.text, fontSize: 14 },
  row: { gap: space.xs },
  item: { gap: 2, paddingVertical: space.xs },
  ok: { color: colors.ok, fontSize: 13 },
  warn: { color: colors.warn, fontSize: 13 },
});
