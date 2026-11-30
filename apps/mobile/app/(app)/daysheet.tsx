import { formatINR } from '@stageledger/domain';
import { Linking, ScrollView, StyleSheet, Text, View, Pressable } from 'react-native';
import { buildDaySheet, formatKg, sampleGig } from '../../src/daysheet';
import { colors, radius, space } from '../../src/theme';

const kindColor = { TRAVEL: colors.accent, LOGISTICS: colors.textMuted, SHOW: colors.ok, CURFEW: colors.danger } as const;

export default function DaySheetScreen() {
  const sheet = buildDaySheet(sampleGig);
  const b = sheet.baggage;
  const excess = b.excessGrams > 0;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>{sheet.title}</Text>
      <Text style={styles.subtitle}>{sheet.subtitle}</Text>
      <Text style={styles.cached}>● Cached offline · works in Airplane Mode</Text>

      <View style={[styles.card, sheet.curfew.setOverrunsCurfew && styles.cardDanger]}>
        <Text style={styles.cardLabel}>Curfew meter</Text>
        <Text style={styles.big}>{sheet.curfew.time}</Text>
        <Text style={styles.muted}>
          Set window {Math.floor(sheet.curfew.setWindowMinutes / 60)}h {String(sheet.curfew.setWindowMinutes % 60).padStart(2, '0')}m · wrap-up cue{' '}
          {sheet.curfew.wrapUpCue}
        </Text>
      </View>

      <Pressable style={styles.card} onPress={() => Linking.openURL(`tel:${sampleGig.pocPhone}`)} accessibilityRole="button">
        <Text style={styles.cardLabel}>On-site contact · tap to call</Text>
        <Text style={styles.value}>{sampleGig.pocName}</Text>
      </Pressable>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>Timeline (IST)</Text>
        {sheet.rows.map((r) => (
          <View key={r.time + r.label} style={styles.row}>
            <Text style={[styles.time, { color: kindColor[r.kind] }]}>{r.time.replace(' IST', '')}</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.value}>
                {r.label} {r.changed && <Text style={styles.changed}> CHANGED</Text>}
              </Text>
              {r.detail ? <Text style={styles.muted}>{r.detail}</Text> : null}
              {r.was ? <Text style={styles.muted}>was {r.was}</Text> : null}
            </View>
          </View>
        ))}
      </View>

      <View style={[styles.card, excess && styles.cardWarn]}>
        <Text style={styles.cardLabel}>Instrument baggage guardrail · {b.carrier}</Text>
        <Text style={styles.big}>{formatKg(b.checkedGrams)} checked</Text>
        {excess ? (
          <Text style={styles.muted}>
            {formatKg(b.excessGrams)} over the allowance. Pre-pay {formatINR(b.prepaidCost)} online instead of {formatINR(b.airportCost)} at the airport —
            save {formatINR(b.saving)}.
          </Text>
        ) : (
          <Text style={styles.muted}>Within the check-in allowance.</Text>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: space.lg, gap: space.md },
  title: { color: colors.text, fontSize: 24, fontWeight: '800' },
  subtitle: { color: colors.textMuted, fontSize: 14 },
  cached: { color: colors.ok, fontSize: 12, marginBottom: space.xs },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.xs },
  cardDanger: { borderColor: colors.danger },
  cardWarn: { borderColor: colors.warn },
  cardLabel: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  big: { color: colors.text, fontSize: 28, fontWeight: '800' },
  value: { color: colors.text, fontSize: 16, fontWeight: '600' },
  muted: { color: colors.textMuted, fontSize: 13 },
  row: { flexDirection: 'row', gap: space.md, paddingVertical: space.sm },
  time: { width: 56, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  changed: { color: colors.warn, fontSize: 11, fontWeight: '800' },
});
