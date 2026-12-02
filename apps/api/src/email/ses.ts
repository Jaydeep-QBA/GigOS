import { createVerify } from 'node:crypto';
import type { Db } from '../auth/users.js';
import type { EmailSender, SendResult } from '../notify/senders.js';

/** Counters the monitoring page reads (US-00.12). */
export interface EmailCounters { sent: number; bounced: number; complaints: number }

export type SnsMessage = Record<string, string | undefined> & { Type: string };

const FIELDS: Record<string, string[]> = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
  UnsubscribeConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
};
const CERT_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com(?:\.cn)?\/SimpleNotificationService-[A-Za-z0-9]+\.pem$/;
const SUBSCRIBE_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com(?:\.cn)?\//;

/** The text SNS signed: the fields it names, in its order, each as "Name\nValue\n". */
export function snsCanonical(m: SnsMessage): string | null {
  const names = FIELDS[m.Type];
  if (!names) return null;
  return names.filter((k) => m[k] !== undefined).map((k) => `${k}\n${m[k]}\n`).join('');
}

/**
 * Checks that an SNS message really came from AWS: the certificate must live on an amazonaws.com SNS address, and the signature must
 * match the canonical text. `getCert` fetches the PEM (injected, so tests need no network).
 */
export async function verifySns(m: SnsMessage, getCert: (url: string) => Promise<string>): Promise<boolean> {
  const url = m['SigningCertURL'];
  const sig = m['Signature'];
  const canon = snsCanonical(m);
  if (!url || !sig || !canon || !CERT_URL.test(url)) return false;
  const algo = m['SignatureVersion'] === '2' ? 'RSA-SHA256' : m['SignatureVersion'] === '1' ? 'RSA-SHA1' : null;
  if (!algo) return false;
  try {
    return createVerify(algo).update(canon, 'utf8').verify(await getCert(url), sig, 'base64');
  } catch {
    return false;
  }
}

export interface MailEvent { kind: 'BOUNCE_PERMANENT' | 'BOUNCE_TRANSIENT' | 'COMPLAINT' | 'DELIVERY'; providerId: string; emails: string[]; detail: string | null }

/** What SES said happened to one message. Handles both notification styles (notificationType and configuration-set eventType). */
export function parseSesEvent(messageJson: string): MailEvent | null {
  let j: Record<string, any>;
  try { j = JSON.parse(messageJson) as Record<string, any>; } catch { return null; }
  const type = String(j['notificationType'] ?? j['eventType'] ?? '');
  const providerId = String(j['mail']?.messageId ?? '');
  if (!providerId) return null;
  const lower = (xs: unknown): string[] => (Array.isArray(xs) ? xs.map((x) => String((x as { emailAddress?: string }).emailAddress ?? x).trim().toLowerCase()).filter((e) => e.includes('@')) : []);
  if (type === 'Bounce') {
    const b = j['bounce'] ?? {};
    const permanent = b.bounceType === 'Permanent';
    return { kind: permanent ? 'BOUNCE_PERMANENT' : 'BOUNCE_TRANSIENT', providerId, emails: lower(b.bouncedRecipients), detail: [b.bounceType, b.bounceSubType].filter(Boolean).join('/') || null };
  }
  if (type === 'Complaint') {
    const c = j['complaint'] ?? {};
    return { kind: 'COMPLAINT', providerId, emails: lower(c.complainedRecipients), detail: c.complaintFeedbackType ? String(c.complaintFeedbackType) : null };
  }
  if (type === 'Delivery') return { kind: 'DELIVERY', providerId, emails: lower(j['delivery']?.recipients), detail: null };
  return null;
}

export type SesOutcome = 'CONFIRMED' | 'RECORDED' | 'IGNORED' | 'INVALID' | 'FORBIDDEN';

export interface SesDeps {
  db: Db;
  /** Fetches a signing certificate. */
  getCert(url: string): Promise<string>;
  /** Opens the confirmation address the first time the topic is wired up. */
  confirm(url: string): Promise<void>;
  /** Only messages from these topics are accepted. Leave empty to accept any topic that AWS signed (set it in production). */
  topicArns?: string[];
  counters?: EmailCounters;
}

export class SesWebhook {
  constructor(private readonly d: SesDeps) {}

  async handle(raw: string): Promise<SesOutcome> {
    let m: SnsMessage;
    try {
      const j = JSON.parse(raw) as unknown;
      if (!j || typeof j !== 'object' || typeof (j as { Type?: unknown }).Type !== 'string') return 'INVALID';
      m = j as SnsMessage;
    } catch {
      return 'INVALID';
    }
    if (!(await verifySns(m, this.d.getCert))) return 'INVALID';
    if (this.d.topicArns?.length && !this.d.topicArns.includes(m['TopicArn'] ?? '')) return 'FORBIDDEN';

    if (m.Type === 'SubscriptionConfirmation') {
      const u = m['SubscribeURL'] ?? '';
      if (!SUBSCRIBE_URL.test(u)) return 'INVALID';
      await this.d.confirm(u);
      return 'CONFIRMED';
    }
    if (m.Type !== 'Notification') return 'IGNORED';
    const ev = parseSesEvent(m['Message'] ?? '');
    if (!ev || !ev.emails.length) return 'IGNORED';
    for (const email of ev.emails) {
      const fresh = await this.d.db.query(
        `INSERT INTO email_events (provider_id, kind, email) VALUES ($1,$2,$3) ON CONFLICT (provider_id, kind, email) DO NOTHING RETURNING event_id`, [ev.providerId, ev.kind, email]);
      if (!fresh.rows.length) continue; // seen before
      if (ev.kind === 'BOUNCE_PERMANENT' || ev.kind === 'COMPLAINT') {
        await this.d.db.query(
          `INSERT INTO email_suppressions (email, reason, detail) VALUES ($1,$2,$3)
           ON CONFLICT (email) DO UPDATE SET last_seen_at = now(), hits = email_suppressions.hits + 1, reason = CASE WHEN EXCLUDED.reason = 'COMPLAINT' THEN 'COMPLAINT' ELSE email_suppressions.reason END`,
          [email, ev.kind === 'COMPLAINT' ? 'COMPLAINT' : 'HARD_BOUNCE', ev.detail]);
      }
      if (this.d.counters) {
        if (ev.kind === 'BOUNCE_PERMANENT') this.d.counters.bounced++;
        if (ev.kind === 'COMPLAINT') this.d.counters.complaints++;
      }
    }
    return 'RECORDED';
  }
}

/** Never sends to an address that bounced for good or complained, and counts what it does send. */
export function withSuppression(inner: EmailSender, db: Db, counters?: EmailCounters): EmailSender {
  return {
    async send(to, subject, body, attachments): Promise<SendResult> {
      const hit = await db.query<{ reason: string }>(`SELECT reason FROM email_suppressions WHERE email = lower($1)`, [to.trim()]);
      if (hit.rows[0]) return { ok: false, permanent: true, error: `SUPPRESSED: this address ${hit.rows[0].reason === 'COMPLAINT' ? 'reported our mail as spam' : 'bounced before'}` };
      const r = await inner.send(to, subject, body, attachments);
      if (r.ok && counters) counters.sent++;
      return r;
    },
  };
}
