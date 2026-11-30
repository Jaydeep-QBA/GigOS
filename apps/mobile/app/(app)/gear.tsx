import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import type { GearItem } from '../../src/finance/api';
import { buildGear } from '../../src/finance/form';
import { formatKg } from '../../src/finance/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

export default function GearScreen() {
  const { finance } = useAuth();
  const [items, setItems] = useState<GearItem[]>([]);
  const [name, setName] = useState('');
  const [weight, setWeight] = useState('');
  const [cabin, setCabin] = useState(false);
  const [lithium, setLithium] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; weight?: string }>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await finance.gear());
    } catch {
      setError('Could not load your gear. Check your connection.');
    }
  }, [finance]);
  useFocusEffect(useCallback(() => void load(), [load]));

  async function add() {
    const r = buildGear({ name, weight, cabin, lithium });
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    try {
      await finance.addGear(r.payload);
      setName('');
      setWeight('');
      setCabin(false);
      setLithium(false);
      await load();
    } catch {
      setError('Could not save that item.');
    }
  }

  const total = items.reduce((a, x) => a + x.weightGrams, 0);
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.lg, gap: space.md }} keyboardShouldPersistTaps="handled">
      <Title>My gear</Title>
      <Muted>Add what you fly with. The Day Sheet checks it against each airline’s baggage allowance, and warns you before the airport charges more.</Muted>
      <View style={s.card}>
        {items.length === 0 ? <Muted>Nothing yet.</Muted> : null}
        {items.map((g) => (
          <View key={g.id} style={s.row}>
            <View style={{ flex: 1 }}>
              <Text style={s.text}>{g.name}</Text>
              <Muted>{formatKg(g.weightGrams)}{g.cabin ? ' · cabin' : ' · checked'}{g.lithium ? ' · lithium' : ''}</Muted>
            </View>
            <Pressable accessibilityRole="button" onPress={async () => { await finance.removeGear(g.id).catch(() => setError('Could not remove it.')); await load(); }}>
              <Text style={s.danger}>Remove</Text>
            </Pressable>
          </View>
        ))}
        {items.length ? <Text style={s.total}>Total {formatKg(total)}</Text> : null}
      </View>

      <View style={s.card}>
        <Text style={s.label}>Add an item</Text>
        <Field label="Name" placeholder="Strat in hard case" value={name} onChangeText={setName} maxLength={100} error={errors.name} />
        <Field label="Weight in kg" placeholder="11.5" value={weight} onChangeText={setWeight} keyboardType="decimal-pad" error={errors.weight} />
        <Button title={cabin ? '✓ Carried in the cabin' : 'Carried in the cabin?'} secondary={!cabin} onPress={() => setCabin(!cabin)} />
        <Button title={lithium ? '✓ Has lithium batteries' : 'Has lithium batteries / pedalboard?'} secondary={!lithium} onPress={() => setLithium(!lithium)} />
        <ErrorText>{error}</ErrorText>
        <Button title="Add to my gear" onPress={add} />
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  text: { color: colors.text, fontSize: 15, fontWeight: '600' },
  label: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  total: { color: colors.text, fontWeight: '800', marginTop: space.sm },
  danger: { color: colors.danger, fontWeight: '700', fontSize: 13 },
});
