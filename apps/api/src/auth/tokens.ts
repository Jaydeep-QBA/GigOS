import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

/**
 * Access tokens are short-lived JWTs (15 min). Refresh tokens are opaque, stored only as a SHA-256, rotated on
 * every use, and a replayed (already-rotated) token revokes its whole family — a stolen refresh token cannot
 * be used quietly. The JWT `sub` drives Postgres RLS (`app.user_id`) and PowerSync sync rules.
 */

export interface TokenOptions {
  secret: string;
  accessTtlSeconds?: number;
  refreshTtlSeconds?: number;
  issuer?: string;
}

export interface RefreshRecord {
  hash: string;
  userId: string;
  familyId: string;
  expiresAt: number;
  usedAt: number | null;
  revoked: boolean;
}

export interface RefreshStore {
  put(rec: RefreshRecord): Promise<void>;
  find(hash: string): Promise<RefreshRecord | undefined>;
  markUsed(hash: string, at: number): Promise<void>;
  revokeFamily(familyId: string): Promise<void>;
}

export class MemoryRefreshStore implements RefreshStore {
  readonly rows = new Map<string, RefreshRecord>();
  async put(rec: RefreshRecord) {
    this.rows.set(rec.hash, rec);
  }
  async find(hash: string) {
    return this.rows.get(hash);
  }
  async markUsed(hash: string, at: number) {
    const r = this.rows.get(hash);
    if (r) r.usedAt = at;
  }
  async revokeFamily(familyId: string) {
    for (const r of this.rows.values()) if (r.familyId === familyId) r.revoked = true;
  }
}

export class AuthError extends Error {
  constructor(readonly code: 'INVALID_TOKEN' | 'REFRESH_REUSED' | 'EXPIRED') {
    super(code);
  }
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class TokenService {
  private readonly key: Uint8Array;
  private readonly o: Required<Omit<TokenOptions, 'secret'>>;
  constructor(
    private readonly refreshStore: RefreshStore,
    opts: TokenOptions,
  ) {
    this.key = new TextEncoder().encode(opts.secret);
    this.o = { accessTtlSeconds: 900, refreshTtlSeconds: 30 * 86_400, issuer: 'stageledger', ...opts };
  }

  private sign(claims: Record<string, unknown>, sub: string, ttlSeconds: number, now: number): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(sub)
      .setIssuer(this.o.issuer)
      .setIssuedAt(Math.floor(now / 1000))
      .setExpirationTime(Math.floor(now / 1000) + ttlSeconds)
      .sign(this.key);
  }

  async verify(token: string, kind: 'access' | 'signup', now: number = Date.now()): Promise<{ sub: string }> {
    try {
      const { payload } = await jwtVerify(token, this.key, { issuer: this.o.issuer, algorithms: ['HS256'], currentDate: new Date(now) });
      if (payload['kind'] !== kind || typeof payload.sub !== 'string') throw new AuthError('INVALID_TOKEN');
      return { sub: payload.sub };
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError((e as { code?: string }).code === 'ERR_JWT_EXPIRED' ? 'EXPIRED' : 'INVALID_TOKEN');
    }
  }

  /** Short-lived proof that this phone passed OTP, used only to complete sign-up (10 min). */
  signupToken(phone: string, now: number = Date.now()): Promise<string> {
    return this.sign({ kind: 'signup' }, phone, 600, now);
  }

  async issue(userId: string, now: number = Date.now(), familyId: string = randomBytes(12).toString('hex')) {
    const accessToken = await this.sign({ kind: 'access' }, userId, this.o.accessTtlSeconds, now);
    const refreshToken = randomBytes(32).toString('base64url');
    await this.refreshStore.put({
      hash: sha(refreshToken),
      userId,
      familyId,
      expiresAt: now + this.o.refreshTtlSeconds * 1000,
      usedAt: null,
      revoked: false,
    });
    return { accessToken, refreshToken, expiresInSeconds: this.o.accessTtlSeconds };
  }

  async rotate(refreshToken: string, now: number = Date.now()) {
    const rec = await this.refreshStore.find(sha(refreshToken));
    if (!rec || rec.revoked) throw new AuthError('INVALID_TOKEN');
    if (rec.usedAt !== null) {
      await this.refreshStore.revokeFamily(rec.familyId);
      throw new AuthError('REFRESH_REUSED');
    }
    if (rec.expiresAt <= now) throw new AuthError('EXPIRED');
    await this.refreshStore.markUsed(rec.hash, now);
    return this.issue(rec.userId, now, rec.familyId);
  }
}
