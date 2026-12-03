import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Phone OTP (US-00.01). Codes are 6 digits, valid 5 minutes, stored only as an HMAC, never logged.
 * 5 wrong attempts lock the number for 15 minutes; more than 5 codes requested per hour is refused.
 * The numbers are assumptions pending OQ-17 and are constructor options, not constants.
 */

export interface OtpRecord {
  codeHmac: string | null;
  expiresAt: number;
  attempts: number;
  lockedUntil: number;
  requestTimes: number[];
}

export interface OtpStore {
  get(phone: string): Promise<OtpRecord | undefined>;
  set(phone: string, rec: OtpRecord): Promise<void>;
}

/** Dev/test store. Production uses Redis (ElastiCache in ap-south-1) with the same shape and a TTL. */
export class MemoryOtpStore implements OtpStore {
  private readonly m = new Map<string, OtpRecord>();
  async get(phone: string) {
    return this.m.get(phone);
  }
  async set(phone: string, rec: OtpRecord) {
    this.m.set(phone, rec);
  }
}

export type DeliveryResult = 'sent' | 'failed';

export interface OtpSender {
  /** WhatsApp Authentication template (primary). 'failed' means Meta rejected it or the webhook reported failure. */
  whatsapp(phone: string, code: string): Promise<DeliveryResult>;
  /** DLT-registered SMS (MSG91 / QuickAuth). */
  sms(phone: string, code: string): Promise<DeliveryResult>;
}

export class OtpError extends Error {
  constructor(
    readonly code: 'RATE_LIMITED' | 'LOCKED' | 'INVALID' | 'DELIVERY_FAILED',
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
  }
}

export interface OtpOptions {
  secret: string;
  ttlMs?: number;
  maxAttempts?: number;
  lockMs?: number;
  maxRequestsPerHour?: number;
  /** LOCAL DEVELOPMENT ONLY: any code is accepted. The dev server turns this on; production wiring must never set it. */
  acceptAnyCode?: boolean;
  /** Fall back to SMS if WhatsApp has not confirmed within this time (FRD §6: 15 s). */
  whatsappTimeoutMs?: number;
}

export class OtpService {
  private readonly o: Required<OtpOptions>;
  constructor(
    private readonly store: OtpStore,
    private readonly sender: OtpSender,
    opts: OtpOptions,
  ) {
    this.o = { ttlMs: 5 * 60_000, maxAttempts: 5, lockMs: 15 * 60_000, maxRequestsPerHour: 5, whatsappTimeoutMs: 15_000, acceptAnyCode: false, ...opts };
  }

  private hmac(phone: string, code: string): string {
    return createHmac('sha256', this.o.secret).update(`${phone}:${code}`).digest('hex');
  }

  async request(phone: string, now: number = Date.now()): Promise<{ channel: 'WHATSAPP' | 'SMS'; expiresInSeconds: number }> {
    const rec: OtpRecord = (await this.store.get(phone)) ?? { codeHmac: null, expiresAt: 0, attempts: 0, lockedUntil: 0, requestTimes: [] };
    if (rec.lockedUntil > now) throw new OtpError('LOCKED', Math.ceil((rec.lockedUntil - now) / 1000));
    const recent = rec.requestTimes.filter((t) => now - t < 3_600_000);
    if (recent.length >= this.o.maxRequestsPerHour) {
      throw new OtpError('RATE_LIMITED', Math.ceil(((recent[0] as number) + 3_600_000 - now) / 1000));
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.store.set(phone, {
      codeHmac: this.hmac(phone, code),
      expiresAt: now + this.o.ttlMs,
      attempts: 0,
      lockedUntil: 0,
      requestTimes: [...recent, now],
    });

    let channel: 'WHATSAPP' | 'SMS' = 'WHATSAPP';
    let result: DeliveryResult;
    try {
      result = await Promise.race([
        this.sender.whatsapp(phone, code),
        new Promise<DeliveryResult>((res) => setTimeout(() => res('failed'), this.o.whatsappTimeoutMs)),
      ]);
    } catch {
      result = 'failed';
    }
    if (result === 'failed') {
      channel = 'SMS';
      let sms: DeliveryResult;
      try {
        sms = await this.sender.sms(phone, code);
      } catch {
        sms = 'failed';
      }
      if (sms === 'failed') throw new OtpError('DELIVERY_FAILED');
    }
    return { channel, expiresInSeconds: Math.round(this.o.ttlMs / 1000) };
  }

  /** Consumes the code on success so it can never be replayed. */
  async verify(phone: string, code: string, now: number = Date.now()): Promise<void> {
    if (this.o.acceptAnyCode) return; // local development only
    const rec = await this.store.get(phone);
    if (!rec) throw new OtpError('INVALID');
    if (rec.lockedUntil > now) throw new OtpError('LOCKED', Math.ceil((rec.lockedUntil - now) / 1000));
    if (!rec.codeHmac || rec.expiresAt <= now) throw new OtpError('INVALID');

    const given = Buffer.from(this.hmac(phone, code), 'hex');
    const want = Buffer.from(rec.codeHmac, 'hex');
    if (given.length === want.length && timingSafeEqual(given, want)) {
      await this.store.set(phone, { ...rec, codeHmac: null, attempts: 0 });
      return;
    }
    const attempts = rec.attempts + 1;
    if (attempts >= this.o.maxAttempts) {
      await this.store.set(phone, { ...rec, codeHmac: null, attempts: 0, lockedUntil: now + this.o.lockMs });
      throw new OtpError('LOCKED', Math.ceil(this.o.lockMs / 1000));
    }
    await this.store.set(phone, { ...rec, attempts });
    throw new OtpError('INVALID');
  }
}
