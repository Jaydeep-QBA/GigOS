import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/** Verify Meta's `X-Hub-Signature-256: sha256=<hex>` over the raw request body (US-02.01 AC-4). */
export function verifyMetaSignature(rawBody: Uint8Array, header: string | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(header.slice('sha256='.length), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const message = z
  .object({
    id: z.string(),
    from: z.string(),
    timestamp: z.string(),
    type: z.string(),
    text: z.object({ body: z.string() }).optional(),
    audio: z.object({ id: z.string(), mime_type: z.string().optional() }).optional(),
    image: z.object({ id: z.string(), mime_type: z.string().optional() }).optional(),
    document: z.object({ id: z.string(), mime_type: z.string().optional(), filename: z.string().optional() }).optional(),
  })
  .passthrough();

const webhook = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string(),
      changes: z.array(
        z.object({
          value: z
            .object({
              metadata: z.object({ phone_number_id: z.string(), display_phone_number: z.string().optional() }).passthrough().optional(),
              contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string().optional() }).optional() }).passthrough()).optional(),
              messages: z.array(message).optional(),
              statuses: z.array(z.unknown()).optional(),
            })
            .passthrough(),
        }),
      ),
    }),
  ),
});

export interface InboundMessage {
  id: string;
  from: string; // wa_id digits, no '+'
  fromName?: string;
  timestamp: string;
  type: string;
  text?: string;
  mediaId?: string;
  mimeType?: string;
  filename?: string;
  phoneNumberId?: string;
}

/** Extract inbound user messages. Delivery-status callbacks are ignored here. */
export function parseWebhook(json: unknown): InboundMessage[] {
  const parsed = webhook.safeParse(json);
  if (!parsed.success) return [];
  const out: InboundMessage[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      const v = change.value;
      const names = new Map((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages ?? []) {
        const media = m.audio ?? m.image ?? m.document;
        out.push({
          id: m.id,
          from: m.from,
          fromName: names.get(m.from),
          timestamp: m.timestamp,
          type: m.type,
          text: m.text?.body,
          mediaId: media?.id,
          mimeType: media?.mime_type,
          filename: m.document?.filename,
          phoneNumberId: v.metadata?.phone_number_id,
        });
      }
    }
  }
  return out;
}

/** Media size limits from the FRD (FR-01.1): voice 16 MB, image 5 MB, documents 100 MB. */
export const MEDIA_LIMITS_BYTES = { audio: 16 * 1024 * 1024, image: 5 * 1024 * 1024, document: 100 * 1024 * 1024 } as const;

export type WaDeliveryStatus = 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

export interface WaStatus {
  /** The provider message id returned when the message was sent. */
  id: string;
  status: WaDeliveryStatus;
  /** When the provider says it happened. */
  at: Date;
  failure?: string;
}

const statusItem = z
  .object({
    id: z.string(),
    status: z.string(),
    timestamp: z.string().optional(),
    errors: z.array(z.object({ code: z.number().optional(), title: z.string().optional(), message: z.string().optional() }).passthrough()).optional(),
  })
  .passthrough();

/** Delivery callbacks ("sent", "delivered", "read", "failed") for messages we sent. Anything unrecognised is ignored. */
export function parseStatuses(json: unknown): WaStatus[] {
  const parsed = webhook.safeParse(json);
  if (!parsed.success) return [];
  const out: WaStatus[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      for (const raw of change.value.statuses ?? []) {
        const s = statusItem.safeParse(raw);
        if (!s.success) continue;
        const status = ({ sent: 'SENT', delivered: 'DELIVERED', read: 'READ', failed: 'FAILED' } as Record<string, WaDeliveryStatus | undefined>)[s.data.status];
        if (!status) continue;
        const secs = Number(s.data.timestamp);
        const e = s.data.errors?.[0];
        out.push({
          id: s.data.id,
          status,
          at: Number.isFinite(secs) && secs > 0 ? new Date(secs * 1000) : new Date(),
          ...(status === 'FAILED' ? { failure: e ? `${e.code ?? ''} ${e.title ?? e.message ?? 'not delivered'}`.trim() : 'not delivered' } : {}),
        });
      }
    }
  }
  return out;
}
