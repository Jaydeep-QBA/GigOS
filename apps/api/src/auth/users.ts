import { isAdult, todayIST } from '@stageledger/domain';
import { NOTICE_VERSION, REQUIRED_PURPOSES, PURPOSES, type Purpose } from './consent.js';

/** Minimal database port. Satisfied by PGlite (tests) and a thin adapter over postgres.js (production). */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  /**
   * Run `fn` in a transaction as the restricted `app_user` role with `app.user_id` set, so Postgres row-level
   * security applies to every statement (US-00.05). All user-facing data access must go through this.
   */
  asUser<T>(userId: string, fn: (tx: Db) => Promise<T>): Promise<T>;
}

export class SignupError extends Error {
  constructor(readonly code: 'AGE_GATE' | 'CORE_CONSENT_REQUIRED' | 'ALREADY_REGISTERED' | 'INVALID_DOB') {
    super(code);
  }
}

export interface UserRow {
  user_id: string;
  phone_e164: string;
  stage_name: string | null;
  legal_name: string | null;
}

export interface SignupInput {
  phone: string;
  dob: string; // YYYY-MM-DD
  stageName?: string;
  legalName?: string;
  language: 'en' | 'hi';
  consents: Partial<Record<Purpose, boolean>>;
  ipHash: string | null;
  today?: string;
}

/** Runs as the system role: the user does not exist yet, so RLS-scoped access is impossible. */
export class UserRepo {
  constructor(private readonly db: Db) {}

  async findByPhone(phone: string): Promise<UserRow | undefined> {
    const r = await this.db.query<UserRow>(
      `SELECT user_id, phone_e164, stage_name, legal_name FROM users WHERE phone_e164 = $1 AND deleted_at IS NULL`,
      [phone],
    );
    return r.rows[0];
  }

  /**
   * Sign-up (US-00.02, 01.01, 01.02). Order matters: the age gate runs first so nothing about a minor — not even
   * the phone number — is stored. User, Personal workspace and the consent rows are written in ONE transaction.
   */
  async signup(input: SignupInput): Promise<UserRow> {
    const today = input.today ?? todayIST();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dob) || Number.isNaN(Date.parse(input.dob))) throw new SignupError('INVALID_DOB');
    if (!isAdult(input.dob, today)) throw new SignupError('AGE_GATE');
    if (!REQUIRED_PURPOSES.every((p) => input.consents[p] === true)) throw new SignupError('CORE_CONSENT_REQUIRED');

    try {
      return await this.signupTx(input);
    } catch (e) {
      // Defence in depth: the database trigger also enforces the age gate. Never surface it as a 500.
      if (/AGE_GATE/.test((e as Error).message ?? '')) throw new SignupError('AGE_GATE');
      throw e;
    }
  }

  private signupTx(input: SignupInput): Promise<UserRow> {
    return this.db.transaction(async (tx) => {
      if ((await tx.query(`SELECT 1 FROM users WHERE phone_e164 = $1`, [input.phone])).rows.length) throw new SignupError('ALREADY_REGISTERED');
      const u = await tx.query<UserRow>(
        `INSERT INTO users (phone_e164, stage_name, legal_name, dob) VALUES ($1, $2, $3, $4)
         RETURNING user_id, phone_e164, stage_name, legal_name`,
        [input.phone, input.stageName ?? null, input.legalName ?? null, input.dob],
      );
      const user = u.rows[0] as UserRow;
      const ws = await tx.query<{ workspace_id: string }>(
        `INSERT INTO workspaces (type, name, owner_user_id) VALUES ('SOLO', $1, $2) RETURNING workspace_id`,
        [`${input.stageName ?? input.legalName ?? 'My'} — personal`, user.user_id],
      );
      await tx.query(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'ROLE_SOLO')`, [
        (ws.rows[0] as { workspace_id: string }).workspace_id,
        user.user_id,
      ]);
      // Record an explicit decision for every purpose: granted ones as GRANTED, declined ones as WITHDRAWN.
      for (const p of PURPOSES) {
        await tx.query(
          `INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action, ip_hash)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [user.user_id, p, NOTICE_VERSION, input.language, input.consents[p] === true ? 'GRANTED' : 'WITHDRAWN', input.ipHash],
        );
      }
      return user;
    });
  }

  async consentState(userId: string): Promise<Record<Purpose, { granted: boolean; noticeVersion: string | null; at: string | null }>> {
    const r = await this.db.query<{ purpose_code: Purpose; action: string; notice_version: string; timestamp_utc: string | Date }>(
      `SELECT purpose_code, action, notice_version, timestamp_utc FROM current_consents WHERE user_id = $1`,
      [userId],
    );
    const out = {} as Record<Purpose, { granted: boolean; noticeVersion: string | null; at: string | null }>;
    for (const p of PURPOSES) out[p] = { granted: false, noticeVersion: null, at: null };
    for (const row of r.rows) {
      out[row.purpose_code] = { granted: row.action === 'GRANTED', noticeVersion: row.notice_version, at: new Date(row.timestamp_utc).toISOString() };
    }
    return out;
  }

  async setConsent(userId: string, purpose: Purpose, granted: boolean, language: 'en' | 'hi', ipHash: string | null): Promise<void> {
    await this.db.query(
      `INSERT INTO dpdp_consent_logs (user_id, purpose_code, notice_version, notice_language, action, ip_hash)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, purpose, NOTICE_VERSION, language, granted ? 'GRANTED' : 'WITHDRAWN', ipHash],
    );
    if (!granted) await this.db.query(`INSERT INTO rights_requests (user_id, kind, status, completed_at, detail) VALUES ($1,'WITHDRAWAL','DONE',now(),$2::jsonb)`, [userId, JSON.stringify({ purpose })]);
  }
}
