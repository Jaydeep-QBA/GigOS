import { createHash, randomBytes } from 'node:crypto';
import { formatDateIN } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { normalizePhone } from '../auth/phone.js';
import type { WhatsAppSender } from '../notify/senders.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

/** Pre-approved WhatsApp Utility templates (to be submitted to Meta). */
export const SUB_OFFER_TEMPLATE = 'sub_offer_v1'; // {{1}} sub, {{2}} artist, {{3}} "gig on date", {{4}} pay, {{5}} link
export const SUB_FILLED_TEMPLATE = 'sub_filled_v1'; // {{1}} sub, {{2}} gig

const TS = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN')}`;
const MIN = 60_000;

export interface SubOut { subId: string; name: string; phone: string; roleLabel: string; cityIata: string | null; callRank: number }
export type SlotStatus = 'OPEN' | 'FILLED' | 'EXHAUSTED' | 'CANCELLED';
export interface OfferOut { offerId: string; subName: string; step: number; status: 'QUEUED' | 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'CLOSED'; sentAt: string | null; expiresAt: string | null; respondedAt: string | null }
export interface EventOut { seq: number; at: string; kind: string; subName: string | null; detail: string | null }
export interface SlotOut {
  slotId: string; gigId: string; roleLabel: string; mode: 'AUTO' | 'SHOTGUN'; status: SlotStatus; timerMinutes: number; payoutPaise: number;
  onboarding: 'ADDED' | 'INVITED' | null; filledBy: string | null; offers: OfferOut[]; events: EventOut[];
  /** True when the one-by-one cascade ran out of people: the app suggests Shotgun. */
  suggestShotgun: boolean;
}
export interface PublicOffer { subName: string; artist: string; gig: { title: string; eventDate: string; venue: string | null; city: string | null }; roleLabel: string; payoutPaise: number; state: 'OPEN' | 'ACCEPTED' | 'DECLINED' | 'FILLED' | 'EXPIRED' | 'CANCELLED'; expiresAt: string | null }
export type RespondResult = { result: 'ACCEPTED' | 'DECLINED' | 'TOO_LATE'; message: string };

interface Out { phone: string; template: string; params: string[]; slotId: string; workspaceId: string; subName: string }
interface SlotRow { slot_id: string; gig_id: string; ws: string; role: string; mode: 'AUTO' | 'SHOTGUN'; timer: number; status: SlotStatus; pay: string; replaces: string | null; by: string | null }

/**
 * The sub cascade. Auto-Book asks the first-call sub, then the next when someone declines or the timer runs out; Shotgun asks
 * everyone eligible at once and the first yes wins. A yes is a compare-and-set on the slot, so two at once can never both book.
 */
export class SubService {
  constructor(
    private readonly db: Db,
    private readonly whatsapp: WhatsAppSender | null,
    private readonly baseUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---- roster -------------------------------------------------------------------------------------------------
  addSub(userId: string, ws: string, p: { name: string; phone: string; roleLabel: string; cityIata?: string | null; callRank?: number }): Promise<SubOut> {
    const phone = normalizePhone(p.phone);
    if (!phone) throw new WsError('INVALID', 'Enter a valid mobile number');
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO subs (workspace_id, name, phone_e164, role_label, city_iata, call_rank) VALUES ($1, btrim($2), $3, btrim($4), upper($5), $6)
         ON CONFLICT (workspace_id, phone_e164, lower(btrim(role_label))) DO UPDATE SET name = EXCLUDED.name, city_iata = EXCLUDED.city_iata, call_rank = EXCLUDED.call_rank, active = true
         RETURNING sub_id AS id`, [ws, p.name, phone, p.roleLabel, p.cityIata ?? null, p.callRank ?? 100]);
      return (await this.loadSubs(tx, ws, r.rows[0]!.id))[0]!;
    }).catch(mapDbError);
  }

  private async loadSubs(tx: Db, ws: string, only?: string): Promise<SubOut[]> {
    const r = await tx.query<{ id: string; name: string; phone: string; role: string; city: string | null; rank: number }>(
      `SELECT sub_id AS id, name, phone_e164 AS phone, role_label AS role, city_iata AS city, call_rank AS rank FROM subs WHERE workspace_id = $1 AND active ${only ? 'AND sub_id = $2' : ''} ORDER BY role_label, call_rank, name`, only ? [ws, only] : [ws]);
    return r.rows.map((x) => ({ subId: x.id, name: x.name, phone: x.phone, roleLabel: x.role, cityIata: x.city, callRank: x.rank }));
  }

  subs(userId: string, ws: string): Promise<SubOut[]> {
    return this.db.asUser(userId, (tx) => this.loadSubs(tx, ws)).catch(mapDbError);
  }

  removeSub(userId: string, ws: string, subId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query(`UPDATE subs SET active = false WHERE sub_id = $1 AND workspace_id = $2 AND active RETURNING sub_id`, [subId, ws]);
      if (!r.rows.length) throw new WsError('NOT_FOUND');
    }).catch(mapDbError);
  }

  // ---- starting a cascade -------------------------------------------------------------------------------------
  async start(userId: string, gigId: string, p: { roleLabel?: string; mode: 'AUTO' | 'SHOTGUN'; timerMinutes?: number; payoutPaise?: number; replacesSplitId?: string }): Promise<SlotOut> {
    const out: Out[] = [];
    const slotId = await this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ ws: string; status: string; city: string | null; manage: boolean }>(`SELECT workspace_id AS ws, status, venue_city_iata AS city, app.can_manage(workspace_id) AS manage FROM gigs WHERE gig_id = $1`, [gigId]);
      const gig = g.rows[0];
      if (!gig) throw new WsError('NOT_FOUND');
      if (!gig.manage) throw new WsError('FORBIDDEN');
      if (gig.status === 'CANCELLED' || gig.status === 'COMPLETED') throw new WsError('INVALID', 'This gig is no longer open for a sub');
      let role = p.roleLabel?.trim() ?? '';
      let pay = p.payoutPaise;
      if (p.replacesSplitId) {
        const s = await tx.query<{ role: string; pay: string }>(`SELECT role_label AS role, payout_paise::text AS pay FROM gig_lineup_splits WHERE split_id = $1 AND gig_id = $2`, [p.replacesSplitId, gigId]);
        if (!s.rows[0]) throw new WsError('NOT_FOUND', 'That line is not on this gig');
        role = role || s.rows[0].role;
        pay = pay ?? Number(s.rows[0].pay);
      }
      if (!role) throw new WsError('INVALID', 'Say which role needs a sub');
      const timer = p.timerMinutes ?? 120;
      if (!Number.isInteger(timer) || timer < 5 || timer > 1440) throw new WsError('INVALID', 'The response time must be between 5 minutes and 24 hours');
      const eligible = await tx.query<{ sub_id: string; name: string; phone: string }>(
        `SELECT sub_id, name, phone_e164 AS phone FROM subs s
         WHERE workspace_id = $1 AND active AND lower(btrim(role_label)) = lower($2)
           AND (city_iata IS NULL OR $3::text IS NULL OR city_iata = $3)
           AND NOT app.sub_is_busy($1, phone_e164, $4)
         ORDER BY call_rank, name`, [gig.ws, role, gig.city, gigId]);
      if (!eligible.rows.length) throw new WsError('INVALID', `No ${role} sub is free for this date. Add subs under Subs, or check their city and other bookings.`);
      const slot = await tx.query<{ id: string }>(
        `INSERT INTO sub_slots (gig_id, workspace_id, replaces_split_id, role_label, payout_paise, mode, timer_minutes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING slot_id AS id`,
        [gigId, gig.ws, p.replacesSplitId ?? null, role, pay ?? 0, p.mode, timer, userId]);
      const id = slot.rows[0]!.id;
      for (const [i, e] of eligible.rows.entries()) await tx.query(`INSERT INTO sub_offers (slot_id, workspace_id, sub_id, step) VALUES ($1,$2,$3,$4)`, [id, gig.ws, e.sub_id, i + 1]);
      await this.event(tx, id, gig.ws, 'START', null, `${p.mode === 'AUTO' ? 'Auto-Book' : 'Shotgun'} for ${role}, ${eligible.rows.length} eligible`);
      const row = await this.slotRow(tx, id);
      await this.advance(tx, row, this.now(), out, true);
      return id;
    }).catch((e: Error) => {
      if (/sub_slots_one_open/.test(e.message)) throw new WsError('DUPLICATE', 'A call for that role is already open on this gig');
      return mapDbError(e);
    });
    await this.flush(out);
    return this.slot(userId, slotId);
  }

  private async slotRow(tx: Db, id: string, lock = false): Promise<SlotRow> {
    const r = await tx.query<SlotRow>(`SELECT slot_id, gig_id, workspace_id AS ws, role_label AS role, mode, timer_minutes AS timer, status, payout_paise::text AS pay, replaces_split_id AS replaces, created_by AS by FROM sub_slots WHERE slot_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
    if (!r.rows[0]) throw new WsError('NOT_FOUND');
    return r.rows[0];
  }

  private async event(tx: Db, slotId: string, ws: string, kind: string, subName: string | null, detail: string | null): Promise<void> {
    await tx.query(`INSERT INTO sub_events (slot_id, workspace_id, at, kind, sub_name, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [slotId, ws, this.now().toISOString(), kind, subName, detail]);
  }

  /** Give a queued offer its link and its clock, and queue the WhatsApp message to go out after the commit. */
  private async activate(tx: Db, slot: SlotRow, offerId: string, now: Date, out: Out[]): Promise<void> {
    const token = randomBytes(24).toString('base64url');
    const exp = new Date(now.getTime() + slot.timer * MIN);
    const o = await tx.query<{ name: string; phone: string }>(
      `UPDATE sub_offers o SET status = 'PENDING', token_hash = $2, sent_at = $3, expires_at = $4 FROM subs s WHERE o.offer_id = $1 AND s.sub_id = o.sub_id RETURNING s.name, s.phone_e164 AS phone`, [offerId, hashToken(token), now.toISOString(), exp.toISOString()]);
    const sub = o.rows[0]!;
    const g = await tx.query<{ title: string; date: string; artist: string }>(`SELECT g.title, g.event_date::text AS date, w.name AS artist FROM gigs g JOIN workspaces w ON w.workspace_id = g.workspace_id WHERE g.gig_id = $1`, [slot.gig_id]);
    const gg = g.rows[0]!;
    out.push({ phone: sub.phone, template: SUB_OFFER_TEMPLATE, params: [sub.name, gg.artist, `${gg.title} on ${formatDateIN(gg.date)}`, rupees(Number(slot.pay)), `${this.baseUrl}/sub/${token}`], slotId: slot.slot_id, workspaceId: slot.ws, subName: sub.name });
    await this.event(tx, slot.slot_id, slot.ws, 'OFFER', sub.name, `Asked on WhatsApp; answer by ${exp.toISOString()}`);
  }

  /** Move a slot along: ask the next person, or call it exhausted when there is nobody left to ask. */
  private async advance(tx: Db, slot: SlotRow, now: Date, out: Out[], first = false): Promise<void> {
    if (slot.status !== 'OPEN') return;
    const pending = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM sub_offers WHERE slot_id = $1 AND status = 'PENDING'`, [slot.slot_id])).rows[0]!.n);
    const queued = await tx.query<{ id: string }>(`SELECT offer_id AS id FROM sub_offers WHERE slot_id = $1 AND status = 'QUEUED' ORDER BY step`, [slot.slot_id]);
    if (slot.mode === 'SHOTGUN') {
      if (first) for (const q of queued.rows) await this.activate(tx, slot, q.id, now, out);
      else if (pending === 0) await this.exhaust(tx, slot);
      return;
    }
    if (pending > 0) return;
    if (queued.rows[0]) await this.activate(tx, slot, queued.rows[0].id, now, out);
    else await this.exhaust(tx, slot);
  }

  private async exhaust(tx: Db, slot: SlotRow): Promise<void> {
    await tx.query(`UPDATE sub_slots SET status = 'EXHAUSTED' WHERE slot_id = $1 AND status = 'OPEN'`, [slot.slot_id]);
    await this.event(tx, slot.slot_id, slot.ws, 'EXHAUSTED', null, slot.mode === 'AUTO' ? 'Nobody accepted. Try Shotgun to ask everyone at once.' : 'Nobody accepted.');
  }

  /** Sends after the commit. A failed send is written to the feed so the admin can share the link by hand. */
  private async flush(out: Out[]): Promise<void> {
    for (const m of out) {
      let err: string | null = null;
      if (!this.whatsapp) err = 'WhatsApp is not set up';
      else {
        const r = await this.whatsapp.sendTemplate(m.phone, m.template, m.params).catch((e: Error) => ({ ok: false as const, permanent: false, error: e.message }));
        if (!r.ok) err = r.error;
      }
      if (err) await this.db.transaction((tx) => this.event(tx, m.slotId, m.workspaceId, 'SEND_FAILED', m.subName, `${err}. Use "Get link" to share it yourself.`));
    }
  }

  // ---- watching ----------------------------------------------------------------------------------------------
  slot(userId: string, slotId: string): Promise<SlotOut> {
    return this.db.asUser(userId, async (tx) => {
      const s = await this.slotRow(tx, slotId);
      const x = await tx.query<{ onboarding: SlotOut['onboarding']; filled: string | null }>(`SELECT s.onboarding, b.name AS filled FROM sub_slots s LEFT JOIN subs b ON b.sub_id = s.filled_sub_id WHERE s.slot_id = $1`, [slotId]);
      const o = await tx.query<{ id: string; name: string; step: number; status: OfferOut['status']; sent: string | null; exp: string | null; resp: string | null }>(
        `SELECT o.offer_id AS id, b.name, o.step, o.status, ${TS('o.sent_at')} AS sent, ${TS('o.expires_at')} AS exp, ${TS('o.responded_at')} AS resp FROM sub_offers o JOIN subs b ON b.sub_id = o.sub_id WHERE o.slot_id = $1 ORDER BY o.step`, [slotId]);
      const ev = await tx.query<{ seq: string; at: string; kind: string; name: string | null; detail: string | null }>(`SELECT seq::text, ${TS('at')} AS at, kind, sub_name AS name, detail FROM sub_events WHERE slot_id = $1 ORDER BY seq`, [slotId]);
      return {
        slotId, gigId: s.gig_id, roleLabel: s.role, mode: s.mode, status: s.status, timerMinutes: s.timer, payoutPaise: Number(s.pay), onboarding: x.rows[0]?.onboarding ?? null, filledBy: x.rows[0]?.filled ?? null,
        offers: o.rows.map((r) => ({ offerId: r.id, subName: r.name, step: r.step, status: r.status, sentAt: r.sent, expiresAt: r.exp, respondedAt: r.resp })),
        events: ev.rows.map((r) => ({ seq: Number(r.seq), at: r.at, kind: r.kind, subName: r.name, detail: r.detail })),
        suggestShotgun: s.status === 'EXHAUSTED' && s.mode === 'AUTO',
      };
    }).catch(mapDbError);
  }

  slotsForGig(userId: string, gigId: string): Promise<SlotOut[]> {
    return this.db.asUser(userId, async (tx) => (await tx.query<{ id: string }>(`SELECT slot_id AS id FROM sub_slots WHERE gig_id = $1 ORDER BY created_at DESC`, [gigId])).rows.map((r) => r.id)).catch(mapDbError)
      .then((ids) => Promise.all(ids.map((id) => this.slot(userId, id))));
  }

  cancel(userId: string, slotId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      const s = await this.slotRow(tx, slotId, true);
      if (s.status !== 'OPEN') throw new WsError('INVALID', 'This call is already closed');
      await tx.query(`UPDATE sub_slots SET status = 'CANCELLED' WHERE slot_id = $1`, [slotId]);
      await tx.query(`UPDATE sub_offers SET status = 'CLOSED' WHERE slot_id = $1 AND status IN ('PENDING', 'QUEUED')`, [slotId]);
      await this.event(tx, slotId, s.ws, 'CANCELLED', null, 'Cancelled by the admin');
    }).catch(mapDbError);
  }

  /** A fresh link for a sub whose message did not arrive. The old link stops working. */
  link(userId: string, slotId: string, offerId: string): Promise<{ link: string }> {
    return this.db.asUser(userId, async (tx) => {
      const s = await this.slotRow(tx, slotId, true);
      const token = randomBytes(24).toString('base64url');
      const r = await tx.query<{ name: string }>(
        `UPDATE sub_offers o SET token_hash = $3 FROM subs b WHERE o.offer_id = $1 AND o.slot_id = $2 AND o.status = 'PENDING' AND b.sub_id = o.sub_id RETURNING b.name`, [offerId, slotId, hashToken(token)]);
      if (!r.rows[0] || s.status !== 'OPEN') throw new WsError('INVALID', 'That offer is not waiting for an answer');
      await this.event(tx, slotId, s.ws, 'LINK', r.rows[0].name, 'New link made for sharing by hand');
      return { link: `${this.baseUrl}/sub/${token}` };
    }).catch(mapDbError);
  }

  // ---- the sub's side (no account) ----------------------------------------------------------------------------
  async publicView(token: string): Promise<PublicOffer> {
    return this.db.transaction(async (tx) => {
      const r = await tx.query<{ sub: string; artist: string; title: string; date: string; venue: string | null; city: string | null; role: string; pay: string; st: SlotStatus; os: OfferOut['status']; exp: string | null }>(
        `SELECT b.name AS sub, w.name AS artist, g.title, g.event_date::text AS date, g.venue_name AS venue, g.venue_city_iata AS city, s.role_label AS role, s.payout_paise::text AS pay, s.status AS st, o.status AS os, ${TS('o.expires_at')} AS exp
         FROM sub_offers o JOIN sub_slots s ON s.slot_id = o.slot_id JOIN subs b ON b.sub_id = o.sub_id JOIN gigs g ON g.gig_id = s.gig_id JOIN workspaces w ON w.workspace_id = s.workspace_id WHERE o.token_hash = $1`, [hashToken(token)]);
      const x = r.rows[0];
      if (!x) throw new WsError('NOT_FOUND', 'This link is not valid');
      const expired = x.os === 'PENDING' && x.exp !== null && Date.parse(x.exp) <= this.now().getTime();
      const state: PublicOffer['state'] = x.os === 'ACCEPTED' ? 'ACCEPTED' : x.os === 'DECLINED' ? 'DECLINED' : x.st === 'CANCELLED' ? 'CANCELLED' : x.st === 'FILLED' || x.os === 'CLOSED' ? 'FILLED' : x.os === 'EXPIRED' || expired || x.st === 'EXHAUSTED' ? 'EXPIRED' : 'OPEN';
      return { subName: x.sub, artist: x.artist, gig: { title: x.title, eventDate: x.date, venue: x.venue, city: x.city }, roleLabel: x.role, payoutPaise: Number(x.pay), state, expiresAt: x.exp };
    });
  }

  async respond(token: string, answer: 'ACCEPT' | 'DECLINE'): Promise<RespondResult> {
    const out: Out[] = [];
    const res = await this.db.transaction(async (tx) => {
      const o = await tx.query<{ offer_id: string; slot_id: string; sub_id: string; status: OfferOut['status']; exp: string | null; name: string; phone: string }>(
        `SELECT o.offer_id, o.slot_id, o.sub_id, o.status, ${TS('o.expires_at')} AS exp, b.name, b.phone_e164 AS phone FROM sub_offers o JOIN subs b ON b.sub_id = o.sub_id WHERE o.token_hash = $1`, [hashToken(token)]);
      const offer = o.rows[0];
      if (!offer) throw new WsError('NOT_FOUND', 'This link is not valid');
      const slot = await this.slotRow(tx, offer.slot_id, true); // the lock: whoever gets here second sees the slot already filled
      const now = this.now();
      const cur = (await tx.query<{ status: OfferOut['status'] }>(`SELECT status FROM sub_offers WHERE offer_id = $1 FOR UPDATE`, [offer.offer_id])).rows[0]!;
      const late = cur.status !== 'PENDING' || slot.status !== 'OPEN' || (offer.exp !== null && Date.parse(offer.exp) <= now.getTime());
      if (late) {
        if (cur.status === 'PENDING' && slot.status === 'OPEN') return { result: 'TOO_LATE', message: 'Sorry, the time to answer has passed.' } as RespondResult;
        if (answer === 'ACCEPT') await this.event(tx, slot.slot_id, slot.ws, 'LATE_ACCEPT', offer.name, 'Tried to accept after the slot was closed. No booking made.');
        return { result: 'TOO_LATE', message: cur.status === 'ACCEPTED' ? 'You are already booked for this gig.' : 'Sorry, this slot has been filled.' } as RespondResult;
      }
      if (answer === 'DECLINE') {
        await tx.query(`UPDATE sub_offers SET status = 'DECLINED', responded_at = $2 WHERE offer_id = $1`, [offer.offer_id, now.toISOString()]);
        await this.event(tx, slot.slot_id, slot.ws, 'DECLINED', offer.name, null);
        await this.advance(tx, slot, now, out);
        return { result: 'DECLINED', message: 'Thanks for letting us know.' } as RespondResult;
      }
      // First yes wins.
      const won = await tx.query(`UPDATE sub_slots SET status = 'FILLED', filled_sub_id = $2, filled_at = $3 WHERE slot_id = $1 AND status = 'OPEN' RETURNING slot_id`, [slot.slot_id, offer.sub_id, now.toISOString()]);
      if (!won.rows.length) return { result: 'TOO_LATE', message: 'Sorry, this slot has been filled.' } as RespondResult;
      await tx.query(`UPDATE sub_offers SET status = 'ACCEPTED', responded_at = $2 WHERE offer_id = $1`, [offer.offer_id, now.toISOString()]);
      const others = await tx.query<{ name: string; phone: string }>(
        `UPDATE sub_offers o SET status = 'CLOSED' FROM subs b WHERE o.slot_id = $1 AND o.offer_id <> $2 AND o.status IN ('PENDING', 'QUEUED') AND b.sub_id = o.sub_id RETURNING b.name, b.phone_e164 AS phone, (o.sent_at IS NOT NULL) AS was_asked`, [slot.slot_id, offer.offer_id]);
      await this.event(tx, slot.slot_id, slot.ws, 'ACCEPTED', offer.name, 'First yes wins; the slot is filled');
      const g = await tx.query<{ title: string }>(`SELECT title FROM gigs WHERE gig_id = $1`, [slot.gig_id]);
      for (const x of others.rows as { name: string; phone: string; was_asked: boolean }[]) {
        if (x.was_asked) out.push({ phone: x.phone, template: SUB_FILLED_TEMPLATE, params: [x.name, g.rows[0]!.title], slotId: slot.slot_id, workspaceId: slot.ws, subName: x.name });
      }
      await this.onboard(tx, slot, offer);
      return { result: 'ACCEPTED', message: 'You are booked. The day sheet comes to you once you sign in to StageLedger with this number.' } as RespondResult;
    });
    await this.flush(out);
    return res;
  }

  /** US-03.15: the sub joins the band as crew, is put on the gig with the agreed pay, and the person they replace comes off. */
  private async onboard(tx: Db, slot: SlotRow, sub: { sub_id: string; name: string; phone: string }): Promise<void> {
    const u = await tx.query<{ user_id: string }>(`SELECT user_id FROM users WHERE phone_e164 = $1 AND deleted_at IS NULL`, [sub.phone]);
    let how: 'ADDED' | 'INVITED';
    if (u.rows[0]) {
      const uid = u.rows[0].user_id;
      await tx.query(`INSERT INTO workspace_members (workspace_id, user_id, role, default_instrument) VALUES ($1,$2,'ROLE_CREW',$3) ON CONFLICT (workspace_id, user_id) DO NOTHING`, [slot.ws, uid, slot.role]);
      await tx.query(`INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status, payout_paise) VALUES ($1,$2,$3,$4,'ACCEPTED',$5) ON CONFLICT (gig_id, user_id, role_label) DO UPDATE SET offer_status = 'ACCEPTED', payout_paise = EXCLUDED.payout_paise`, [slot.gig_id, slot.ws, uid, slot.role, slot.pay]);
      how = 'ADDED';
    } else {
      // No account yet: an invitation goes out, and the admin adds them to the lineup when they join.
      await tx.query(`INSERT INTO invitations (workspace_id, phone_e164, role, default_instrument, default_fee_paise, invited_by) SELECT $1,$2,'ROLE_CREW',$3,$4,$5 WHERE $5::uuid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invitations WHERE workspace_id = $1 AND phone_e164 = $2 AND status = 'PENDING')`,
        [slot.ws, sub.phone, slot.role, slot.pay, slot.by]);
      how = 'INVITED';
    }
    if (slot.replaces) await tx.query(`UPDATE gig_lineup_splits SET offer_status = 'SUB_CASCADED' WHERE split_id = $1`, [slot.replaces]);
    await tx.query(`UPDATE sub_slots SET onboarding = $2 WHERE slot_id = $1`, [slot.slot_id, how]);
    await this.event(tx, slot.slot_id, slot.ws, 'ONBOARDED', sub.name, how === 'ADDED' ? 'Added to the band as crew and put on the gig with the agreed pay' : 'Not on StageLedger yet: invited to join. Add them to the lineup once they have.');
  }

  /** Moves timed-out offers on. Run every few seconds by the worker; also safe to run any time. */
  async tick(now: Date = this.now()): Promise<{ expired: number }> {
    const out: Out[] = [];
    const n = await this.db.transaction(async (tx) => {
      const due = await tx.query<{ id: string }>(`SELECT DISTINCT s.slot_id AS id FROM sub_slots s JOIN sub_offers o ON o.slot_id = s.slot_id WHERE s.status = 'OPEN' AND o.status = 'PENDING' AND o.expires_at <= $1`, [now.toISOString()]);
      let count = 0;
      for (const d of due.rows) {
        const slot = await this.slotRow(tx, d.id, true);
        if (slot.status !== 'OPEN') continue;
        const ex = await tx.query<{ name: string }>(`UPDATE sub_offers o SET status = 'EXPIRED' FROM subs b WHERE o.slot_id = $1 AND o.status = 'PENDING' AND o.expires_at <= $2 AND b.sub_id = o.sub_id RETURNING b.name`, [d.id, now.toISOString()]);
        for (const e of ex.rows) { count++; await this.event(tx, d.id, slot.ws, 'TIMEOUT', e.name, 'No answer in time'); }
        await this.advance(tx, slot, now, out);
      }
      return count;
    });
    await this.flush(out);
    return { expired: n };
  }
}
