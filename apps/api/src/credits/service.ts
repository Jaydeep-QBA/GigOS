import { createHash, randomBytes } from 'node:crypto';
import fontkit from '@pdf-lib/fontkit';
import { formatDateIN, formatTimeIST } from '@stageledger/domain';
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import { normalizePhone } from '../auth/phone.js';
import { OtpError, type OtpService } from '../auth/otp.js';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { draw, loadFonts, wrap, type Face } from '../invoicing/pdf.js';
import type { EmailSender, WhatsAppSender } from '../notify/senders.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export const COSIGN_LINK_DAYS = 7;
export const RIGHTS_WORDS = { WORK_FOR_HIRE: 'Work for hire (credit is mandatory)', PERFORMER_ROYALTY_RETAINED: 'Performer royalty retained' } as const;
export type RightsType = keyof typeof RIGHTS_WORDS;

export interface LineInput {
  musicianUserId?: string | null;
  legalName: string;
  stageName?: string | null;
  role: string;
  ipiId?: string | null;
  iprsId?: string | null;
  isamraId?: string | null;
  rightsType: RightsType;
  publishingPct?: number | null;
  feePaise: number;
}
export interface SheetInput {
  trackTitle: string;
  composer?: string | null;
  producerName?: string | null;
  producerPhone?: string | null;
  producerEmail?: string | null;
  label?: string | null;
  studio?: string | null;
  lines: LineInput[];
}
export interface Line extends Required<Omit<LineInput, 'musicianUserId'>> { id: string; musicianUserId: string | null }
export interface Sheet {
  id: string; gigId: string; workspaceId: string; version: number; status: string; trackTitle: string; composer: string | null; producerName: string | null; producerPhone: string | null;
  producerEmail: string | null; label: string | null; studio: string | null; sessionDate: string; cosignedAt: string | null; signerName: string | null; disputeComment: string | null; requestedAt: string | null;
  lines: Line[];
}
export interface DiscographyItem {
  sheetId: string; trackTitle: string; role: string; rightsType: RightsType; publishingPct: number | null; sessionDate: string; producerName: string | null; label: string | null; studio: string | null;
  workspaceName: string; cosignedAt: string; ipiId: string | null; iprsId: string | null; isamraId: string | null;
}

interface SheetRow {
  id: string; gig: string; ws: string; version: number; status: string; track: string; composer: string | null; pname: string | null; pphone: string | null; pemail: string | null; label: string | null;
  studio: string | null; date: string; signed: string | null; signer: string | null; dispute: string | null; requested: string | null;
}
interface LineRow { id: string; sheet: string; user: string | null; legal: string; stage: string | null; role: string; ipi: string | null; iprs: string | null; isamra: string | null; rights: RightsType; pct: string | null; fee: string }

const SHEET_COLS = `s.sheet_id AS id, s.gig_id AS gig, s.workspace_id AS ws, s.version, s.status, s.track_title AS track, s.composer, s.producer_name AS pname, s.producer_phone AS pphone, s.producer_email AS pemail,
  s.label, s.studio, to_char(s.session_date, 'YYYY-MM-DD') AS date, to_char(s.cosigned_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS signed, s.signer_name AS signer,
  s.dispute_comment AS dispute, to_char(s.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS requested`;
const LINE_COLS = `l.line_id AS id, l.sheet_id AS sheet, l.musician_user_id AS "user", l.legal_name AS legal, l.stage_name AS stage, l.role, l.ipi_id AS ipi, l.iprs_id AS iprs, l.isamra_id AS isamra, l.rights_type AS rights, l.publishing_pct::text AS pct, l.fee_paise::text AS fee`;

const toLine = (l: LineRow): Line => ({
  id: l.id, musicianUserId: l.user, legalName: l.legal, stageName: l.stage ?? '', role: l.role, ipiId: l.ipi ?? '', iprsId: l.iprs ?? '', isamraId: l.isamra ?? '', rightsType: l.rights,
  publishingPct: l.pct === null ? (null as never) : Number(l.pct), feePaise: Number(l.fee),
});
const toSheet = (s: SheetRow, lines: LineRow[]): Sheet => ({
  id: s.id, gigId: s.gig, workspaceId: s.ws, version: s.version, status: s.status, trackTitle: s.track, composer: s.composer, producerName: s.pname, producerPhone: s.pphone, producerEmail: s.pemail,
  label: s.label, studio: s.studio, sessionDate: s.date, cosignedAt: s.signed, signerName: s.signer, disputeComment: s.dispute, requestedAt: s.requested, lines: lines.filter((l) => l.sheet === s.id).map(toLine),
});
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

export interface CreditNotifiers { email: EmailSender | null; whatsapp: WhatsAppSender | null }

/** Studio session credit sheets: drafted by the artist, co-signed by the producer with a mobile OTP, kept forever in each musician's discography (US-10.01 to 10.03). */
export class CreditService {
  constructor(
    private readonly db: Db,
    private readonly store: EvidenceStore,
    private readonly otp: OtpService | null,
    private readonly notify: CreditNotifiers,
    private readonly publicBaseUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---- drafting (US-10.01) ------------------------------------------------------------------------------------

  private async load(tx: Db, where: string, params: unknown[]): Promise<Sheet[]> {
    const s = await tx.query<SheetRow>(`SELECT ${SHEET_COLS} FROM credit_sheets s WHERE ${where} ORDER BY s.track_title, s.version`, params);
    if (!s.rows.length) return [];
    const l = await tx.query<LineRow>(`SELECT ${LINE_COLS} FROM credit_sheet_lines l WHERE l.sheet_id = ANY($1::uuid[]) ORDER BY l.legal_name, l.line_id`, [s.rows.map((r) => r.id)]);
    return s.rows.map((r) => toSheet(r, l.rows));
  }

  private async gigFacts(tx: Db, gigId: string) {
    const g = await tx.query<{ ws: string; title: string; category: string; date: string; venue: string | null; manager: boolean }>(
      `SELECT workspace_id AS ws, title, category, to_char(event_date, 'YYYY-MM-DD') AS date, venue_name AS venue, app.can_manage(workspace_id) AS manager FROM gigs WHERE gig_id = $1`, [gigId]);
    const x = g.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    if (!x.manager) throw new WsError('FORBIDDEN');
    return x;
  }

  /** The sheets of a studio session. The first time, a draft is made from the lineup with each person's own IDs filled in where we hold them. */
  forGig(userId: string, gigId: string): Promise<Sheet[]> {
    return this.db.asUser(userId, async (tx) => {
      const gig = await this.gigFacts(tx, gigId);
      if (gig.category !== 'STUDIO_SESSION') return [];
      let sheets = await this.load(tx, 's.gig_id = $1', [gigId]);
      if (!sheets.length) {
        const line = await tx.query<{ user: string; name: string | null; legal: string | null; role: string }>(
          `SELECT s.user_id AS "user", d.stage_name AS name, d.legal_name AS legal, s.role_label AS role FROM gig_lineup_splits s LEFT JOIN member_directory d ON d.user_id = s.user_id AND d.workspace_id = s.workspace_id
           WHERE s.gig_id = $1 AND s.offer_status NOT IN ('DECLINED', 'SUB_CASCADED') ORDER BY s.role_label, s.split_id`, [gigId]);
        const me = await tx.query<{ iprs: string | null; isamra: string | null }>(`SELECT iprs_id AS iprs, isamra_id AS isamra FROM users WHERE user_id = $1`, [userId]);
        const id = await this.insertSheet(tx, userId, gig.ws, gigId, gig.date, 1, null, {
          trackTitle: gig.title, studio: gig.venue,
          lines: line.rows.map((r) => ({
            musicianUserId: r.user, legalName: r.legal ?? r.name ?? 'Name to confirm', stageName: r.name, role: r.role, rightsType: 'WORK_FOR_HIRE' as const, feePaise: 0,
            iprsId: r.user === userId ? me.rows[0]?.iprs ?? null : null, isamraId: r.user === userId ? me.rows[0]?.isamra ?? null : null,
          })),
        });
        sheets = await this.load(tx, 's.sheet_id = $1', [id]);
      }
      return sheets;
    }).catch(mapDbError);
  }

  private validate(input: SheetInput): void {
    if (!clean(input.trackTitle)) throw new WsError('INVALID', 'Give the track a title');
    for (const l of input.lines) {
      if (!clean(l.legalName) || !clean(l.role)) throw new WsError('INVALID', 'Every musician needs a legal name and a role');
      if (l.rightsType === 'WORK_FOR_HIRE' && l.publishingPct != null && l.publishingPct !== 0) throw new WsError('INVALID', 'A work-for-hire credit has no publishing share');
    }
  }

  private async insertSheet(tx: Db, userId: string, ws: string, gigId: string, date: string, version: number, supersedes: string | null, input: SheetInput): Promise<string> {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO credit_sheets (workspace_id, gig_id, version, supersedes, track_title, composer, producer_name, producer_phone, producer_email, label, studio, session_date, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING sheet_id AS id`,
      [ws, gigId, version, supersedes, input.trackTitle.trim(), clean(input.composer), clean(input.producerName), clean(input.producerPhone), clean(input.producerEmail), clean(input.label), clean(input.studio), date, userId]);
    const id = r.rows[0]!.id;
    await this.putLines(tx, ws, id, input.lines);
    return id;
  }

  private async putLines(tx: Db, ws: string, sheetId: string, lines: LineInput[]): Promise<void> {
    for (const l of lines) {
      await tx.query(
        `INSERT INTO credit_sheet_lines (sheet_id, workspace_id, musician_user_id, legal_name, stage_name, role, ipi_id, iprs_id, isamra_id, rights_type, publishing_pct, fee_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [sheetId, ws, l.musicianUserId ?? null, l.legalName.trim(), clean(l.stageName), l.role.trim(), clean(l.ipiId), clean(l.iprsId), clean(l.isamraId), l.rightsType, l.publishingPct ?? null, l.feePaise]);
    }
  }

  /** Add another track to the session. */
  addTrack(userId: string, gigId: string, input: SheetInput): Promise<Sheet> {
    this.validate(input);
    return this.db.asUser(userId, async (tx) => {
      const gig = await this.gigFacts(tx, gigId);
      if (gig.category !== 'STUDIO_SESSION') throw new WsError('INVALID', 'Credit sheets are for studio sessions');
      const dup = await tx.query(`SELECT 1 FROM credit_sheets WHERE gig_id = $1 AND lower(track_title) = lower($2)`, [gigId, input.trackTitle.trim()]);
      if (dup.rows.length) throw new WsError('DUPLICATE', 'This session already has a sheet for that track');
      const id = await this.insertSheet(tx, userId, gig.ws, gigId, gig.date, 1, null, input);
      return (await this.load(tx, 's.sheet_id = $1', [id]))[0]!;
    }).catch(mapDbError);
  }

  /** Edit a draft (or a disputed sheet, which goes back to draft). Anything already sent or signed is locked. */
  update(userId: string, sheetId: string, input: SheetInput): Promise<Sheet> {
    this.validate(input);
    return this.db.asUser(userId, async (tx) => {
      const cur = await tx.query<{ status: string; ws: string }>(`SELECT status, workspace_id AS ws FROM credit_sheets WHERE sheet_id = $1`, [sheetId]);
      const s = cur.rows[0];
      if (!s) throw new WsError('NOT_FOUND');
      if (!(await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [s.ws])).rows[0]?.ok) throw new WsError('FORBIDDEN');
      if (s.status !== 'DRAFT' && s.status !== 'DISPUTED') throw new WsError('INVALID', s.status === 'CO_SIGNED' ? 'A co-signed sheet cannot be changed. Make a new version instead.' : 'This sheet is with the producer. It cannot be changed now.');
      await tx.query(`UPDATE credit_sheets SET track_title = $2, composer = $3, producer_name = $4, producer_phone = $5, producer_email = $6, label = $7, studio = $8, status = 'DRAFT', dispute_comment = NULL WHERE sheet_id = $1`,
        [sheetId, input.trackTitle.trim(), clean(input.composer), clean(input.producerName), clean(input.producerPhone), clean(input.producerEmail), clean(input.label), clean(input.studio)]);
      await tx.query(`DELETE FROM credit_sheet_lines WHERE sheet_id = $1`, [sheetId]);
      await this.putLines(tx, s.ws, sheetId, input.lines);
      return (await this.load(tx, 's.sheet_id = $1', [sheetId]))[0]!;
    }).catch(mapDbError);
  }

  /** A co-signed sheet is never edited: copy it into a new draft that needs its own co-signature (US-10.02 AC-4). */
  newVersion(userId: string, sheetId: string): Promise<Sheet> {
    return this.db.asUser(userId, async (tx) => {
      const s = (await this.load(tx, 's.sheet_id = $1', [sheetId]))[0];
      if (!s) throw new WsError('NOT_FOUND');
      if (!(await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [s.workspaceId])).rows[0]?.ok) throw new WsError('FORBIDDEN');
      if (s.status !== 'CO_SIGNED') throw new WsError('INVALID', 'Only a co-signed sheet needs a new version');
      const open = await tx.query(`SELECT 1 FROM credit_sheets WHERE supersedes = $1`, [sheetId]);
      if (open.rows.length) throw new WsError('DUPLICATE', 'A new version of this sheet is already being prepared');
      const id = await this.insertSheet(tx, userId, s.workspaceId, s.gigId, s.sessionDate, s.version + 1, sheetId, {
        trackTitle: s.trackTitle, composer: s.composer, producerName: s.producerName, producerPhone: s.producerPhone, producerEmail: s.producerEmail, label: s.label, studio: s.studio,
        lines: s.lines.map((l) => ({ ...l, publishingPct: l.publishingPct })),
      });
      return (await this.load(tx, 's.sheet_id = $1', [id]))[0]!;
    }).catch(mapDbError);
  }

  // ---- asking the producer (US-10.02) -------------------------------------------------------------------------

  async requestCosign(userId: string, sheetId: string, channel: 'WHATSAPP' | 'EMAIL'): Promise<{ status: string; link: string; expiresAt: string }> {
    const token = randomBytes(24).toString('base64url');
    const expires = new Date(this.now().getTime() + COSIGN_LINK_DAYS * 86_400_000);
    const s = await this.db.asUser(userId, async (tx) => {
      const sheet = (await this.load(tx, 's.sheet_id = $1', [sheetId]))[0];
      if (!sheet) throw new WsError('NOT_FOUND');
      if (!(await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [sheet.workspaceId])).rows[0]?.ok) throw new WsError('FORBIDDEN');
      if (sheet.status !== 'DRAFT' && sheet.status !== 'AWAITING_PRODUCER') throw new WsError('INVALID', sheet.status === 'CO_SIGNED' ? 'Already co-signed' : 'Fix the sheet first');
      if (!sheet.lines.length) throw new WsError('INVALID', 'Add at least one musician first');
      if (!sheet.producerName) throw new WsError('INVALID', 'Add the producer’s name first');
      if (!normalizePhone(sheet.producerPhone ?? '')) throw new WsError('INVALID', 'Add the producer’s mobile number: they sign with a code sent to it');
      if (channel === 'EMAIL' && !sheet.producerEmail) throw new WsError('INVALID', 'Add the producer’s email address first');
      await tx.query(`UPDATE credit_sheets SET status = 'AWAITING_PRODUCER', token_hash = $2, token_expires_at = $3, requested_at = $4, requested_via = $5 WHERE sheet_id = $1`, [sheetId, hashToken(token), expires.toISOString(), this.now().toISOString(), channel]);
      return sheet;
    }).catch(mapDbError);

    const link = `${this.publicBaseUrl.replace(/\/$/, '')}/c/${token}`;
    const phone = normalizePhone(s.producerPhone ?? '')!;
    let ok = false;
    if (channel === 'WHATSAPP') {
      if (this.notify.whatsapp) ok = (await this.notify.whatsapp.sendTemplate(phone, 'credit_cosign_v1', [s.producerName ?? 'there', s.trackTitle, link])).ok;
    } else if (this.notify.email) {
      ok = (await this.notify.email.send(s.producerEmail!, `Please co-sign the session credits for "${s.trackTitle}"`,
        `Hello ${s.producerName},\n\nPlease check the credit sheet for "${s.trackTitle}" and co-sign it with a code we send to your mobile phone. No account is needed.\n\n${link}\n\nThe link works for ${COSIGN_LINK_DAYS} days.`)).ok;
    }
    if (!ok) {
      await this.db.asUser(userId, (tx) => tx.query(`UPDATE credit_sheets SET status = 'DRAFT', token_hash = NULL, token_expires_at = NULL WHERE sheet_id = $1`, [sheetId])).catch(mapDbError);
      throw new WsError('INVALID', `The request could not be sent by ${channel === 'EMAIL' ? 'email' : 'WhatsApp'}. Try the other way or check the contact details.`);
    }
    return { status: 'AWAITING_PRODUCER', link, expiresAt: expires.toISOString() };
  }

  // ---- the producer's side (no account) -----------------------------------------------------------------------

  private async byToken(tx: Db, token: string): Promise<Sheet & { workspaceName: string }> {
    const h = hashToken(token);
    const r = await tx.query<{ id: string; exp: string }>(`SELECT sheet_id AS id, token_expires_at::text AS exp FROM credit_sheets WHERE token_hash = $1 AND status = 'AWAITING_PRODUCER' FOR UPDATE`, [h]);
    const x = r.rows[0];
    if (!x || new Date(x.exp).getTime() < this.now().getTime()) throw new WsError('NOT_FOUND', 'This link is no longer valid. Ask the artist for a new one.');
    const sheet = (await this.load(tx, 's.sheet_id = $1', [x.id]))[0]!;
    const w = await tx.query<{ name: string }>(`SELECT name FROM workspaces WHERE workspace_id = $1`, [sheet.workspaceId]);
    return { ...sheet, workspaceName: w.rows[0]?.name ?? '' };
  }

  /** What the producer sees. Fees and the producer's own contact details are left out. */
  async publicView(token: string) {
    const s = await this.db.transaction((tx) => this.byToken(tx, token)).catch(mapDbError);
    return {
      trackTitle: s.trackTitle, composer: s.composer, producerName: s.producerName, label: s.label, studio: s.studio, sessionDate: s.sessionDate, workspaceName: s.workspaceName, version: s.version,
      lines: s.lines.map((l) => ({ legalName: l.legalName, stageName: l.stageName, role: l.role, ipiId: l.ipiId, iprsId: l.iprsId, isamraId: l.isamraId, rights: RIGHTS_WORDS[l.rightsType], publishingPct: l.publishingPct })),
      phoneHint: s.producerPhone ? `•••• ${s.producerPhone.slice(-4)}` : null,
    };
  }

  async publicOtp(token: string): Promise<{ sentTo: string; expiresInSeconds: number }> {
    if (!this.otp) throw new WsError('INVALID', 'Signing by code is not set up');
    const s = await this.db.transaction((tx) => this.byToken(tx, token)).catch(mapDbError);
    const phone = normalizePhone(s.producerPhone ?? '');
    if (!phone) throw new WsError('INVALID', 'No mobile number is on file for the producer');
    try {
      const r = await this.otp.request(phone, this.now().getTime());
      return { sentTo: `•••• ${phone.slice(-4)}`, expiresInSeconds: r.expiresInSeconds };
    } catch (e) {
      if (e instanceof OtpError) throw new WsError('INVALID', e.code === 'DELIVERY_FAILED' ? 'We could not send the code. Try again in a minute.' : 'Too many tries. Please wait a little and try again.');
      throw e;
    }
  }

  /** The producer signs with the code sent to their phone: records who, when, and hashes the PDF and the data into the vault. */
  async publicSign(token: string, p: { code: string; name: string }): Promise<{ status: 'CO_SIGNED'; cosignedAt: string; sha256: string }> {
    if (!this.otp) throw new WsError('INVALID', 'Signing by code is not set up');
    const name = p.name.trim();
    if (!name) throw new WsError('INVALID', 'Type your full name to sign');
    const peek = await this.db.transaction((tx) => this.byToken(tx, token)).catch(mapDbError);
    const phone = normalizePhone(peek.producerPhone ?? '')!;
    try {
      await this.otp.verify(phone, p.code.trim(), this.now().getTime());
    } catch (e) {
      if (e instanceof OtpError) throw new WsError('INVALID', e.code === 'LOCKED' ? 'Too many wrong codes. Please wait and try again.' : 'That code is not right or has expired.');
      throw e;
    }
    const at = this.now();
    const done = await this.db.transaction(async (tx) => {
      const s = await this.byToken(tx, token);
      const meta = JSON.stringify({
        schema: 'stageledger.credit-sheet.v1', sheetId: s.id, version: s.version, gigId: s.gigId, trackTitle: s.trackTitle, composer: s.composer, producer: s.producerName, label: s.label, studio: s.studio, sessionDate: s.sessionDate,
        cosignedAt: at.toISOString(), signer: { name, phone },
        lines: s.lines.map((l) => ({ legalName: l.legalName, stageName: l.stageName, role: l.role, ipi: l.ipiId, iprs: l.iprsId, isamra: l.isamraId, rightsType: l.rightsType, publishingPct: l.publishingPct, feePaise: l.feePaise })),
      }, null, 2) + '\n';
      const metaBytes = new TextEncoder().encode(meta);
      const pdf = await renderCreditPdf(s, { name, at });
      const base = `credits/${s.workspaceId}/${s.id}`;
      await this.store.putOnce(`${base}.pdf`, pdf);
      await this.store.putOnce(`${base}.json`, metaBytes);
      const pdfSha = sha256Hex(pdf);
      const metaSha = sha256Hex(metaBytes);
      for (const [key, bytes, type, sha, kind] of [[`${base}.pdf`, pdf, 'application/pdf', pdfSha, 'CREDIT_SHEET_PDF'], [`${base}.json`, metaBytes, 'application/json', metaSha, 'CREDIT_SHEET_DATA']] as const) {
        await tx.query(
          `INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status) VALUES ($1,$2,'MAGIC_LINK',$3,$4,$5,$6,$7::jsonb,'APPROVED')`,
          [s.workspaceId, s.gigId, key, sha, type, bytes.length, JSON.stringify({ kind, sheetId: s.id, signer: name })]);
      }
      await tx.query(`UPDATE credit_sheets SET status = 'CO_SIGNED', signer_name = $2, signer_phone = $3, cosigned_at = $4, pdf_key = $5, pdf_sha256 = $6, meta_sha256 = $7, token_hash = NULL, token_expires_at = NULL WHERE sheet_id = $1`,
        [s.id, name, phone, at.toISOString(), `${base}.pdf`, pdfSha, metaSha]);
      await tx.query(`UPDATE credit_sheets SET status = 'SUPERSEDED' WHERE sheet_id = (SELECT supersedes FROM credit_sheets WHERE sheet_id = $1)`, [s.id]);
      const people = await tx.query<{ phone: string }>(`SELECT DISTINCT u.phone_e164 AS phone FROM credit_sheet_lines l JOIN users u ON u.user_id = l.musician_user_id WHERE l.sheet_id = $1`, [s.id]);
      return { s, pdfSha, people: people.rows.map((x) => x.phone) };
    }).catch(mapDbError);
    // Tell every listed musician who has an account. A failed message never undoes the signature.
    if (this.notify.whatsapp) {
      for (const to of done.people) await this.notify.whatsapp.sendTemplate(to, 'credit_cosigned_v1', [done.s.trackTitle, done.s.producerName ?? 'the producer']).catch(() => undefined);
    }
    return { status: 'CO_SIGNED', cosignedAt: at.toISOString(), sha256: done.pdfSha };
  }

  async publicDispute(token: string, comment: string): Promise<void> {
    const c = comment.trim();
    if (!c) throw new WsError('INVALID', 'Tell the artist what needs to change');
    await this.db.transaction(async (tx) => {
      const s = await this.byToken(tx, token);
      await tx.query(`UPDATE credit_sheets SET status = 'DISPUTED', dispute_comment = $2, token_hash = NULL, token_expires_at = NULL WHERE sheet_id = $1`, [s.id, c.slice(0, 1000)]);
    }).catch(mapDbError);
  }

  // ---- my discography (US-10.03) ------------------------------------------------------------------------------

  discography(userId: string): Promise<DiscographyItem[]> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{
        sheet: string; track: string; role: string; rights: RightsType; pct: string | null; date: string; producer: string | null; label: string | null; studio: string | null; ws: string; signed: string;
        ipi: string | null; iprs: string | null; isamra: string | null;
      }>(
        `SELECT s.sheet_id AS sheet, s.track_title AS track, l.role, l.rights_type AS rights, l.publishing_pct::text AS pct, to_char(s.session_date, 'YYYY-MM-DD') AS date, s.producer_name AS producer, s.label, s.studio,
                COALESCE((SELECT w.name FROM workspaces w WHERE w.workspace_id = s.workspace_id), '') AS ws, to_char(s.cosigned_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS signed, l.ipi_id AS ipi, l.iprs_id AS iprs, l.isamra_id AS isamra
         FROM credit_sheet_lines l JOIN credit_sheets s ON s.sheet_id = l.sheet_id
         WHERE l.musician_user_id = $1 AND s.status = 'CO_SIGNED' ORDER BY s.session_date DESC, s.track_title`, [userId]);
      return r.rows.map((x) => ({
        sheetId: x.sheet, trackTitle: x.track, role: x.role, rightsType: x.rights, publishingPct: x.pct === null ? null : Number(x.pct), sessionDate: x.date, producerName: x.producer, label: x.label, studio: x.studio,
        workspaceName: x.ws, cosignedAt: x.signed, ipiId: x.ipi, iprsId: x.iprs, isamraId: x.isamra,
      }));
    }).catch(mapDbError);
  }

  /** The structured file for IPRS or ISAMRA submissions. */
  async discographyCsv(userId: string): Promise<string> {
    const rows = await this.discography(userId);
    const cell = (v: unknown) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Track', 'Role', 'IPI', 'IPRS ID', 'ISAMRA ID', 'Rights type', 'Publishing %', 'Session date', 'Studio', 'Producer', 'Label', 'Co-signed (UTC)'];
    return [head.join(','), ...rows.map((r) => [r.trackTitle, r.role, r.ipiId, r.iprsId, r.isamraId, r.rightsType, r.publishingPct, r.sessionDate, r.studio, r.producerName, r.label, r.cosignedAt].map(cell).join(','))].join('\n') + '\n';
  }

  /** The co-signed PDF, for the managers of the workspace and for every musician named on it. */
  async pdf(userId: string, sheetId: string): Promise<{ bytes: Uint8Array; name: string }> {
    const s = await this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ key: string | null; track: string; version: number }>(`SELECT pdf_key AS key, track_title AS track, version FROM credit_sheets WHERE sheet_id = $1 AND status IN ('CO_SIGNED', 'SUPERSEDED')`, [sheetId]);
      return r.rows[0];
    }).catch(mapDbError);
    if (!s?.key) throw new WsError('NOT_FOUND', 'No co-signed sheet');
    const bytes = await this.store.get(s.key);
    return { bytes, name: `Credits_${s.track.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}_v${s.version}.pdf` };
  }
}

/** The co-signed credit sheet. Deterministic: the same sheet and signature always give the same bytes. */
export async function renderCreditPdf(s: Sheet & { workspaceName?: string }, signed: { name: string; at: Date }): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Session credit sheet: ${s.trackTitle}`);
  pdf.setProducer('StageLedger');
  pdf.setCreationDate(signed.at);
  pdf.setModificationDate(signed.at);
  const reg: Face = { base: await pdf.embedFont(fx.latin, { subset: true }), rupee: await pdf.embedFont(fx.ext, { subset: true }) };
  const bold: Face = { base: await pdf.embedFont(fx.latinBold, { subset: true }), rupee: await pdf.embedFont(fx.extBold, { subset: true }) };
  const M = 50;
  const max = 595 - 2 * M;
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.4, 0.42, 0.47);
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = pdf.addPage([595, 842]); y = 790; };
  const para = (face: Face, text: string, size: number, gap = 6, color = ink, indent = 0) => {
    for (const line of wrap(face, text, size, max - indent)) {
      if (y < 60) newPage();
      draw(page, face, line, M + indent, y, size, color);
      y -= size + 3;
    }
    y -= gap;
  };
  newPage();
  para(bold, 'Studio session credit sheet', 16, 4);
  para(reg, `Version ${s.version}. Co-signed by the producer. Any change needs a new version and a new co-signature.`, 9, 12, muted);
  para(bold, s.trackTitle, 13, 4);
  para(reg, `Session date: ${formatDateIN(s.sessionDate)}${s.studio ? `. Studio: ${s.studio}` : ''}`, 10, 1);
  if (s.composer) para(reg, `Composer: ${s.composer}`, 10, 1);
  para(reg, `Producer: ${s.producerName ?? ''}${s.label ? `. Label: ${s.label}` : ''}`, 10, 12);
  para(bold, 'Musicians and rights', 11, 6);
  s.lines.forEach((l, n) => {
    para(bold, `${n + 1}. ${l.legalName}${l.stageName && l.stageName !== l.legalName ? ` (${l.stageName})` : ''}: ${l.role}`, 10, 2);
    para(reg, `${RIGHTS_WORDS[l.rightsType]}${l.publishingPct != null && l.publishingPct > 0 ? `. Publishing share ${l.publishingPct}%` : ''}`, 9.5, 1, ink, 12);
    const ids = [l.ipiId && `IPI ${l.ipiId}`, l.iprsId && `IPRS ${l.iprsId}`, l.isamraId && `ISAMRA ${l.isamraId}`].filter(Boolean).join('   ');
    para(reg, ids || 'No society IDs given', 9, 6, muted, 12);
  });
  y -= 6;
  para(bold, 'Co-signature', 11, 4);
  para(reg, `Signed by ${signed.name} on ${formatDateIN(signed.at.toISOString())} at ${formatTimeIST(signed.at)}, confirmed with a one-time code sent to the producer's mobile number.`, 9.5, 2);
  para(reg, `Sheet ID ${s.id}`, 8.5, 0, muted);
  return pdf.save();
}
