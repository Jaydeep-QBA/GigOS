import { formatTimeIST } from '@stageledger/domain';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../auth/AuthProvider';
import type { DaySheet } from '../calendar/gigs-api';
import { colors, radius, space } from '../theme';
import { flightStatusLine } from '../travel/status';
import { Button, ErrorText, Muted } from '../ui/kit';
import type { BaggageReport, Expense, Pnl } from './api';
import { amountText, baggageViews, expenseActions, expenseLine, formatKg, pnlView, STATUS_TEXT } from './viewmodel';

/**
 * Day Sheet sections for travel, baggage, expenses and the profit card. Each loads its own data so one failing call
 * (e.g. no signal) never blanks the rest of the sheet.
 */

const dep = (iso?: string | null) => (iso ? formatTimeIST(iso).replace(' IST', '') : '');

export function TravelSection({ sheet, onChanged }: { sheet: DaySheet; onChanged(): void }) {
  const { finance } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const mine = sheet.travel.filter((l) => l.travelerUserId === sheet.viewerId);
  return (
    <View style={s.card}>
      <Text style={s.label}>My travel</Text>
      {mine.length === 0 ? <Muted>No flights or hotels added yet.</Muted> : null}
      {mine.map((l) => (
        <View key={l.id} style={s.row}>
          <View style={{ flex: 1 }}>
            <Text style={s.text}>
              {l.mode === 'HOTEL' ? `Hotel — ${l.hotelName ?? ''}` : l.mode === 'FLIGHT' ? `${l.carrierCode ?? ''}-${l.flightNumber ?? ''} ${l.originIata ?? ''} → ${l.destIata ?? ''}` : l.mode === 'TRAIN' ? 'Train' : 'Cab'}
            </Text>
            <Muted>{[dep(l.depAt), l.pnr ? `PNR ${l.pnr}` : null, l.confirmationNo ? `Conf ${l.confirmationNo}` : null].filter(Boolean).join(' · ')}</Muted>
            {flightStatusLine(l.flightStatus) ? <Text style={[s.text, l.flightStatus && (l.flightStatus.state === 'CANCELLED' || l.flightStatus.state === 'DIVERTED' || l.flightStatus.delayMinutes >= 20) ? s.danger : null]}>{flightStatusLine(l.flightStatus)}</Text> : null}
          </View>
          <Pressable accessibilityRole="button" onPress={async () => { await finance.removeTravel(sheet.gig.id, l.id).catch(() => setError('Could not remove it.')); onChanged(); }}>
            <Text style={s.danger}>Remove</Text>
          </Pressable>
        </View>
      ))}
      <ErrorText>{error}</ErrorText>
      <Button title="+ Add flight, hotel or cab" secondary onPress={() => router.push({ pathname: '/add-travel', params: { gigId: sheet.gig.id, date: sheet.gig.eventDate } })} />
    </View>
  );
}

export function BaggageSection({ gigId, reloadKey }: { gigId: string; reloadKey: number }) {
  const { finance } = useAuth();
  const router = useRouter();
  const [report, setReport] = useState<BaggageReport | null>(null);
  useFocusEffect(
    useCallback(() => {
      finance.baggage(gigId).then(setReport).catch(() => undefined);
    }, [finance, gigId, reloadKey]),
  );
  if (!report || report.flights.length === 0) return null;
  const views = baggageViews(report);
  return (
    <View style={s.card}>
      <Text style={s.label}>Instrument baggage guardrail</Text>
      {views.map((v, i) => (
        <View key={i} style={[s.sub, v.tone === 'warn' && { borderColor: colors.warn }]}>
          <Text style={s.text}>{v.label}</Text>
          <Text style={[s.big, v.tone === 'warn' ? { color: colors.warn } : v.tone === 'ok' ? { color: colors.ok } : null]}>{v.headline}</Text>
          {v.detail ? <Muted>{v.detail}</Muted> : null}
          {v.alertDue && v.tone === 'warn' ? <Text style={s.warn}>Departure is within 48 hours — pre-pay online now.</Text> : null}
          {v.tips.map((t) => <Muted key={t}>{t}</Muted>)}
          {v.prepayPaise ? <Button title="Log prepaid excess baggage" secondary onPress={() => router.push({ pathname: '/add-expense', params: { gigId, category: 'EXCESS_BAGGAGE', amount: String(v.prepayPaise! / 100) } })} /> : null}
        </View>
      ))}
      <Muted>{report.gear.count ? `Checking ${report.gear.count} item${report.gear.count === 1 ? '' : 's'}, ${formatKg(report.gear.totalGrams)} in all.` : ''}</Muted>
      <Button title="My gear" secondary onPress={() => router.push('/gear')} />
    </View>
  );
}

export function ExpensesSection({ sheet, reloadKey, onChanged }: { sheet: DaySheet; reloadKey: number; onChanged(): void }) {
  const { finance } = useAuth();
  const router = useRouter();
  const [data, setData] = useState<{ expenses: Expense[]; approvedPaise: number; pendingPaise: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gigId = sheet.gig.id;
  const viewer = { userId: sheet.viewerId, canManage: sheet.canManage };

  const load = useCallback(() => {
    finance.expenses(gigId).then(setData).catch(() => undefined);
  }, [finance, gigId]);
  useFocusEffect(useCallback(() => load(), [load, reloadKey]));

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      load();
      onChanged();
    } catch {
      setError('That did not work. Check your connection and try again.');
    }
  }

  return (
    <View style={s.card}>
      <Text style={s.label}>Expenses</Text>
      {data && data.expenses.length === 0 ? <Muted>Nothing logged for this gig yet.</Muted> : null}
      {data?.expenses.map((e) => (
        <View key={e.id} style={s.sub}>
          <Text style={s.text}>{expenseLine(e)}</Text>
          <Text style={s.big}>{amountText(e)}</Text>
          <Text style={[s.status, e.approvalStatus === 'APPROVED' ? { color: colors.ok } : e.approvalStatus === 'REJECTED' ? { color: colors.danger } : { color: colors.warn }]}>
            {STATUS_TEXT[e.approvalStatus]}{e.hasReceipt ? ' · receipt attached' : ' · no receipt'}
          </Text>
          <View style={s.actions}>
            {expenseActions(e, viewer).map((a) =>
              a === 'APPROVE' ? <Button key={a} title="Approve" onPress={() => act(() => finance.review(e.id, 'APPROVED'))} />
              : a === 'REJECT' ? <Button key={a} title="Reject" secondary onPress={() => act(() => finance.review(e.id, 'REJECTED'))} />
              : <Button key={a} title="Withdraw" secondary onPress={() => act(() => finance.deleteExpense(e.id))} />,
            )}
          </View>
        </View>
      ))}
      <ErrorText>{error}</ErrorText>
      <Button title="+ Log an expense" onPress={() => router.push({ pathname: '/add-expense', params: { gigId } })} />
    </View>
  );
}

export function PnlSection({ gigId, reloadKey }: { gigId: string; reloadKey: number }) {
  const { finance } = useAuth();
  const router = useRouter();
  const [pnl, setPnl] = useState<Pnl | null>(null);
  useFocusEffect(
    useCallback(() => {
      finance.pnl(gigId).then(setPnl).catch(() => undefined);
    }, [finance, gigId, reloadKey]),
  );
  if (!pnl) return null;
  const v = pnlView(pnl);
  const tone = v.band === 'GREEN' ? colors.ok : v.band === 'AMBER' ? colors.warn : colors.danger;
  return (
    <View style={[s.card, { borderColor: tone }]}>
      <Text style={s.label}>Realized margin · {pnl.structure === 'LANDED' ? 'all-in deal' : 'fee + travel'}</Text>
      {v.rows.map((r) => (
        <View key={r.label} style={s.pRow}>
          <Text style={[s.text, r.strong ? { fontWeight: '800' } : null]}>{r.label}</Text>
          <Text style={[s.text, r.negative ? { color: colors.textMuted } : null]}>{r.value}</Text>
        </View>
      ))}
      <View style={[s.pRow, s.pNet]}>
        <Text style={s.big}>Net take-home</Text>
        <Text style={[s.big, { color: tone }]}>{v.netLabel} · {v.marginLabel}</Text>
      </View>
      {v.warning ? <Text style={s.warn}>{v.warning}</Text> : null}
      {v.notes.map((n) => <Muted key={n}>{n}</Muted>)}
      <Button title="Edit the deal" secondary onPress={() => router.push({ pathname: '/deal', params: { gigId } })} />
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  sub: { borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.xs },
  label: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  text: { color: colors.text, fontSize: 14, fontWeight: '600' },
  big: { color: colors.text, fontSize: 16, fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.xs },
  actions: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  status: { fontSize: 12, fontWeight: '700' },
  warn: { color: colors.warn, fontWeight: '700', fontSize: 13 },
  danger: { color: colors.danger, fontWeight: '700', fontSize: 13 },
  pRow: { flexDirection: 'row', justifyContent: 'space-between' },
  pNet: { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.sm, marginTop: space.xs },
});
