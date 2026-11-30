import * as SecureStore from 'expo-secure-store';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createGigsApi, type GigsApi } from '../calendar/gigs-api';
import { createAuthApi, type AuthApi } from './api';
import { SessionManager, type KeyValueStore, type SessionState } from './session';
import type { Lang } from './strings';

/** Android emulator reaches the host machine at 10.0.2.2; set EXPO_PUBLIC_API_URL for a real phone or staging. */
const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:3001';

const secureStore: KeyValueStore = {
  get: (k) => SecureStore.getItemAsync(k),
  set: (k, v) => SecureStore.setItemAsync(k, v),
  remove: (k) => SecureStore.deleteItemAsync(k),
};

interface AuthContextValue {
  api: AuthApi;
  /** Gigs API: every call carries a fresh access token (refreshed automatically near expiry). */
  gigs: GigsApi;
  session: SessionManager;
  state: SessionState;
  lang: Lang;
  setLang(l: Lang): void;
}

const Ctx = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const api = useMemo(() => createAuthApi(API_URL), []);
  const session = useMemo(() => new SessionManager(secureStore, api), [api]);
  const gigs = useMemo(() => createGigsApi(API_URL, () => session.getAccessToken()), [session]);
  const [state, setState] = useState<SessionState>(session.current);
  const [lang, setLang] = useState<Lang>('en');

  useEffect(() => {
    const off = session.subscribe(setState);
    void session.restore();
    return off;
  }, [session]);

  return <Ctx.Provider value={{ api, gigs, session, state, lang, setLang }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth must be used inside AuthProvider');
  return v;
}
