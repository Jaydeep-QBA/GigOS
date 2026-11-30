/**
 * Push registration (US-04.06). Pure and dependency-injected so it is unit-tested without a phone.
 * Asks for notification permission, fetches the device's Expo push token, and tells the server — so a Day Sheet change
 * reaches this person even when the app is closed.
 */

export type Permission = 'granted' | 'denied' | 'undetermined';

export interface PushDeps {
  getPermission(): Promise<Permission>;
  requestPermission(): Promise<Permission>;
  /** Expo push token, or null when unavailable (emulator without Google services, or no EAS project id yet). */
  getToken(): Promise<string | null>;
  platform: 'android' | 'ios';
  register(token: string, platform: 'android' | 'ios'): Promise<void>;
  /** Remember the registered token so sign-out can remove it. */
  saveToken(token: string | null): Promise<void>;
}

export type RegistrationResult = 'registered' | 'denied' | 'unavailable' | 'failed';

export async function ensurePushRegistration(d: PushDeps): Promise<RegistrationResult> {
  let permission = await d.getPermission();
  if (permission === 'undetermined') permission = await d.requestPermission();
  if (permission !== 'granted') return 'denied'; // never nag: the Day Sheet still works, changes just show on next open

  let token: string | null;
  try {
    token = await d.getToken();
  } catch {
    return 'unavailable';
  }
  if (!token) return 'unavailable';
  try {
    // Always re-register: the server moves a token between accounts if the phone changed hands.
    await d.register(token, d.platform);
    await d.saveToken(token);
    return 'registered';
  } catch {
    return 'failed';
  }
}

/** On sign-out: remove this phone's token so the next person to sign in here does not get the previous user's alerts. */
export async function removePushRegistration(d: { loadToken(): Promise<string | null>; unregister(token: string): Promise<void>; saveToken(token: string | null): Promise<void> }): Promise<void> {
  const token = await d.loadToken();
  if (!token) return;
  try {
    await d.unregister(token);
  } finally {
    await d.saveToken(null);
  }
}

/** The gig to open when a Day-Sheet-changed alert is tapped. Anything else is ignored. */
export function gigIdFromNotification(data: unknown): string | null {
  const d = data as { type?: unknown; gigId?: unknown } | null | undefined;
  return d && d.type === 'GIG_CHANGE' && typeof d.gigId === 'string' && d.gigId.length > 0 ? d.gigId : null;
}
