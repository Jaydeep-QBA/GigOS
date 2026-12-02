import { createHash, createHmac, randomBytes } from 'node:crypto';
import fontkit from '@pdf-lib/fontkit';
import {
  buildContract, CONTRACT_TEMPLATE_VERSION, DEFAULT_CLAUSES, formatDateIN, formatTimeIST, validateClauses, type ContractClauses, type ContractDoc, type ContractFacts, type ContractKind,
} from '@stageledger/domain';
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import { OtpError, type OtpService } from '../auth/otp.js';
import { normalizePhone } from '../auth/phone.js';
import type { Db } from '../auth/users.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import { draw, loadFonts, wrap, type Face } from '../invoicing/pdf.js';
import type { EmailSender, WhatsAppSender } from '../notify/senders.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export const CONTRACT_LINK_DAYS = 14;

export interface ContractOut {
  id: string; gigId: string; workspaceId: string; version: number; kind: ContractKind; status: string; clauses: ContractClauses; feePaise: number; feeIncludesTravel: boolean;
  clientName: string | null; signerPhone: string | null; signerEmail: string | null; sentAt: string | null; signedAt: string | null; signerName: string | null; declineComment: string | null;
  gigNote: string | null; templateVersion: string; docSha256: string | null; pdfSha256: string | null;
  /** After signing: the advance invoice is ready to be made, for the artist to confirm. */
  advanceInvoice: { percent: number; amountPaise: number } | null;
}

interface Row {
  id: string; gig: string; ws: string; version: number; kind: ContractKind; status: string; clauses: ContractClauses; fee: string; travel: boolean; client: string | null; phone: string | null; email: string | null;
  sent: string | null; signed: string | null; signer: string | null; decline: string | null; note: string | null; tv: string; dsha: string | null; psha: string | null; creator: string;
}
const COLS = `c.contract_id AS id, c.gig_id AS gig, c.workspace_id AS ws, c.version, c.kind, c.status, c.clauses, c.fee_paise::text AS fee, c.fee_includes_travel AS travel,
  (SELECT p.entity_name FROM clients_promoters p WHERE p.client_id = c.client_id) AS client, c.signer_phone AS phone, c.signer_email AS email,
  to_char(c.sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sent, to_char(c.signed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS signed,
  c.signer_name AS signer, c.decline_comment AS decline, c.gig_note AS note, c.template_version AS tv, c.doc_sha256 AS dsha, c.pdf_sha256 AS psha, c.created_by AS creator`;
const out = (r: Row): ContractOut => ({
  id: r.id, gigId: r.gig, workspaceId: r.ws, version: r.version, kind: r.kind, status: r.status, clauses: r.clauses, feePaise: Number(r.fee), feeIncludesTravel: r.travel, clientName: r.client, signerPhone: r.phone,
  signerEmail: r.email, sentAt: r.sent, signedAt: r.signed, signerName: r.signer, declineComment: r.decline, gigNote: r.note, templateVersion: r.tv, docSha256: r.dsha, pdfSha256: r.psha,
  advanceInvoice: r.status === 'SIGNED' ? { percent: r.clauses.advancePercent, amountPaise: Math.round((Number(r.fee) * r.clauses.advancePercent) / 100) } : null,
});
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
const canonical = (d: ContractDoc) => JSON.stringify(d);

export interface ContractNotifiers { email: EmailSender | null; whatsapp: WhatsAppSender | null }
export interface GigConfirmer { setStatus(userId: string, gigId: string, to: 'CONFIRMED'): Promise<unknown> }

/** Generate, send and e-sign an engagement contract (US-09.05). */
export class ContractService {
  constructor(
    private readonly db: Db,
    private readonly store: EvidenceStore,
    private readonly otp: OtpService | null,
    private readonly gigs: GigConfirmer,
    private readonly notify: ContractNotifiers,
    private readonly publicBaseUrl: string,
    private readonly ipSecret: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  hashIp(ip: string | undefined): string | null {
    return ip ? createHmac('sha256', this.ipSecret).update(ip).digest('hex').slice(0, 32) : null;
  }

  private async event(tx: Db, id: string, ws: string, kind: string, actor: string | null, ipHash: string | null = null, detail: Record<string, unknown> = {}): Promise<void> {
    await tx.query(`INSERT INTO contract_events (contract_id, workspace_id, at, kind, actor, ip_hash, detail) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`, [id, ws, this.now().toISOString(), kind, actor, ipHash, JSON.stringify(detail)]);
  }

  private async facts(tx: Db, gigId: string): Promise<{ ws: string; facts: ContractFacts; clientId: string | null; phone: string | null; email: string | null; status: string; manager: boolean }> {
    const r = await tx.query<{
      ws: string; title: string; category: string; date: string; venue: string | null; load_in: string | null; set_start: string | null; set_end: string | null; curfew: string | null; status: string; manager: boolean;
      fee: string | null; travel: boolean | null; client_id: string | null; client: string | null; contact: string | null; phone: string | null; email: string | null; artist: string;
    }>(
      `SELECT g.workspace_id AS ws, g.title, g.category, to_char(g.event_date, 'YYYY-MM-DD') AS date, g.venue_name AS venue, g.load_in_at::text AS load_in, g.set_start_at::text AS set_start, g.set_end_at::text AS set_end,
              g.curfew_at::text AS curfew, g.status, app.can_manage(g.workspace_id) AS manager, f.gross_fee_paise::text AS fee, (f.deal_structure = 'LANDED') AS travel, g.client_id,
              c.entity_name AS client, c.contact_name AS contact, c.phone, c.email,
              COALESCE((SELECT t.legal_name FROM workspace_tax_profiles t WHERE t.workspace_id = g.workspace_id), (SELECT w.name FROM workspaces w WHERE w.workspace_id = g.workspace_id)) AS artist
       FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id LEFT JOIN clients_promoters c ON c.client_id = g.client_id WHERE g.gig_id = $1`, [gigId]);
    const x = r.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    if (!x.manager) throw new WsError('FORBIDDEN');
    const t = (v: string | null) => (v ? formatTimeIST(new Date(v)) : null);
    return {
      ws: x.ws, clientId: x.client_id, phone: x.phone, email: x.email, status: x.status, manager: x.manager,
      facts: {
        kind: x.category === 'STUDIO_SESSION' ? 'STUDIO_SESSION' : 'PERFORMANCE', artist: { name: x.artist }, client: { name: x.client ?? 'the Client', contact: x.contact },
        gig: { title: x.title, eventDate: x.date, venue: x.venue, loadIn: t(x.load_in), setStart: t(x.set_start), setEnd: t(x.set_end), curfew: t(x.curfew) },
        feePaise: Number(x.fee ?? 0), feeIncludesTravel: !!x.travel,
      },
    };
  }

  private async one(tx: Db, id: string): Promise<Row> {
    const r = await tx.query<Row>(`SELECT ${COLS} FROM contracts c WHERE c.contract_id = $1`, [id]);
    if (!r.rows[0]) throw new WsError('NOT_FOUND');
    return r.rows[0];
  }

  private async manage(tx: Db, ws: string): Promise<void> {
    if (!(await tx.query<{ ok: boolean }>(`SELECT app.can_manage($1) AS ok`, [ws])).rows[0]?.ok) throw new WsError('FORBIDDEN');
  }

  private check(c: ContractClauses): void {
    const bad = validateClauses(c);
    if (bad.length) throw new WsError('INVALID', bad[0]);
  }

  list(userId: string, gigId: string): Promise<ContractOut[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.facts(tx, gigId);
      const r = await tx.query<Row>(`SELECT ${COLS} FROM contracts c WHERE c.gig_id = $1 ORDER BY c.version`, [gigId]);
      return r.rows.map(out);
    }).catch(mapDbError);
  }

  /** Start a contract from the gig: fee, timings and client come from the gig, the clause values are the defaults. */
  create(userId: string, gigId: string, clauses: Partial<ContractClauses> = {}): Promise<ContractOut> {
    return this.db.asUser(userId, async (tx) => {
      const g = await this.facts(tx, gigId);
      if (!g.clientId) throw new WsError('INVALID', 'Choose the client for this gig first');
      if (!g.facts.feePaise) throw new WsError('INVALID', 'Set the fee for this gig first');
      if (g.status === 'CANCELLED' || g.status === 'COMPLETED') throw new WsError('INVALID', 'This gig is over or cancelled');
      const live = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM contracts WHERE gig_id = $1 AND status IN ('DRAFT', 'SENT', 'SIGNED')`, [gigId]);
      if ((live.rows[0]?.n ?? 0) > 0) throw new WsError('DUPLICATE', 'This gig already has a contract');
      const merged = { ...DEFAULT_CLAUSES, ...clauses };
      this.check(merged);
      const v = await tx.query<{ v: number }>(`SELECT COALESCE(max(version), 0)::int + 1 AS v FROM contracts WHERE gig_id = $1`, [gigId]);
      const r = await tx.query<{ id: string }>(
        `INSERT INTO contracts (workspace_id, gig_id, client_id, version, kind, clauses, fee_paise, fee_includes_travel, template_version, signer_phone, signer_email, created_by) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12) RETURNING contract_id AS id`,
        [g.ws, gigId, g.clientId, v.rows[0]!.v, g.facts.kind, JSON.stringify(merged), g.facts.feePaise, g.facts.feeIncludesTravel, CONTRACT_TEMPLATE_VERSION, g.phone ? normalizePhone(g.phone) : null, g.email, userId]);
      await this.event(tx, r.rows[0]!.id, g.ws, 'CREATED', userId);
      return out(await this.one(tx, r.rows[0]!.id));
    }).catch(mapDbError);
  }

  /** Change clause values only. The sentences stay as the template has them. */
  update(userId: string, id: string, clauses: Partial<ContractClauses>): Promise<ContractOut> {
    return this.db.asUser(userId, async (tx) => {
      const c = await this.one(tx, id);
      await this.manage(tx, c.ws);
      if (c.status !== 'DRAFT') throw new WsError('INVALID', c.status === 'SIGNED' ? 'A signed contract cannot be changed' : 'This contract was already sent. Cancel it and start a new one to change it.');
      const merged = { ...c.clauses, ...clauses };
      this.check(merged);
      const g = await this.facts(tx, c.gig);
      await tx.query(`UPDATE contracts SET clauses = $2::jsonb, fee_paise = $3, fee_includes_travel = $4, signer_phone = COALESCE($5, signer_phone), signer_email = COALESCE($6, signer_email) WHERE contract_id = $1`,
        [id, JSON.stringify(merged), g.facts.feePaise, g.facts.feeIncludesTravel, g.phone ? normalizePhone(g.phone) : null, g.email]);
      return out(await this.one(tx, id));
    }).catch(mapDbError);
  }

  /** The text as it reads now (a draft) or as it was sent. */
  preview(userId: string, id: string): Promise<ContractDoc> {
    return this.db.asUser(userId, async (tx) => {
      const c = await this.one(tx, id);
      await this.manage(tx, c.ws);
      const stored = await tx.query<{ doc: ContractDoc | null }>(`SELECT doc FROM contracts WHERE contract_id = $1`, [id]);
      if (stored.rows[0]?.doc) return stored.rows[0].doc;
      const g = await this.facts(tx, c.gig);
      return buildContract({ ...g.facts, kind: c.kind, feePaise: Number(c.fee), feeIncludesTravel: c.travel }, c.clauses);
    }).catch(mapDbError);
  }

  cancel(userId: string, id: string): Promise<ContractOut> {
    return this.db.asUser(userId, async (tx) => {
      const c = await this.one(tx, id);
      await this.manage(tx, c.ws);
      if (c.status !== 'DRAFT' && c.status !== 'SENT' && c.status !== 'DECLINED') throw new WsError('INVALID', 'Only an unsigned contract can be cancelled');
      await tx.query(`UPDATE contracts SET status = 'CANCELLED', token_hash = NULL, token_expires_at = NULL WHERE contract_id = $1`, [id]);
      await this.event(tx, id, c.ws, 'CANCELLED', userId);
      return out(await this.one(tx, id));
    }).catch(mapDbError);
  }

  async send(userId: string, id: string, channel: 'WHATSAPP' | 'EMAIL'): Promise<{ status: string; link: string; expiresAt: string }> {
    const token = randomBytes(24).toString('base64url');
    const expires = new Date(this.now().getTime() + CONTRACT_LINK_DAYS * 86_400_000);
    const sent = await this.db.asUser(userId, async (tx) => {
      const c = await this.one(tx, id);
      await this.manage(tx, c.ws);
      if (c.status !== 'DRAFT' && c.status !== 'SENT') throw new WsError('INVALID', c.status === 'SIGNED' ? 'Already signed' : 'This contract cannot be sent');
      const g = await this.facts(tx, c.gig);
      if (g.status === 'CANCELLED' || g.status === 'COMPLETED') throw new WsError('INVALID', 'This gig is over or cancelled');
      const phone = normalizePhone(c.phone ?? g.phone ?? '');
      if (!phone) throw new WsError('INVALID', 'Add the client’s mobile number first: they sign with a code sent to it');
      const email = c.email ?? g.email;
      if (channel === 'EMAIL' && !email) throw new WsError('INVALID', 'Add the client’s email address first');
      const doc = c.status === 'SENT' ? (await tx.query<{ doc: ContractDoc }>(`SELECT doc FROM contracts WHERE contract_id = $1`, [id])).rows[0]!.doc : buildContract({ ...g.facts, kind: c.kind, feePaise: Number(c.fee), feeIncludesTravel: c.travel }, c.clauses);
      await tx.query(
        `UPDATE contracts SET status = 'SENT', doc = $2::jsonb, doc_sha256 = $3, signer_phone = $4, signer_email = $5, token_hash = $6, token_expires_at = $7, sent_at = $8, sent_via = $9 WHERE contract_id = $1`,
        [id, JSON.stringify(doc), sha256Hex(new TextEncoder().encode(canonical(doc))), phone, email, hashToken(token), expires.toISOString(), this.now().toISOString(), channel]);
      await this.event(tx, id, c.ws, 'SENT', userId, null, { channel });
      return { ws: c.ws, artist: g.facts.artist.name, title: g.facts.gig.title, client: g.facts.client.contact ?? g.facts.client.name, phone, email, wasSent: c.status === 'SENT' };
    }).catch(mapDbError);

    const link = `${this.publicBaseUrl.replace(/\/$/, '')}/k/${token}`;
    let ok = false;
    if (channel === 'WHATSAPP') {
      if (this.notify.whatsapp) ok = (await this.notify.whatsapp.sendTemplate(sent.phone, 'contract_sign_v1', [sent.client, sent.artist, sent.title, link])).ok;
    } else if (this.notify.email && sent.email) {
      ok = (await this.notify.email.send(sent.email, `Please sign the agreement for "${sent.title}"`,
        `Hello ${sent.client},\n\n${sent.artist} has sent you the engagement agreement for "${sent.title}". Please read it and sign with a code sent to your mobile phone. No account is needed.\n\n${link}\n\nThe link works for ${CONTRACT_LINK_DAYS} days.`)).ok;
    }
    if (!ok) {
      await this.db.asUser(userId, async (tx) => {
        await tx.query(`UPDATE contracts SET status = 'DRAFT', token_hash = NULL, token_expires_at = NULL, doc = NULL, doc_sha256 = NULL, sent_at = NULL, sent_via = NULL WHERE contract_id = $1`, [id]);
        await this.event(tx, id, sent.ws, 'SEND_FAILED', userId, null, { channel });
      }).catch(() => undefined);
      throw new WsError('INVALID', `The agreement could not be sent by ${channel === 'EMAIL' ? 'email' : 'WhatsApp'}. Try the other way or check the contact details.`);
    }
    return { status: 'SENT', link, expiresAt: expires.toISOString() };
  }

  // ---- the client's side (no account) -------------------------------------------------------------------------

  private async byToken(tx: Db, token: string): Promise<Row & { doc: ContractDoc; signerPhone: string }> {
    const r = await tx.query<{ id: string; exp: string }>(`SELECT contract_id AS id, token_expires_at::text AS exp FROM contracts WHERE token_hash = $1 AND status = 'SENT' FOR UPDATE`, [hashToken(token)]);
    const x = r.rows[0];
    if (!x || new Date(x.exp).getTime() < this.now().getTime()) throw new WsError('NOT_FOUND', 'This link is no longer valid. Ask the artist for a new one.');
    const row = await this.one(tx, x.id);
    const d = await tx.query<{ doc: ContractDoc; phone: string }>(`SELECT doc, signer_phone AS phone FROM contracts WHERE contract_id = $1`, [x.id]);
    return { ...row, doc: d.rows[0]!.doc, signerPhone: d.rows[0]!.phone };
  }

  async publicView(token: string, ipHash: string | null) {
    return this.db.transaction(async (tx) => {
      const c = await this.byToken(tx, token);
      await this.event(tx, c.id, c.ws, 'VIEWED', 'client', ipHash);
      return { doc: c.doc, version: c.version, phoneHint: `•••• ${c.signerPhone.slice(-4)}`, docSha256: c.dsha };
    }).catch(mapDbError);
  }

  async publicOtp(token: string, ipHash: string | null): Promise<{ sentTo: string; expiresInSeconds: number }> {
    if (!this.otp) throw new WsError('INVALID', 'Signing by code is not set up');
    const c = await this.db.transaction((tx) => this.byToken(tx, token)).catch(mapDbError);
    try {
      const r = await this.otp.request(c.signerPhone, this.now().getTime());
      await this.db.transaction((tx) => this.event(tx, c.id, c.ws, 'OTP_SENT', 'client', ipHash, { to: `•••• ${c.signerPhone.slice(-4)}` })).catch(mapDbError);
      return { sentTo: `•••• ${c.signerPhone.slice(-4)}`, expiresInSeconds: r.expiresInSeconds };
    } catch (e) {
      if (e instanceof OtpError) throw new WsError('INVALID', e.code === 'DELIVERY_FAILED' ? 'We could not send the code. Try again in a minute.' : 'Too many tries. Please wait a little and try again.');
      throw e;
    }
  }

  async publicSign(token: string, p: { code: string; name: string }, ipHash: string | null): Promise<{ status: 'SIGNED'; signedAt: string; sha256: string }> {
    if (!this.otp) throw new WsError('INVALID', 'Signing by code is not set up');
    const name = p.name.trim();
    if (!name) throw new WsError('INVALID', 'Type your full name to sign');
    const peek = await this.db.transaction((tx) => this.byToken(tx, token)).catch(mapDbError);
    try {
      await this.otp.verify(peek.signerPhone, p.code.trim(), this.now().getTime());
    } catch (e) {
      if (e instanceof OtpError) throw new WsError('INVALID', e.code === 'LOCKED' ? 'Too many wrong codes. Please wait and try again.' : 'That code is not right or has expired.');
      throw e;
    }
    const at = this.now();
    const done = await this.db.transaction(async (tx) => {
      const c = await this.byToken(tx, token);
      await this.event(tx, c.id, c.ws, 'OTP_VERIFIED', 'client', ipHash);
      await this.event(tx, c.id, c.ws, 'SIGNED', 'client', ipHash, { documentSha256: c.dsha, name });
      const events = (await tx.query<{ at: string; kind: string; actor: string | null; ip: string | null; detail: Record<string, unknown> }>(
        `SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, kind, actor, ip_hash AS ip, detail FROM contract_events WHERE contract_id = $1 ORDER BY seq`, [c.id])).rows;
      const audit = JSON.stringify({
        schema: 'stageledger.contract-audit.v1', contractId: c.id, gigId: c.gig, version: c.version, templateVersion: c.tv, documentSha256: c.dsha,
        signer: { name, phone: c.signerPhone, otpVerifiedAt: at.toISOString(), ipHash }, events,
      }, null, 2) + '\n';
      const auditBytes = new TextEncoder().encode(audit);
      const pdf = await renderContractPdf(c.doc, { id: c.id, docSha: c.dsha ?? '', signer: name, phone: c.signerPhone, at, ipHash, events });
      const base = `contracts/${c.ws}/${c.id}`;
      await this.store.putOnce(`${base}.pdf`, pdf);
      await this.store.putOnce(`${base}.audit.json`, auditBytes);
      const pdfSha = sha256Hex(pdf);
      const auditSha = sha256Hex(auditBytes);
      for (const [key, bytes, type, sha, kind] of [[`${base}.pdf`, pdf, 'application/pdf', pdfSha, 'CONTRACT_PDF'], [`${base}.audit.json`, auditBytes, 'application/json', auditSha, 'CONTRACT_AUDIT']] as const) {
        await tx.query(
          `INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status) VALUES ($1,$2,'MAGIC_LINK',$3,$4,$5,$6,$7::jsonb,'APPROVED')`,
          [c.ws, c.gig, key, sha, type, bytes.length, JSON.stringify({ kind, contractId: c.id, signer: name })]);
      }
      await tx.query(`UPDATE contracts SET status = 'SIGNED', signed_at = $2, signer_name = $3, otp_verified_at = $2, ip_hash = $4, pdf_key = $5, pdf_sha256 = $6, audit_sha256 = $7, token_hash = NULL, token_expires_at = NULL WHERE contract_id = $1`,
        [c.id, at.toISOString(), name, ipHash, `${base}.pdf`, pdfSha, auditSha]);
      return { c, pdfSha };
    }).catch(mapDbError);

    // Signing confirms the gig, with the usual clash check. A clash never undoes the signature: the artist is told and decides.
    let note: string | null = null;
    try {
      await this.gigs.setStatus(done.c.creator, done.c.gig, 'CONFIRMED');
      await this.db.transaction((tx) => this.event(tx, done.c.id, done.c.ws, 'GIG_CONFIRMED', 'system')).catch(() => undefined);
    } catch (e) {
      const m = (e as Error).message ?? '';
      note = /clash/i.test(m) ? 'The client signed, but confirming the gig clashes with another commitment. Confirm it yourself and say why.' : 'The client signed. The gig could not be confirmed automatically: confirm it yourself.';
    }
    if (note) await this.db.transaction((tx) => tx.query(`UPDATE contracts SET gig_note = $2 WHERE contract_id = $1`, [done.c.id, note])).catch(() => undefined);
    return { status: 'SIGNED', signedAt: at.toISOString(), sha256: done.pdfSha };
  }

  async publicDecline(token: string, comment: string, ipHash: string | null): Promise<void> {
    const t = comment.trim();
    if (!t) throw new WsError('INVALID', 'Tell the artist what you would like changed');
    await this.db.transaction(async (tx) => {
      const c = await this.byToken(tx, token);
      await tx.query(`UPDATE contracts SET status = 'DECLINED', decline_comment = $2, token_hash = NULL, token_expires_at = NULL WHERE contract_id = $1`, [c.id, t.slice(0, 1000)]);
      await this.event(tx, c.id, c.ws, 'DECLINED', 'client', ipHash, { comment: t.slice(0, 1000) });
    }).catch(mapDbError);
  }

  // ---- files ------------------------------------------------------------------------------------------------

  async file(userId: string, id: string, which: 'pdf' | 'audit'): Promise<{ bytes: Uint8Array; name: string; type: string }> {
    const r = await this.db.asUser(userId, async (tx) => {
      const c = await this.one(tx, id);
      await this.manage(tx, c.ws);
      return { c, key: (await tx.query<{ k: string | null }>(`SELECT pdf_key AS k FROM contracts WHERE contract_id = $1`, [id])).rows[0]?.k };
    }).catch(mapDbError);
    if (r.c.status !== 'SIGNED' || !r.key) throw new WsError('NOT_FOUND', 'Not signed yet');
    const key = which === 'pdf' ? r.key : r.key.replace(/\.pdf$/, '.audit.json');
    return { bytes: await this.store.get(key), name: `Agreement_${r.c.id.slice(0, 8)}_v${r.c.version}.${which === 'pdf' ? 'pdf' : 'audit.json'}`, type: which === 'pdf' ? 'application/pdf' : 'application/json' };
  }
}

/** The signed agreement with its signature page and audit trail. */
export async function renderContractPdf(doc: ContractDoc, sig: { id: string; docSha: string; signer: string; phone: string; at: Date; ipHash: string | null; events: { at: string; kind: string; actor: string | null }[] }): Promise<Uint8Array> {
  const fx = loadFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(doc.title);
  pdf.setProducer('StageLedger');
  pdf.setCreationDate(sig.at);
  pdf.setModificationDate(sig.at);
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
  para(bold, doc.title, 16, 10);
  doc.intro.forEach((p) => para(reg, p, 10, 8));
  for (const s of doc.sections) {
    para(bold, s.heading, 11, 3);
    s.paragraphs.forEach((p) => para(reg, p, 10, 4, ink, 8));
    y -= 4;
  }
  para(reg, doc.footer, 8.5, 6, muted);
  newPage();
  para(bold, 'Electronic signature and audit trail', 13, 8);
  para(reg, `Signed by ${sig.signer} on ${formatDateIN(sig.at)} at ${formatTimeIST(sig.at)}, confirmed with a one-time code sent to the mobile number ending ${sig.phone.slice(-4)}.`, 10, 4);
  para(reg, `Document fingerprint (SHA-256 of the text the signer saw): ${sig.docSha.slice(0, 32)}`, 9, 0, ink);
  para(reg, sig.docSha.slice(32), 9, 4, ink);
  if (sig.ipHash) para(reg, `Network address fingerprint: ${sig.ipHash}`, 9, 4, muted);
  para(reg, `Agreement ID ${sig.id}`, 9, 8, muted);
  para(bold, 'Events', 10, 3);
  sig.events.forEach((e) => para(reg, `${formatDateIN(e.at)} ${formatTimeIST(e.at)}: ${e.kind.replace(/_/g, ' ').toLowerCase()}${e.actor ? ` (${e.actor === 'client' || e.actor === 'system' ? e.actor : 'artist'})` : ''}`, 9, 1, ink, 8));
  para(reg, 'Whether a one-time-code signature is enough under the Information Technology Act, 2000 for every kind of contract is for counsel to confirm.', 8.5, 0, muted);
  return pdf.save();
}
