import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

/**
 * The incident log is sealed on the phone (XChaCha20-Poly1305) before it is sent, so the server only ever holds bytes it
 * cannot read. The key is made on the device, kept in the secure store, and shown once as a recovery code to write down.
 * The random source and the hash are passed in, so the same code runs on the phone and in tests.
 */
export interface VaultDeps {
  randomBytes(n: number): Uint8Array;
  sha256Hex(bytes: Uint8Array): string | Promise<string>;
}

export interface Sealed { nonceB64: string; cipher: Uint8Array; plainSha256: string; cipherSha256: string }

export function newKey(d: Pick<VaultDeps, 'randomBytes'>): Uint8Array {
  return d.randomBytes(32);
}

export function toB64(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}
export function fromB64(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The fingerprint of what the person wrote or captured, taken before sealing, so they can later show it was not altered. */
export async function seal(key: Uint8Array, plain: Uint8Array, d: VaultDeps): Promise<Sealed> {
  const nonce = d.randomBytes(24);
  const cipher = xchacha20poly1305(key, nonce).encrypt(plain);
  return { nonceB64: toB64(nonce), cipher, plainSha256: await d.sha256Hex(plain), cipherSha256: await d.sha256Hex(cipher) };
}

/** Throws if the key is wrong or the bytes were changed. */
export function open(key: Uint8Array, nonceB64: string, cipher: Uint8Array): Uint8Array {
  return xchacha20poly1305(key, fromB64(nonceB64)).decrypt(cipher);
}

export const textBytes = (s: string): Uint8Array => new TextEncoder().encode(s);
export const bytesText = (b: Uint8Array): string => new TextDecoder().decode(b);

const HEX = '0123456789abcdef';
/** 64 characters in groups of four, easy to write down and read back. */
export function recoveryCode(key: Uint8Array): string {
  let h = '';
  for (const x of key) h += HEX[x >> 4]! + HEX[x & 15]!;
  return (h.match(/.{4}/g) ?? []).join('-');
}
export function keyFromRecoveryCode(code: string): Uint8Array | null {
  const h = code.toLowerCase().replace(/[^0-9a-f]/g, '');
  if (h.length !== 64) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
