import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { toWire, type QueuedOp, type ServerResult } from '../../src/sync/queue';
import { syncQueue } from '../../src/sync/store';
import { conflictLines, opSummary } from '../../src/sync/viewmodel';
import { useAuth } from '../../src/auth/AuthProvider';
import { colors, space } from '../../src/theme';
import { Button, Muted, Title } from '../../src/ui/kit';

export default function SyncScreen() {
  const { gigs } = useAuth();
  const [ops, setOps] = useState<QueuedOp[]>([]);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => setOps(await syncQueue.list()), []);
  useEffect(() => { void load(); }, [load]);

  async function sendNow() {
    const out = await syncQueue.drain(async (q) => (await gigs.syncWrites(q.map(toWire))) as ServerResult[]);
    setNote(out.offline ? 'Still offline. Your changes are safe on this phone.' : null);
    await load();
  }
  async function choose(id: string, c: 'MINE' | 'THEIRS') {
    await syncQueue.resolve(id, c);
    await sendNow();
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }}>
      <Title>Changes waiting to sync</Title>
      {!ops.length ? <Muted>Nothing is waiting. Everything on this phone has reached your band.</Muted> : null}
      {note ? <Muted>{note}</Muted> : null}
      {ops.map((o) => (
        <View key={o.opId} style={{ backgroundColor: colors.surface, borderRadius: 12, padding: space.lg, gap: space.sm }}>
          <Text style={{ color: colors.text, fontWeight: '600' }}>{opSummary(o)}</Text>
          {o.state === 'PENDING' ? <Muted>Waiting for a connection.</Muted> : null}
          {o.state === 'REJECTED' ? (
            <>
              <Text style={{ color: colors.danger }}>{o.message}</Text>
              <Button title="Dismiss" secondary onPress={() => void syncQueue.discard(o.opId).then(load)} />
            </>
          ) : null}
          {o.state === 'CONFLICT' ? (
            <>
              <Muted>Someone changed this while you were offline. Choose which to keep.</Muted>
              {(o.conflicts ?? []).map((c) => {
                const l = conflictLines(c);
                return (
                  <View key={c.field} style={{ gap: 2 }}>
                    <Text style={{ color: colors.text, fontWeight: '600' }}>{c.label}</Text>
                    <Muted>{`Before: ${l.before}`}</Muted>
                    <Muted>{`Theirs: ${l.theirs}`}</Muted>
                    <Muted>{`Mine: ${l.mine}`}</Muted>
                  </View>
                );
              })}
              <Button title="Keep mine" onPress={() => void choose(o.opId, 'MINE')} />
              <Button title="Keep theirs" secondary onPress={() => void choose(o.opId, 'THEIRS')} />
            </>
          ) : null}
        </View>
      ))}
      {ops.some((o) => o.state === 'PENDING') ? <Button title="Try again now" onPress={() => void sendNow()} /> : null}
    </ScrollView>
  );
}
