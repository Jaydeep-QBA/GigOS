import { createHash, createHmac, randomBytes } from 'node:crypto';
import fontkit from '@pdf-lib/fontkit';
import { buildUpiUri, formatDateIN, formatTimeIST, isValidVpa, planPaymentMethods } from '@stageledger/domain';
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import QRCode from 'qrcode';
import { OtpError, type OtpService } from '../auth/otp.js';
import { normalizePhone } from '../auth/phone.js';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import type { EditFields } from '../gigs/repo.js';
import { draw, loadFonts, wrap, type Face } from '../invoicing/pdf.js';
import { mapDbError, WsError } from '../workspaces/repo.js';
import { riderForGig, type GigRider } from './riders.js';

export const ADVANCE_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_UPLOADS = 10;
const FIELDS = { LOAD_IN: { label: 'Load-in', col: 'load_in_at', key: 'loadInAt' }, SOUNDCHECK: { label: 'Soundcheck', col: 'soundcheck_at', key: 'soundcheckAt' }, CURFEW: { label: 'Curfew', col: 'curfew_at', key: 'curfewAt' } } as const;
export type TimeField = keyof typeof FIELDS;
const UPLOAD_TYPES = new Map([['application/pdf', 'pdf'], ['image/jpeg', 'jpg'], ['image/png', 'png']]);
const TS = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export interface GigUpdater { update(userId: string, id: string, patch: EditFields): Promise<unknown> }
export interface AdvanceNotifier { sendLink?(phone: string, text: string): Promise<boolean> }

export interface AdvanceOut {
  advanceId: string; gigId: string; status: 'OPEN' | 'CONFIRMED' | 'REVOKED'; expired: boolean; expiresAt: string; confirmedAt: string | null; promoterName: string | null; contactPhoneHint: string;
  rider: { label: string; version: number } | null;
  marks: { itemIndex: number; text: string; mark: 'VENUE' | 'GAP'; comment: string | null }[];
  times: { field: TimeField; label: string; current: string | null; proposed: string }[];
  uploads: { artifactId: string; kind: string; name: string; approvalStatus: string }[];
  addendumSha256: string | null;
}

export interface PublicAdvance {
  artist: string; phoneHint: string;
  gig: { title: string; eventDate: string; venue: string | null; city: string | null };
  times: { field: TimeField; label: string; current: string | null; proposed: string | null }[];
  rider: { label: string; version: number; requirements: { index: number; text: string; mark: 'VENUE' | 'GAP' | null; comment: string | null }[]; inputList: GigRider['inputList']; notes: string | null } | null;
  uploads: { kind: string; name: string }[];
  invoice: { number: string; totalPaise: number; outstandingPaise: number; dueDate: string; status: string; upiUri: string | null; qrDataUrl: string | null } | null;
}

/** The promoter's show advance by link (US-04.08): one gig, no account, a code on their phone to lock it. */
export class AdvanceService {
  constructor(
    private readonly db: Db,
    private readonly store: EvidenceStore,
    private readonly otp: OtpService | null,
    private readonly gigs: GigUpdater,
    private readonly publicBaseUrl: string,
    private readonly ipSecret: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  hashIp(ip: string | undefined): string | null {
    return ip ? createHmac('sha256', this.ipSecret).update(ip).digest('hex').slice(0, 32) : null;
  }

  private async event(tx: Db, id: string, ws: string, kind: string, actor: string | null, ipHash: string | null = null, detail: Record<string, unknown> = {}): Promise<void> {
    await tx.query(`INSERT INTO advance_events (advance_id, workspace_id, at, kind, actor, ip_hash, detail) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`, [id, ws, this.now().toISOString(), kind, actor, ipHash, JSON.stringify(detail)]);
  }

  private async gigFor(tx: Db, gigId: string): Promise<{ ws: string; status: string; date: string; phone: string | null }> {
    const r = await tx.query<{ ws: string; status: string; date: string; phone: string | null; ok: boolean }>(
      `SELECT g.workspace_id AS ws, g.status, to_char(g.event_date, 'YYYY-MM-DD') AS date, c.phone, app.can_manage(g.workspace_id) AS ok FROM gigs g LEFT JOIN clients_promoters c ON c.client_id = g.client_id WHERE g.gig_id = $1`, [gigId]);
    const x = r.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    if (!x.ok) throw new WsError('FORBIDDEN');
    return x;
  }

  // ---- the artist's side -----------------------------------------------------------------------------------------
  /** A new link for the gig. Any earlier open link stops working. */
  async create(userId: string, gigId: string, phone?: string): Promise<{ advanceId: string; link: string; expiresAt: string }> {
    const token = randomBytes(24).toString('base64url');
    const made = await this.db.asUser(userId, async (tx) => {
      const g = await this.gigFor(tx, gigId);
      if (g.status === 'CANCELLED' || g.status === 'COMPLETED') throw new WsError('INVALID', 'This gig is over or cancelled');
      const num = normalizePhone(phone ?? g.phone ?? '');
      if (!num) throw new WsError('INVALID', 'Add the promoter’s mobile number: they confirm with a code sent to it');
      const expires = new Date(Date.parse(`${g.date}T23:59:59+05:30`) + 2 * 86_400_000);
      if (expires.getTime() <= this.now().getTime()) throw new WsError('INVALID', 'The show date has passed');
      const old = await tx.query<{ advance_id: string }>(`UPDATE gig_advances SET status = 'REVOKED', token_hash = NULL WHERE gig_id = $1 AND status = 'OPEN' RETURNING advance_id`, [gigId]);
      for (const o of old.rows) await this.event(tx, o.advance_id, g.ws, 'REVOKED', userId, null, { reason: 'replaced' });
      const rider = await riderForGig(tx, gigId);
      const r = await tx.query<{ id: string }>(
        `INSERT INTO gig_advances (gig_id, workspace_id, token_hash, expires_at, contact_phone, rider_version_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING advance_id AS id`,
        [gigId, g.ws, hashToken(token), expires.toISOString(), num, rider?.versionId ?? null, userId]);
      const id = (r.rows[0] as { id: string }).id;
      await this.event(tx, id, g.ws, 'CREATED', userId);
      return { advanceId: id, expiresAt: expires.toISOString() };
    }).catch(mapDbError);
    return { ...made, link: `${this.publicBaseUrl.replace(/\/$/, '')}/advance/${token}` };
  }

  list(userId: string, gigId: string): Promise<AdvanceOut[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.gigFor(tx, gigId);
      const a = await tx.query<{ id: string; status: AdvanceOut['status']; exp: string; confirmed: string | null; name: string | null; phone: string; rv: string | null; sha: string | null }>(
        `SELECT advance_id AS id, status, ${TS('expires_at')} AS exp, ${TS('confirmed_at')} AS confirmed, promoter_name AS name, contact_phone AS phone, rider_version_id AS rv, addendum_sha256 AS sha FROM gig_advances WHERE gig_id = $1 ORDER BY created_at DESC, advance_id`, [gigId]);
      const out: AdvanceOut[] = [];
      for (const x of a.rows) {
        const rider = x.rv ? (await tx.query<{ label: string; version: number }>(`SELECT label, version FROM rider_versions WHERE version_id = $1`, [x.rv])).rows[0] ?? null : null;
        const marks = await tx.query<{ i: number; t: string; m: 'VENUE' | 'GAP'; c: string | null }>(`SELECT item_index AS i, item_text AS t, mark AS m, comment AS c FROM advance_rider_marks WHERE advance_id = $1 ORDER BY item_index`, [x.id]);
        const times = await tx.query<{ f: TimeField; p: string; cur: string | null }>(
          `SELECT t.field AS f, ${TS('t.proposed_at')} AS p, ${TS(`CASE t.field WHEN 'LOAD_IN' THEN g.load_in_at WHEN 'SOUNDCHECK' THEN g.soundcheck_at ELSE g.curfew_at END`)} AS cur FROM advance_times t JOIN gig_advances a ON a.advance_id = t.advance_id JOIN gigs g ON g.gig_id = a.gig_id WHERE t.advance_id = $1 ORDER BY t.field`, [x.id]);
        const up = await tx.query<{ id: string; kind: string; name: string; st: string }>(
          `SELECT artifact_id AS id, sender_meta->>'kind' AS kind, sender_meta->>'name' AS name, approval_status AS st FROM evidence_artifacts WHERE sender_meta->>'advanceId' = $1 AND sender_meta->>'kind' LIKE 'ADVANCE_UPLOAD%' ORDER BY ingested_at_utc, artifact_id`, [x.id]);
        out.push({
          advanceId: x.id, gigId, status: x.status, expired: x.status === 'OPEN' && Date.parse(x.exp) < this.now().getTime(), expiresAt: x.exp, confirmedAt: x.confirmed, promoterName: x.name, contactPhoneHint: `•••• ${x.phone.slice(-4)}`,
          rider, marks: marks.rows.map((m) => ({ itemIndex: m.i, text: m.t, mark: m.m, comment: m.c })),
          times: times.rows.map((t) => ({ field: t.f, label: FIELDS[t.f].label, current: t.cur, proposed: t.p })),
          uploads: up.rows.map((u) => ({ artifactId: u.id, kind: (u.kind ?? '').replace('ADVANCE_UPLOAD_', ''), name: u.name ?? '', approvalStatus: u.st })), addendumSha256: x.sha,
        });
      }
      return out;
    }).catch(mapDbError);
  }

  revoke(userId: string, advanceId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      const a = await tx.query<{ ws: string }>(`UPDATE gig_advances SET status = 'REVOKED', token_hash = NULL WHERE advance_id = $1 AND status = 'OPEN' RETURNING workspace_id AS ws`, [advanceId]);
      if (!a.rows[0]) throw new WsError('NOT_FOUND', 'There is no open link to cancel');
      await this.event(tx, advanceId, a.rows[0].ws, 'REVOKED', userId);
    }).catch(mapDbError);
  }

  /** The signed-off addendum PDF, for the artist. */
  async addendum(userId: string, advanceId: string): Promise<{ bytes: Uint8Array; name: string }> {
    const key = await this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ k: string | null }>(`SELECT addendum_key AS k FROM gig_advances WHERE advance_id = $1`, [advanceId]);
      if (!r.rows[0]?.k) throw new WsError('NOT_FOUND', 'Not confirmed yet');
      return r.rows[0].k;
    }).catch(mapDbError);
    return { bytes: await this.store.get(key), name: `Advance_addendum_${advanceId.slice(0, 8)}.pdf` };
  }

  // ---- the promoter's side (no account) ---------------------------------------------------------------------------
  private async byToken(tx: Db, token: string) {
    const r = await tx.query<{ id: string; gig: string; ws: string; exp: string; phone: string; rv: string | null; creator: string }>(
      `SELECT advance_id AS id, gig_id AS gig, workspace_id AS ws, ${TS('expires_at')} AS exp, contact_phone AS phone, rider_version_id AS rv, created_by AS creator FROM gig_advances WHERE token_hash = $1 AND status = 'OPEN' FOR UPDATE`, [hashToken(token)]);
    const x = r.rows[0];
    if (!x || Date.parse(x.exp) < this.now().getTime()) throw new WsError('NOT_FOUND', 'This link is no longer valid. Ask the artist for a new one.');
    return x;
  }

  async publicView(token: string, ipHash: string | null): Promise<PublicAdvance> {
    return this.db.transaction(async (tx) => {
      const a = await this.byToken(tx, token);
      await this.event(tx, a.id, a.ws, 'VIEWED', 'promoter', ipHash);
      const g = await tx.query<{ title: string; date: string; venue: string | null; city: string | null; li: string | null; sc: string | null; cf: string | null; artist: string }>(
        `SELECT g.title, to_char(g.event_date, 'YYYY-MM-DD') AS date, g.venue_name AS venue, g.venue_city_iata AS city, ${TS('g.load_in_at')} AS li, ${TS('g.soundcheck_at')} AS sc, ${TS('g.curfew_at')} AS cf,
                COALESCE((SELECT t.legal_name FROM workspace_tax_profiles t WHERE t.workspace_id = g.workspace_id), (SELECT w.name FROM workspaces w WHERE w.workspace_id = g.workspace_id)) AS artist
         FROM gigs g WHERE g.gig_id = $1`, [a.gig]);
      const x = g.rows[0]!;
      const cur: Record<TimeField, string | null> = { LOAD_IN: x.li, SOUNDCHECK: x.sc, CURFEW: x.cf };
      const prop = await tx.query<{ f: TimeField; p: string }>(`SELECT field AS f, ${TS('proposed_at')} AS p FROM advance_times WHERE advance_id = $1`, [a.id]);
      const times = (Object.keys(FIELDS) as TimeField[]).map((f) => ({ field: f, label: FIELDS[f].label, current: cur[f], proposed: prop.rows.find((p) => p.f === f)?.p ?? null }));
      let rider: PublicAdvance['rider'] = null;
      if (a.rv) {
        const v = await tx.query<{ label: string; version: number; req: string[]; il: GigRider['inputList']; notes: string | null }>(`SELECT label, version, requirements AS req, input_list AS il, notes FROM rider_versions WHERE version_id = $1`, [a.rv]);
        const marks = await tx.query<{ i: number; m: 'VENUE' | 'GAP'; c: string | null }>(`SELECT item_index AS i, mark AS m, comment AS c FROM advance_rider_marks WHERE advance_id = $1`, [a.id]);
        const r = v.rows[0];
        if (r) rider = { label: r.label, version: r.version, notes: r.notes, inputList: r.il, requirements: r.req.map((t, i) => ({ index: i, text: t, mark: marks.rows.find((m) => m.i === i)?.m ?? null, comment: marks.rows.find((m) => m.i === i)?.c ?? null })) };
      }
      const up = await tx.query<{ kind: string; name: string }>(`SELECT sender_meta->>'kind' AS kind, sender_meta->>'name' AS name FROM evidence_artifacts WHERE sender_meta->>'advanceId' = $1 ORDER BY ingested_at_utc, artifact_id`, [a.id]);
      return { artist: x.artist, phoneHint: `•••• ${a.phone.slice(-4)}`, gig: { title: x.title, eventDate: x.date, venue: x.venue, city: x.city }, times, rider, uploads: up.rows.map((u) => ({ kind: (u.kind ?? '').replace('ADVANCE_UPLOAD_', ''), name: u.name ?? '' })), invoice: await this.invoice(tx, a.gig) };
    }).catch(mapDbError);
  }

  /** What the promoter owes on this gig, with the UPI QR for the amount outstanding (US-07.09). Never the splits or the margin. */
  private async invoice(tx: Db, gigId: string): Promise<PublicAdvance['invoice']> {
    const r = await tx.query<{ number: string; total: string; out: string; due: string; status: string; vpa: string | null; supplier: string | null }>(
      `SELECT i.invoice_number AS number, i.gross_total_paise::text AS total, to_char(i.due_date, 'YYYY-MM-DD') AS due, i.status, t.upi_vpa AS vpa, t.legal_name AS supplier,
              (i.gross_total_paise - i.amount_settled_paise - COALESCE((SELECT sum(n.gross_total_paise) FROM invoices n WHERE n.original_invoice_id = i.invoice_id AND n.invoice_type = 'CREDIT_NOTE' AND n.status <> 'CANCELLED'), 0))::text AS out
       FROM invoices i LEFT JOIN workspace_tax_profiles t ON t.workspace_id = i.workspace_id
       WHERE i.gig_id = $1 AND i.invoice_type NOT IN ('CREDIT_NOTE', 'DEBIT_NOTE') AND i.status IN ('ISSUED', 'PARTIALLY_PAID', 'PAID') ORDER BY i.issued_at DESC, i.invoice_id LIMIT 1`, [gigId]);
    const x = r.rows[0];
    if (!x) return null;
    const outstanding = Math.max(0, Number(x.out));
    let upiUri: string | null = null;
    let qrDataUrl: string | null = null;
    if (outstanding > 100 && x.vpa && isValidVpa(x.vpa) && planPaymentMethods(outstanding).showQr) {
      upiUri = buildUpiUri({ vpa: x.vpa, payeeName: x.supplier ?? 'Supplier', amount: outstanding, note: x.number });
      qrDataUrl = `data:image/png;base64,${(await QRCode.toBuffer(upiUri, { margin: 1, width: 320, errorCorrectionLevel: 'M' })).toString('base64')}`;
    }
    return { number: x.number, totalPaise: Number(x.total), outstandingPaise: outstanding, dueDate: x.due, status: x.status, upiUri, qrDataUrl };
  }

  async mark(token: string, p: { itemIndex: number; mark: 'VENUE' | 'GAP'; comment?: string | null }, ipHash: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      const a = await this.byToken(tx, token);
      if (!a.rv) throw new WsError('INVALID', 'There is no rider on this gig');
      const v = await tx.query<{ req: string[] }>(`SELECT requirements AS req FROM rider_versions WHERE version_id = $1`, [a.rv]);
      const text = v.rows[0]?.req[p.itemIndex];
      if (text === undefined) throw new WsError('INVALID', 'That rider item does not exist');
      if (p.mark === 'GAP' && !p.comment?.trim()) throw new WsError('INVALID', 'Say what the venue cannot provide');
      await tx.query(
        `INSERT INTO advance_rider_marks (advance_id, workspace_id, item_index, item_text, mark, comment, marked_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (advance_id, item_index) DO UPDATE SET mark = EXCLUDED.mark, comment = EXCLUDED.comment, marked_at = EXCLUDED.marked_at`,
        [a.id, a.ws, p.itemIndex, text, p.mark, p.comment?.trim().slice(0, 500) || null, this.now().toISOString()]);
      await this.event(tx, a.id, a.ws, 'RIDER_MARKED', 'promoter', ipHash, { itemIndex: p.itemIndex, mark: p.mark });
    }).catch(mapDbError);
  }

  /** Confirm the time as it stands (pass the same instant) or propose another. Nothing changes on the gig until the promoter locks the advance. */
  async propose(token: string, p: { field: TimeField; at: string }, ipHash: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      const a = await this.byToken(tx, token);
      const g = await tx.query<{ date: string }>(`SELECT to_char(event_date, 'YYYY-MM-DD') AS date FROM gigs WHERE gig_id = $1`, [a.gig]);
      const noon = Date.parse(`${g.rows[0]!.date}T12:00:00+05:30`);
      const at = Date.parse(p.at);
      if (Number.isNaN(at) || Math.abs(at - noon) > 36 * 3_600_000) throw new WsError('INVALID', 'That time is not around the show date');
      await tx.query(
        `INSERT INTO advance_times (advance_id, workspace_id, field, proposed_at) VALUES ($1,$2,$3,$4) ON CONFLICT (advance_id, field) DO UPDATE SET proposed_at = EXCLUDED.proposed_at`,
        [a.id, a.ws, p.field, new Date(at).toISOString()]);
      await this.event(tx, a.id, a.ws, 'TIME_PROPOSED', 'promoter', ipHash, { field: p.field, at: new Date(at).toISOString() });
    }).catch(mapDbError);
  }

  /** Flight and hotel PDFs. They land in the artist's review inbox as drafts: nothing reaches a Day Sheet until the artist approves. */
  async upload(token: string, p: { kind: 'FLIGHT' | 'HOTEL' | 'OTHER'; name: string; contentType: string; bytes: Uint8Array }, ipHash: string | null): Promise<{ sha256: string }> {
    const ext = UPLOAD_TYPES.get(p.contentType);
    if (!ext) throw new WsError('INVALID', 'Send a PDF, JPEG or PNG file');
    if (!p.bytes.length) throw new WsError('INVALID', 'The file is empty');
    if (p.bytes.length > ADVANCE_UPLOAD_BYTES) throw new WsError('INVALID', 'The file is larger than 5 MB');
    if (p.contentType === 'application/pdf' && Buffer.from(p.bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new WsError('INVALID', 'That file is not a PDF');
    const sha = sha256Hex(p.bytes);
    const name = p.name.replace(/[^A-Za-z0-9._ -]+/g, '_').slice(0, 80) || `file.${ext}`;
    return this.db.transaction(async (tx) => {
      const a = await this.byToken(tx, token);
      const n = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM evidence_artifacts WHERE sender_meta->>'advanceId' = $1`, [a.id]);
      if ((n.rows[0]?.n ?? 0) >= MAX_UPLOADS) throw new WsError('INVALID', 'That is the most files this link takes');
      const key = `advance/${a.ws}/${a.id}/${sha.slice(0, 16)}.${ext}`;
      await this.store.putOnce(key, p.bytes);
      await tx.query(
        `INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status) VALUES ($1,$2,'MAGIC_LINK',$3,$4,$5,$6,$7::jsonb,'PENDING_REVIEW')`,
        [a.ws, a.gig, key, sha, p.contentType, p.bytes.length, JSON.stringify({ kind: `ADVANCE_UPLOAD_${p.kind}`, advanceId: a.id, name, uploadedBy: 'promoter' })]);
      await this.event(tx, a.id, a.ws, 'FILE_UPLOADED', 'promoter', ipHash, { kind: p.kind, sha256: sha });
      return { sha256: sha };
    }).catch((e: Error) => {
      if (/duplicate key|unique/i.test(e.message)) throw new WsError('DUPLICATE', 'That file was already sent');
      return mapDbError(e);
    });
  }

  async publicOtp(token: string, ipHash: string | null): Promise<{ sentTo: string; expiresInSeconds: number }> {
    if (!this.otp) throw new WsError('INVALID', 'Confirming by code is not set up');
    const a = await this.db.transaction((tx) => this.byToken(tx, token)).catch(mapDbError);
    try {
      const r = await this.otp.request(a.phone, this.now().getTime());
      await this.db.transaction((tx) => this.event(tx, a.id, a.ws, 'OTP_SENT', 'promoter', ipHash, { to: `•••• ${a.phone.slice(-4)}` })).catch(mapDbError);
      return { sentTo: `•••• ${a.phone.slice(-4)}`, expiresInSeconds: r.expiresInSeconds };
    } catch (e) {
      if (e instanceof OtpError) throw new WsError('INVALID', e.code === 'DELIVERY_FAILED' ? 'We could not send the code. Try again in a minute.' : 'Too many tries. Please wait a little and try again.');
      throw e;
    }
  }

  /** Lock the advance: the rider answers and the times become an addendum with a fingerprint, and the new times go out to the crew as changes. */
  async confirm(token: string, p: { code: string; name: string }, ipHash: string | null): Promise<{ status: 'CONFIRMED'; confirmedAt: string; sha256: string; timesChanged: string[] }> {
    if (!this.otp) throw new WsError('INVALID', 'Confirming by code is not set up');
    const name = p.name.trim();
    if (!name) throw new WsError('INVALID', 'Type your full name to confirm');
    // Check the advance is ready before the code is used up, so a missing answer does not cost the promoter a code.
    const peek = await this.db.transaction(async (tx) => {
      const a = await this.byToken(tx, token);
      if (a.rv) {
        const need = (await tx.query<{ n: number }>(`SELECT jsonb_array_length(requirements)::int AS n FROM rider_versions WHERE version_id = $1`, [a.rv])).rows[0]?.n ?? 0;
        const done = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM advance_rider_marks WHERE advance_id = $1`, [a.id])).rows[0]?.n ?? 0;
        if (done < need) throw new WsError('INVALID', `Mark every rider item first (${need - done} left)`);
      }
      return a;
    }).catch(mapDbError);
    try {
      await this.otp.verify(peek.phone, p.code.trim(), this.now().getTime());
    } catch (e) {
      if (e instanceof OtpError) throw new WsError('INVALID', e.code === 'LOCKED' ? 'Too many wrong codes. Please wait and try again.' : 'That code is not right or has expired.');
      throw e;
    }
    const at = this.now();
    const done = await this.db.transaction(async (tx) => {
      const a = await this.byToken(tx, token);
      const marks = await tx.query<{ i: number; t: string; m: 'VENUE' | 'GAP'; c: string | null }>(`SELECT item_index AS i, item_text AS t, mark AS m, comment AS c FROM advance_rider_marks WHERE advance_id = $1 ORDER BY item_index`, [a.id]);
      let rider: { label: string; version: number; name: string; sha: string | null; req: string[] } | null = null;
      if (a.rv) {
        const v = await tx.query<{ label: string; version: number; name: string; sha: string | null; req: string[] }>(`SELECT v.label, v.version, r.name, v.pdf_sha256 AS sha, v.requirements AS req FROM rider_versions v JOIN riders r ON r.rider_id = v.rider_id WHERE v.version_id = $1`, [a.rv]);
        rider = v.rows[0] ?? null;
        if (rider && marks.rows.length < rider.req.length) throw new WsError('INVALID', `Mark every rider item first (${rider.req.length - marks.rows.length} left)`);
      }
      const g = await tx.query<{ title: string; date: string; venue: string | null; city: string | null; li: string | null; sc: string | null; cf: string | null; artist: string }>(
        `SELECT g.title, to_char(g.event_date, 'YYYY-MM-DD') AS date, g.venue_name AS venue, g.venue_city_iata AS city, ${TS('g.load_in_at')} AS li, ${TS('g.soundcheck_at')} AS sc, ${TS('g.curfew_at')} AS cf,
                COALESCE((SELECT t.legal_name FROM workspace_tax_profiles t WHERE t.workspace_id = g.workspace_id), (SELECT w.name FROM workspaces w WHERE w.workspace_id = g.workspace_id)) AS artist FROM gigs g WHERE g.gig_id = $1`, [a.gig]);
      const gig = g.rows[0]!;
      const cur: Record<TimeField, string | null> = { LOAD_IN: gig.li, SOUNDCHECK: gig.sc, CURFEW: gig.cf };
      const prop = await tx.query<{ f: TimeField; p: string }>(`SELECT field AS f, ${TS('proposed_at')} AS p FROM advance_times WHERE advance_id = $1`, [a.id]);
      const agreed = (Object.keys(FIELDS) as TimeField[]).map((f) => ({ field: f, label: FIELDS[f].label, was: cur[f], now: prop.rows.find((x) => x.f === f)?.p ?? cur[f] }));
      await this.event(tx, a.id, a.ws, 'OTP_VERIFIED', 'promoter', ipHash);
      await this.event(tx, a.id, a.ws, 'CONFIRMED', 'promoter', ipHash, { name });
      const events = (await tx.query<{ at: string; kind: string }>(`SELECT ${TS('at')} AS at, kind FROM advance_events WHERE advance_id = $1 ORDER BY seq`, [a.id])).rows;
      const pdf = await renderAddendumPdf({
        artist: gig.artist, title: gig.title, date: gig.date, venue: gig.venue, city: gig.city, promoter: name, phoneTail: a.phone.slice(-4), at, ipHash, advanceId: a.id,
        rider: rider ? { label: rider.label, version: rider.version, name: rider.name, sha: rider.sha, items: marks.rows.map((m) => ({ text: m.t, mark: m.m, comment: m.c })) } : null,
        times: agreed, events,
      });
      const key = `advance/${a.ws}/${a.id}/addendum.pdf`;
      await this.store.putOnce(key, pdf);
      const sha = sha256Hex(pdf);
      await tx.query(
        `INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status) VALUES ($1,$2,'MAGIC_LINK',$3,$4,'application/pdf',$5,$6::jsonb,'APPROVED')`,
        [a.ws, a.gig, key, sha, pdf.length, JSON.stringify({ kind: 'ADVANCE_ADDENDUM', advanceId: a.id, promoter: name })]);
      await tx.query(`UPDATE gig_advances SET status = 'CONFIRMED', confirmed_at = $2, promoter_name = $3, addendum_key = $4, addendum_sha256 = $5, token_hash = NULL WHERE advance_id = $1`, [a.id, at.toISOString(), name, key, sha]);
      return { a, sha, changes: agreed.filter((t) => t.now && t.now !== t.was) };
    }).catch(mapDbError);

    // Only the times that really changed go through the normal edit, so crew get the usual before and after alert.
    const patch: EditFields = {};
    for (const c of done.changes) (patch as Record<string, string>)[FIELDS[c.field].key] = c.now as string;
    let note: string | null = null;
    if (done.changes.length) {
      try {
        await this.gigs.update(done.a.creator, done.a.gig, patch);
        await this.db.transaction((tx) => this.event(tx, done.a.id, done.a.ws, 'TIMES_APPLIED', 'system', null, { fields: done.changes.map((c) => c.field) })).catch(() => undefined);
      } catch {
        note = 'times could not be applied';
        await this.db.transaction((tx) => this.event(tx, done.a.id, done.a.ws, 'TIMES_NOT_APPLIED', 'system')).catch(() => undefined);
      }
    }
    return { status: 'CONFIRMED', confirmedAt: at.toISOString(), sha256: done.sha, timesChanged: note ? [] : done.changes.map((c) => FIELDS[c.field].label) };
  }
}

export interface AddendumInput {
  artist: string; title: string; date: string; venue: string | null; city: string | null; promoter: string; phoneTail: string; at: Date; ipHash: string | null; advanceId: string;
  rider: { label: string; version: number; name: string; sha: string | null; items: { text: string; mark: 'VENUE' | 'GAP'; comment: string | null }[] } | null;
  times: { label: string; was: string | null; now: string | null }[];
  events: { at: string; kind: string }[];
}

/** The addendum to the booking: what the venue will provide and the times both sides agreed. */
export async function renderAddendumPdf(i: AddendumInput): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Show advance: ${i.title}`);
  pdf.setProducer('StageLedger');
  pdf.setCreationDate(i.at);
  pdf.setModificationDate(i.at);
  const reg: Face = { base: await pdf.embedFont(fx.latin, { subset: true }), rupee: await pdf.embedFont(fx.ext, { subset: true }) };
  const bold: Face = { base: await pdf.embedFont(fx.latinBold, { subset: true }), rupee: await pdf.embedFont(fx.extBold, { subset: true }) };
  const M = 50;
  const max = 595 - 2 * M;
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.4, 0.42, 0.47);
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = pdf.addPage([595, 842]); y = 790; };
  const para = (face: Face, text: string, size: number, gap = 4, color = ink, indent = 0) => {
    for (const line of wrap(face, text, size, max - indent)) {
      if (y < 60) newPage();
      draw(page, face, line, M + indent, y, size, color);
      y -= size + 3;
    }
    y -= gap;
  };
  const t = (v: string | null) => (v ? `${formatDateIN(v)} ${formatTimeIST(v)}` : 'not set');
  newPage();
  para(bold, 'Addendum: show advance', 16, 6);
  para(reg, `${i.title}. ${formatDateIN(i.date)}${i.venue ? `. ${i.venue}` : ''}${i.city ? `, ${i.city}` : ''}`, 11, 2);
  para(reg, `Artist: ${i.artist}. Confirmed by ${i.promoter} for the promoter.`, 10, 10, muted);
  if (i.rider) {
    para(bold, `Technical rider: ${i.rider.name}, version ${i.rider.version} (${i.rider.label})`, 12, 4);
    if (i.rider.sha) para(reg, `Rider PDF fingerprint (SHA-256): ${i.rider.sha}`, 8, 4, muted);
    i.rider.items.forEach((m, n) => {
      para(bold, `${n + 1}. ${m.text}`, 10, 0);
      para(reg, m.mark === 'VENUE' ? 'Provided by the venue' : `Gap: ${m.comment ?? ''}`, 10, 4, m.mark === 'VENUE' ? ink : rgb(0.7, 0.3, 0.1), 12);
    });
    y -= 6;
  }
  para(bold, 'Times', 12, 4);
  for (const x of i.times) para(reg, x.now && x.now !== x.was ? `${x.label}: ${t(x.now)} (was ${t(x.was)})` : `${x.label}: ${t(x.was)}`, 10, 3);
  y -= 8;
  para(bold, 'Confirmation', 12, 4);
  para(reg, `Confirmed on ${formatDateIN(i.at)} at ${formatTimeIST(i.at)} with a one-time code sent to the mobile number ending ${i.phoneTail}.`, 10, 4);
  if (i.ipHash) para(reg, `Network address fingerprint: ${i.ipHash}`, 9, 4, muted);
  para(reg, `Advance ID ${i.advanceId}`, 9, 8, muted);
  para(bold, 'Events', 10, 3);
  i.events.forEach((e) => para(reg, `${formatDateIN(e.at)} ${formatTimeIST(e.at)}: ${e.kind.replace(/_/g, ' ').toLowerCase()}`, 9, 1, ink, 8));
  return pdf.save();
}

