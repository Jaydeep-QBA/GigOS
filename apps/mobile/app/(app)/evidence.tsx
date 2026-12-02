import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type EvidenceItem } from '../../src/invoicing/api';
import { shareBytes } from '../../src/invoicing/share';
import { BSA_DISCLAIMER, EVIDENCE_CHANNELS, evidenceView, verifyMessage } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Muted, Title } from '../../src/ui/kit';

/** Pick records from the vault and export a section 63(4)(c) certificate bundle for a lawyer (US-09.04). */
export default function EvidenceScreen() {
  const { invoicing } = useAuth();
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const [items, setItems] = useState<EvidenceItem[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState('');

  useFocusEffect(
    useCallback(() => {
      invoicing.evidence(workspaceId, channel ? { channel } : {}).then(setItems).catch((e) => setError(serverMessage(e, 'Could not load your records.')));
    }, [invoicing, workspaceId, channel]),
  );

  async function verify(id: string) {
    setError(null);
    try {
      const m = verifyMessage(await invoicing.verifyEvidence(workspaceId, id));
      setDone(m.ok ? m.text : null);
      if (!m.ok) setError(m.text);
      setItems(await invoicing.evidence(workspaceId, channel ? { channel } : {}));
    } catch (e) {
      setError(serverMessage(e, 'Could not verify this record.'));
    }
  }

  function toggle(id: string) {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else if (n.size < 50) n.add(id);
    setPicked(n);
  }

  async function make() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const b = await invoicing.bsaBundle(workspaceId, [...picked]);
      const shared = await shareBytes(b.name, b.bytes, 'application/zip');
      setDone(`Bundle ready (fingerprint ${b.sha256.slice(0, 12)}…). ${shared ? 'Send it to your lawyer.' : 'Sharing is not available on this device.'}`);
    } catch (e) {
      setError(serverMessage(e, 'The bundle could not be made.'));
    } finally {
      setBusy(false);
    }
  }

  const rows = items ? evidenceView(items, picked) : [];
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }}>
      <Title>Records for court</Title>
      <Muted>Choose up to 50 records. You get the original files, a list of their fingerprints, and a certificate with Part A filled in.</Muted>
      <Text style={{ color: colors.warn }}>{BSA_DISCLAIMER}</Text>
      <ErrorText>{error}</ErrorText>
      <View style={s.row}>
        {EVIDENCE_CHANNELS.map(([k, label]) => (
          <Pressable key={k} accessibilityRole="button" onPress={() => setChannel(k)}>
            <Text style={{ color: channel === k ? colors.accent : colors.textMuted, fontWeight: '700' }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {items && rows.length === 0 ? <Muted>Nothing in your records yet.</Muted> : null}
      {rows.map((r) => (
        <Pressable key={r.id} accessibilityRole="checkbox" accessibilityState={{ checked: r.on }} onPress={() => toggle(r.id)} style={[s.card, r.on ? { borderColor: colors.accent } : null]}>
          <View style={s.row}>
            <Text style={s.text}>{r.title}</Text>
            <Text style={{ color: colors.accent, fontWeight: '800' }}>{r.on ? '✓' : ''}</Text>
          </View>
          <Muted>{r.sub}</Muted>
          <Pressable accessibilityRole="button" onPress={() => void verify(r.id)}>
            <Text style={{ color: colors.accent, fontWeight: '700' }}>Verify this file</Text>
          </Pressable>
        </Pressable>
      ))}
      {done ? <Text style={{ color: colors.ok }}>{done}</Text> : null}
      <Button title={`Generate s.63(4)(c) bundle${picked.size ? ` (${picked.size})` : ''}`} onPress={make} busy={busy} disabled={picked.size === 0} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.xs },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  text: { color: colors.text, fontSize: 14, flexShrink: 1 },
});
