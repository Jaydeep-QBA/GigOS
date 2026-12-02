import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { newKey, fromB64, toB64, type VaultDeps } from './vault';

const KEY = 'stageledger.incidentKey.v1';

/** Random bytes and SHA-256 from the phone's own crypto. */
export const phoneVault: VaultDeps = {
  randomBytes: (n) => Crypto.getRandomBytes(n),
  sha256Hex: async (b) => {
    const d = new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, b as Uint8Array<ArrayBuffer>));
    let h = '';
    for (const x of d) h += x.toString(16).padStart(2, '0');
    return h;
  },
};

export async function loadKey(): Promise<Uint8Array | null> {
  const v = await SecureStore.getItemAsync(KEY);
  return v ? fromB64(v) : null;
}

/** The key is made once, on this phone, and never sent anywhere. */
export async function ensureKey(): Promise<{ key: Uint8Array; created: boolean }> {
  const have = await loadKey();
  if (have) return { key: have, created: false };
  const key = newKey(phoneVault);
  await SecureStore.setItemAsync(KEY, toB64(key));
  return { key, created: true };
}

/** Restoring on a new phone from the written-down recovery code. */
export async function restoreKey(key: Uint8Array): Promise<void> {
  await SecureStore.setItemAsync(KEY, toB64(key));
}
