import type { Db } from '../auth/users.js';
import type { PushSender, WhatsAppSender } from './senders.js';

export interface DirectMessage {
  title: string;
  body: string;
  /** Delivered with the push so the app can open the right screen. */
  data: Record<string, unknown>;
  /** Used only when the person has no working device: a pre-approved WhatsApp Utility template and its parameters. */
  template?: { name: string; params: string[] };
}

export type Delivery = 'PUSH' | 'WHATSAPP' | 'NONE';

/**
 * Sends one message to one person right now: push first, then WhatsApp if they have no device. For things that are not a Day Sheet
 * change (flight alerts, "you have been paid"): the Day Sheet alert queue has its own retry and acknowledgement rules.
 * Runs as the system role because it reads another user's push tokens and phone.
 */
export class UserMessenger {
  constructor(private readonly db: Db, private readonly push: PushSender, private readonly whatsapp: WhatsAppSender) {}

  async tell(userId: string, m: DirectMessage): Promise<Delivery> {
    const t = await this.db.query<{ token: string }>(`SELECT token FROM push_tokens WHERE user_id = $1 AND disabled_at IS NULL`, [userId]);
    if (t.rows.length) {
      const results = await this.push.send(t.rows.map((x) => ({ to: x.token, title: m.title, body: m.body, data: m.data }))).catch(() => []);
      for (const [i, r] of results.entries()) {
        if (!r.ok && r.deviceGone) await this.db.query(`UPDATE push_tokens SET disabled_at = now() WHERE token = $1`, [t.rows[i]!.token]);
      }
      if (results.some((r) => r.ok)) return 'PUSH';
    }
    if (!m.template) return 'NONE';
    const u = await this.db.query<{ phone_e164: string | null }>(`SELECT phone_e164 FROM users WHERE user_id = $1 AND deleted_at IS NULL`, [userId]);
    const phone = u.rows[0]?.phone_e164;
    if (!phone) return 'NONE';
    const r = await this.whatsapp.sendTemplate(phone, m.template.name, m.template.params).catch(() => ({ ok: false as const }));
    return r.ok ? 'WHATSAPP' : 'NONE';
  }
}
