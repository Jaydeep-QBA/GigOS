import { parseEnquiry, parseTravelText, todayIST, type ParsedEnquiry, type ParsedLeg } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import type { DaySheetRepo } from '../gigs/daysheet.js';
import { GigError, type GigRepo } from '../gigs/repo.js';
import type { InboundMessage } from '../whatsapp.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export type ProposalKind = 'GIG_ENQUIRY' | 'TRAVEL' | 'MEDIA' | 'NOTE';

export interface Proposal {
  id: string;
  kind: ProposalKind;
  messageType: string;
  senderName: string | null;
  senderPhone: string | null;
  body: string | null;
  enquiry: ParsedEnquiry | null;
  legs: ParsedLeg[];
  media: { mediaId: string | null; mimeType: string | null; filename: string | null } | null;
  receivedAt: string;
}

export interface EnquiryEdits { title?: string; eventDate?: string; venueName?: string; cityIata?: string; grossFeePaise?: number; category?: string }

/**
 * Turns messages that arrive on the studio WhatsApp number into things to approve (EP-02). The reader is rule-based: it understands a
 * typed enquiry ("wedding in Jaipur on 14 Feb, budget 1.5 lakh") and a pasted booking, and lists everything else (voice notes, photos,
 * documents) so nothing is lost. It does NOT transcribe audio or read images, and it never writes a gig without a manager's approval.
 */
export class IngestService {
  constructor(private readonly db: Db, private readonly gigs: GigRepo, private readonly daySheets: DaySheetRepo) {}

  /** Called by the webhook pipeline for each stored message. Idempotent per message. System role: the sender is not a signed-in user. */
  async handle(workspaceId: string, m: InboundMessage): Promise<ProposalKind | null> {
    const today = todayIST(new Date((Number(m.timestamp) || Date.now() / 1000) * 1000));
    let kind: ProposalKind;
    let payload: Record<string, unknown> = {};
    const text = m.type === 'text' ? (m.text ?? '').trim() : '';
    if (m.type === 'text' && text) {
      const legs = parseTravelText(text, { today }).filter((l) => !l.missing.includes('departure time') || l.mode === 'HOTEL');
      const enquiry = parseEnquiry(text, { today });
      if (legs.length && !enquiry.looksLikeEnquiry) { kind = 'TRAVEL'; payload = { legs }; }
      else if (enquiry.looksLikeEnquiry) { kind = 'GIG_ENQUIRY'; payload = { enquiry }; }
      else kind = 'NOTE';
    } else if (m.mediaId) {
      kind = 'MEDIA';
      payload = { media: { mediaId: m.mediaId, mimeType: m.mimeType ?? null, filename: m.filename ?? null } };
    } else {
      return null; // reactions, stickers, locations: nothing to approve
    }
    const r = await this.db.query(
      `INSERT INTO ingest_proposals (workspace_id, source_message_id, sender_wa_id, sender_name, kind, message_type, body, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT (workspace_id, source_message_id) DO NOTHING RETURNING proposal_id`,
      [workspaceId, m.id, m.from, m.fromName ?? null, kind, m.type, text ? text.slice(0, 8000) : null, JSON.stringify(payload)],
    );
    return r.rows.length ? kind : null;
  }

  private async manage(tx: Db, ws: string): Promise<void> {
    const r = await tx.query<{ role: string | null; ok: boolean }>(`SELECT app.role_in($1) AS role, app.can_manage($1) AS ok`, [ws]);
    if (!r.rows[0]?.role) throw new WsError('NOT_FOUND');
    if (!r.rows[0].ok) throw new WsError('FORBIDDEN');
  }

  list(userId: string, ws: string): Promise<Proposal[]> {
    return this.db
      .asUser(userId, async (tx) => {
        await this.manage(tx, ws);
        const r = await tx.query<{ id: string; kind: ProposalKind; mt: string; name: string | null; wa: string | null; body: string | null; payload: { enquiry?: ParsedEnquiry; legs?: ParsedLeg[]; media?: Proposal['media'] }; at: string }>(
          `SELECT proposal_id AS id, kind, message_type AS mt, sender_name AS name, sender_wa_id AS wa, body, payload,
                  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
           FROM ingest_proposals WHERE workspace_id = $1 AND status = 'PENDING' ORDER BY created_at DESC, proposal_id LIMIT 200`,
          [ws],
        );
        return r.rows.map((x) => ({
          id: x.id, kind: x.kind, messageType: x.mt, senderName: x.name, senderPhone: x.wa ? `+${x.wa}` : null, body: x.body,
          enquiry: x.payload.enquiry ?? null, legs: x.payload.legs ?? [], media: x.payload.media ?? null, receivedAt: x.at,
        }));
      })
      .catch(mapDbError);
  }

  private async load(tx: Db, ws: string, id: string) {
    const r = await tx.query<{ kind: ProposalKind; payload: { enquiry?: ParsedEnquiry; legs?: ParsedLeg[] }; status: string }>(
      `SELECT kind, payload, status FROM ingest_proposals WHERE proposal_id = $1 AND workspace_id = $2 FOR UPDATE`, [id, ws]);
    const p = r.rows[0];
    if (!p) throw new WsError('NOT_FOUND');
    if (p.status !== 'PENDING') throw new WsError('NOT_FOUND', 'That item has already been dealt with');
    return p;
  }

  /** A draft gig from an enquiry. It starts as an INQUIRY, so it holds no date and tells nobody. The manager may correct fields first. */
  approveEnquiry(userId: string, ws: string, id: string, edits: EnquiryEdits = {}): Promise<{ gigId: string }> {
    return this.db
      .asUser(userId, async (tx) => {
        await this.manage(tx, ws);
        const p = await this.load(tx, ws, id);
        if (p.kind !== 'GIG_ENQUIRY' || !p.payload.enquiry) throw new WsError('INVALID', 'That message is not a booking enquiry');
        return p.payload.enquiry;
      })
      .then(async (e) => {
        const eventDate = edits.eventDate ?? e.eventDate;
        if (!eventDate) throw new WsError('INVALID', 'Add the date first');
        let gigId: string;
        try {
          const r = await this.gigs.create(userId, {
            workspaceId: ws, status: 'INQUIRY', eventDate, title: (edits.title ?? e.title).slice(0, 200), category: edits.category ?? e.category,
            ...((edits.venueName ?? e.venueName) ? { venueName: (edits.venueName ?? e.venueName)! } : {}),
            ...((edits.cityIata ?? e.cityIata) ? { cityIata: (edits.cityIata ?? e.cityIata)! } : {}),
            ...((edits.grossFeePaise ?? e.grossFeePaise) !== undefined ? { grossFeePaise: (edits.grossFeePaise ?? e.grossFeePaise)! } : {}),
          });
          gigId = r.gig.id;
        } catch (err) {
          if (err instanceof GigError) throw new WsError(err.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'INVALID', err.message);
          throw err;
        }
        await this.decide(userId, ws, id, 'APPROVED', gigId);
        return { gigId };
      });
  }

  /** Adds the proposed legs to a gig as the approver's own travel. Legs that lack a start time (or, for flights, a route) are skipped and counted. */
  approveTravel(userId: string, ws: string, id: string, gigId: string): Promise<{ added: number; skipped: number }> {
    return this.db
      .asUser(userId, async (tx) => {
        await this.manage(tx, ws);
        const p = await this.load(tx, ws, id);
        if (p.kind !== 'TRAVEL') throw new WsError('INVALID', 'That message is not a booking');
        return p.payload.legs ?? [];
      })
      .then(async (legs) => {
        let added = 0, skipped = 0;
        for (const l of legs) {
          const ok = l.depAt && (l.mode === 'HOTEL' ? l.hotelName : l.mode === 'FLIGHT' ? l.carrierCode && l.flightNumber && l.originIata && l.destIata : l.flightNumber);
          if (!ok) { skipped++; continue; }
          try {
            await this.daySheets.addTravel(userId, gigId, {
              mode: l.mode, ...(l.carrierCode ? { carrierCode: l.carrierCode } : {}), ...(l.flightNumber ? { flightNumber: l.flightNumber } : {}), ...(l.pnr ? { pnr: l.pnr } : {}),
              ...(l.originIata ? { originIata: l.originIata } : {}), ...(l.destIata ? { destIata: l.destIata } : {}), ...(l.depAt ? { depAt: l.depAt } : {}), ...(l.arrAt ? { arrAt: l.arrAt } : {}),
              ...(l.hotelName ? { hotelName: l.hotelName } : {}), ...(l.confirmationNo ? { confirmationNo: l.confirmationNo } : {}),
            });
            added++;
          } catch (err) {
            if (err instanceof GigError) throw new WsError(err.code === 'NOT_FOUND' ? 'NOT_FOUND' : err.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'INVALID', err.message);
            throw err;
          }
        }
        if (!added) throw new WsError('INVALID', 'None of those bookings has enough detail to add');
        await this.decide(userId, ws, id, 'APPROVED', gigId);
        return { added, skipped };
      });
  }

  /** "Done" or "not for me": takes it off the list. */
  dismiss(userId: string, ws: string, id: string): Promise<void> {
    return this.decide(userId, ws, id, 'DISMISSED', null);
  }

  private decide(userId: string, ws: string, id: string, to: 'APPROVED' | 'DISMISSED', gigId: string | null): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        await this.manage(tx, ws);
        await this.load(tx, ws, id);
        await tx.query(`UPDATE ingest_proposals SET status = $3, gig_id = $4, decided_by = $5, decided_at = now() WHERE proposal_id = $1 AND workspace_id = $2`, [id, ws, to, gigId, userId]);
      })
      .catch(mapDbError);
  }
}
