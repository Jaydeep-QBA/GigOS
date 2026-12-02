import type { Db } from '../auth/users.js';
import type { WaStatus } from '../whatsapp.js';

const RANK = { SENT: 0, DELIVERED: 1, READ: 2, FAILED: 0 } as const;

/**
 * Applies WhatsApp delivery callbacks to the messages we sent (system role). Callbacks arrive out of order and more than once:
 * a status only ever moves forward (sent, delivered, read), a read implies it was delivered, and "failed" never overrides a
 * message that was already delivered. Unknown message ids (other traffic on the same number) are ignored.
 */
export class ReceiptRepo {
  constructor(private readonly db: Db, private readonly onFailed?: (providerMessageIds: string[]) => Promise<unknown>) {}

  async apply(statuses: WaStatus[]): Promise<number> {
    let applied = 0;
    const failed: string[] = [];
    for (const s of statuses) {
      const cur = await this.db.query<{ status: keyof typeof RANK; delivered_at: string | null; read_at: string | null }>(
        `SELECT status, delivered_at::text AS delivered_at, read_at::text AS read_at FROM wa_messages WHERE provider_message_id = $1`,
        [s.id],
      );
      const row = cur.rows[0];
      if (!row) continue;
      const at = s.at.toISOString();
      let status = row.status;
      let failure: string | null = null;
      if (s.status === 'FAILED') {
        if (row.status === 'DELIVERED' || row.status === 'READ') continue;
        status = 'FAILED';
        failure = s.failure ?? 'not delivered';
      } else if (RANK[s.status] > RANK[row.status] || row.status === 'FAILED') {
        status = s.status;
      } else if (s.status === row.status || RANK[s.status] < RANK[row.status]) {
        // late or repeated: still fill a missing timestamp, never move back
      }
      const deliveredAt = s.status === 'DELIVERED' || s.status === 'READ' ? row.delivered_at ?? at : row.delivered_at;
      const readAt = s.status === 'READ' ? row.read_at ?? at : row.read_at;
      await this.db.query(
        `UPDATE wa_messages SET status = $2, delivered_at = $3, read_at = $4, failure = $5, updated_at = now() WHERE provider_message_id = $1`,
        [s.id, status, deliveredAt, readAt, status === 'FAILED' ? failure : null],
      );
      applied++;
      if (status === 'FAILED') failed.push(s.id);
    }
    if (failed.length && this.onFailed) await this.onFailed(failed).catch(() => undefined);
    return applied;
  }
}
