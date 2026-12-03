import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { SyncQueue, type QueuedOp, type QueueStore } from './queue';

/** The queue lives in a file on the phone, so it survives the app being closed with writes still waiting. */
class FileQueueStore implements QueueStore {
  private file = new File(Paths.document, 'sync-queue.json');
  async load(): Promise<QueuedOp[]> {
    try {
      if (!this.file.exists) return [];
      const j = JSON.parse(await this.file.text()) as unknown;
      return Array.isArray(j) ? (j as QueuedOp[]) : [];
    } catch {
      return [];
    }
  }
  async save(ops: QueuedOp[]): Promise<void> {
    if (!this.file.exists) this.file.create();
    this.file.write(JSON.stringify(ops));
  }
}

/** The browser preview has no phone file system, so the queue is kept in browser storage there. */
class BrowserQueueStore implements QueueStore {
  private key = 'stageledger.syncQueue.v1';
  async load(): Promise<QueuedOp[]> {
    try {
      const j = JSON.parse(globalThis.localStorage?.getItem(this.key) ?? '[]') as unknown;
      return Array.isArray(j) ? (j as QueuedOp[]) : [];
    } catch {
      return [];
    }
  }
  async save(ops: QueuedOp[]): Promise<void> { globalThis.localStorage?.setItem(this.key, JSON.stringify(ops)); }
}

export const syncQueue = new SyncQueue(Platform.OS === 'web' ? new BrowserQueueStore() : new FileQueueStore(), () => Crypto.randomUUID());
