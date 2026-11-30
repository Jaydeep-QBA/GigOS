import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * Field-level encryption for PAN and bank details (NFR-03): AES-256-GCM, a fresh random IV per value, authenticated.
 * Stored layout: version(1) | iv(12) | tag(16) | ciphertext.
 *
 * In production the 32-byte key is a data key unwrapped by AWS KMS (envelope encryption) at start-up; here it comes from
 * configuration so the same code runs locally. Losing the key means losing the data, so it is never generated at runtime.
 */
export class SecretBox {
  private readonly key: Buffer;
  private readonly macKey: Buffer;

  constructor(keyHex: string, macKeyHex: string = keyHex) {
    this.key = Buffer.from(keyHex, 'hex');
    this.macKey = Buffer.from(macKeyHex, 'hex');
    if (this.key.length !== 32) throw new Error('Encryption key must be 32 bytes (64 hex characters)');
    if (this.macKey.length < 16) throw new Error('Hash key is too short');
  }

  encrypt(plain: string): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]);
  }

  decrypt(blob: Uint8Array): string {
    const b = Buffer.from(blob);
    if (b[0] !== 1) throw new Error('Unknown encryption format');
    const d = createDecipheriv('aes-256-gcm', this.key, b.subarray(1, 13));
    d.setAuthTag(b.subarray(13, 29));
    return Buffer.concat([d.update(b.subarray(29)), d.final()]).toString('utf8');
  }

  /** Keyed hash for equality lookups (same PAN across workspaces) without decrypting anything. */
  hash(value: string): string {
    return createHmac('sha256', this.macKey).update(value.trim().toUpperCase()).digest('hex');
  }
}
