import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * Evidence vault (US-09.01, FR-08.2, NFR-05).
 * Rule: the SHA-256 is computed over the raw bytes exactly as received, BEFORE any parsing, transcription or AI
 * processing, and the bytes are stored write-once before anything downstream runs. If storage fails the caller
 * must retry — nothing is ever processed unhashed.
 */

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Write-once object storage. Production = S3 (ap-south-1) with Object Lock (WORM) + KMS. */
export interface EvidenceStore {
  /** Store bytes under `key`. Must reject if the key already exists with different content. */
  putOnce(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
}

export class KeyConflictError extends Error {
  constructor(key: string) {
    super(`Evidence key ${key} already exists with different content`);
  }
}

/** In-memory store for unit tests. */
export class MemoryEvidenceStore implements EvidenceStore {
  readonly objects = new Map<string, Uint8Array>();
  async putOnce(key: string, bytes: Uint8Array): Promise<void> {
    const existing = this.objects.get(key);
    if (existing) {
      if (sha256Hex(existing) !== sha256Hex(bytes)) throw new KeyConflictError(key);
      return;
    }
    this.objects.set(key, Uint8Array.from(bytes));
  }
  async get(key: string): Promise<Uint8Array> {
    const v = this.objects.get(key);
    if (!v) throw new Error(`No evidence object ${key}`);
    return v;
  }
}

/** Local-disk store for development. Uses exclusive-create so existing files are never overwritten. */
export class FileEvidenceStore implements EvidenceStore {
  constructor(private readonly root: string) {}
  private path(key: string): string {
    const full = resolve(join(this.root, key));
    if (!full.startsWith(resolve(this.root) + sep)) throw new Error('Evidence key escapes the store root');
    return full;
  }
  async putOnce(key: string, bytes: Uint8Array): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    try {
      await writeFile(p, bytes, { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (sha256Hex(await readFile(p)) !== sha256Hex(bytes)) throw new KeyConflictError(key);
    }
  }
  async get(key: string): Promise<Uint8Array> {
    return readFile(this.path(key));
  }
}

export interface EvidenceRecord {
  workspaceId: string;
  sourceChannel: 'WHATSAPP' | 'EMAIL' | 'PICKER' | 'APP' | 'MAGIC_LINK';
  rawObjectKey: string;
  sha256Hex: string;
  contentType: string;
  sizeBytes: number;
  senderMeta: Record<string, unknown>;
  sourceWebhookId: string;
  ingestedAtUtc: string;
  serverRegion: string;
}

/** Metadata ledger (evidence_artifacts). Production implementation writes to Postgres as app_system. */
export interface EvidenceRepo {
  /** Insert unless (channel, webhook id) already exists. Returns whether this call created the record. */
  insertIfNew(rec: EvidenceRecord): Promise<{ created: boolean }>;
}

export class MemoryEvidenceRepo implements EvidenceRepo {
  readonly records: EvidenceRecord[] = [];
  async insertIfNew(rec: EvidenceRecord): Promise<{ created: boolean }> {
    if (this.records.some((r) => r.sourceChannel === rec.sourceChannel && r.sourceWebhookId === rec.sourceWebhookId)) {
      return { created: false };
    }
    this.records.push(rec);
    return { created: true };
  }
}
