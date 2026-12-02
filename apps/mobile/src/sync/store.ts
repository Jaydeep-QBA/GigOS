import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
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

export const syncQueue = new SyncQueue(new FileQueueStore(), () => Crypto.randomUUID());
