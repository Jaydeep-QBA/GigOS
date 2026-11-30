import { ApiError, type AuthApi, type Tokens } from './api';

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type SessionState = { status: 'loading' } | { status: 'signedOut' } | { status: 'signedIn'; accessToken: string };

const KEY = 'stageledger.session.v1';

interface Stored {
  refreshToken: string;
}

/**
 * Keeps the user signed in across launches. Only the refresh token is persisted (in the OS keystore); the short-lived
 * access token lives in memory. Offline start is allowed: if the network is down we stay signed in locally and the
 * app keeps working from the on-device database (US-00.07); we simply have no access token until we can refresh.
 */
export class SessionManager {
  private state: SessionState = { status: 'loading' };
  private listeners = new Set<(s: SessionState) => void>();

  constructor(
    private readonly store: KeyValueStore,
    private readonly api: Pick<AuthApi, 'refresh'>,
  ) {}

  get current(): SessionState {
    return this.state;
  }

  subscribe(fn: (s: SessionState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(s: SessionState) {
    this.state = s;
    this.listeners.forEach((l) => l(s));
  }

  async restore(): Promise<void> {
    const raw = await this.store.get(KEY);
    if (!raw) return this.set({ status: 'signedOut' });
    let stored: Stored;
    try {
      stored = JSON.parse(raw) as Stored;
    } catch {
      await this.store.remove(KEY);
      return this.set({ status: 'signedOut' });
    }
    try {
      await this.accept(await this.api.refresh(stored.refreshToken));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK') return this.set({ status: 'signedIn', accessToken: '' }); // offline: stay in
      await this.store.remove(KEY); // refresh rejected (expired / revoked / reused) → sign in again
      this.set({ status: 'signedOut' });
    }
  }

  /** Call after OTP verify or sign-up succeeds. */
  async accept(tokens: Tokens): Promise<void> {
    await this.store.set(KEY, JSON.stringify({ refreshToken: tokens.refreshToken } satisfies Stored));
    this.set({ status: 'signedIn', accessToken: tokens.accessToken });
  }

  async signOut(): Promise<void> {
    await this.store.remove(KEY);
    this.set({ status: 'signedOut' });
  }
}
