import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '../auth/AuthProvider';
import { drainMessage, toWire, type DrainOutcome, type ServerResult } from './queue';
import { syncQueue } from './store';

export interface SyncState { pending: number; attention: number }

/** Sends waiting writes now, and keeps trying: on start, when the app comes to the front, and every 15 seconds. */
export function useSyncRunner(onMessage?: (m: string) => void): SyncState & { drain(): Promise<DrainOutcome> } {
  const { gigs } = useAuth();
  const [state, setState] = useState<SyncState>({ pending: 0, attention: 0 });

  const refresh = useCallback(async () => setState({ pending: await syncQueue.pendingCount(), attention: await syncQueue.attentionCount() }), []);

  const drain = useCallback(async () => {
    const out = await syncQueue.drain(async (ops) => (await gigs.syncWrites(ops.map(toWire))) as ServerResult[]);
    await refresh();
    const m = drainMessage(out);
    if (m && onMessage) onMessage(m);
    return out;
  }, [gigs, refresh, onMessage]);

  useEffect(() => {
    void drain().catch(() => undefined);
    const t = setInterval(() => void drain().catch(() => undefined), 15000);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void drain().catch(() => undefined); });
    return () => { clearInterval(t); sub.remove(); };
  }, [drain]);

  return { ...state, drain };
}
