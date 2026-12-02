import { checkGstin, checkOwnGstin, isStateCode, isValidPan, isValidVpa, type GstStatus } from '@stageledger/domain';
import { normalizePhone } from '../auth/phone.js';
import type { Db } from '../auth/users.js';
import type { SecretBox } from '../crypto/secretbox.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

export interface BankDetails {
  accountName: string;
  accountNumber: string;
  ifsc: string;
}

export interface TaxProfileInput {
  legalName: string;
  tradeName?: string;
  address: string;
  stateCode: string;
  gstStatus: GstStatus;
  gstin?: string;
  pan: string;
  udyamNumber?: string;
  udyamRegDate?: string;
  upiVpa?: string;
  bank?: BankDetails;
}

/** What the app may show: PAN and bank details are masked to their last digits. */
export interface TaxProfileView {
  legalName: string;
  tradeName: string | null;
  address: string;
  stateCode: string;
  gstStatus: GstStatus;
  gstin: string | null;
  panMasked: string;
  udyamNumber: string | null;
  udyamRegDate: string | null;
  upiVpa: string | null;
  bank: { last4: string; ifsc: string } | null;
  /** The Udyam certificate PDF has been uploaded (needed for the ODR pack). */
  udyamCertificate: boolean;
}

/** Everything an invoice needs from the supplier, decrypted. Never returned by an API route. */
export interface SupplierSecrets {
  legalName: string;
  tradeName: string | null;
  address: string;
  stateCode: string;
  gstStatus: GstStatus;
  gstin: string | null;
  pan: string;
  panHash: string;
  udyamNumber: string | null;
  udyamRegDate: string | null;
  upiVpa: string | null;
  bank: BankDetails | null;
}

const UDYAM = /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export function validateProfile(i: TaxProfileInput): void {
  const bad = (m: string) => {
    throw new WsError('INVALID', m);
  };
  if (!i.legalName.trim()) bad('Enter the legal name');
  if (!i.address.trim()) bad('Enter the address');
  if (!isStateCode(i.stateCode)) bad('Choose a valid state');
  if (!isValidPan(i.pan.toUpperCase())) bad('Enter a valid PAN, e.g. AABCM4120F');
  if (i.gstStatus === 'REGULAR' && !i.gstin) bad('A GST-registered supplier needs a GSTIN');
  if (i.gstStatus !== 'REGULAR' && i.gstin) bad('Remove the GSTIN, or set the status to Regular');
  if (i.gstin) {
    const r = checkOwnGstin(i.gstin.toUpperCase(), i.stateCode, i.pan.toUpperCase());
    if (!r.ok) bad(r.reason);
  }
  if (i.udyamNumber && !UDYAM.test(i.udyamNumber.toUpperCase())) bad('Udyam number looks like UDYAM-KR-03-0148920');
  if ((i.udyamNumber && !i.udyamRegDate) || (!i.udyamNumber && i.udyamRegDate)) bad('Enter both the Udyam number and its registration date');
  if (i.upiVpa && !isValidVpa(i.upiVpa)) bad('Enter a valid UPI ID, e.g. name@okicici');
  if (i.bank) {
    if (!IFSC.test(i.bank.ifsc.toUpperCase())) bad('Enter a valid IFSC, e.g. HDFC0001204');
    if (!/^\d{6,18}$/.test(i.bank.accountNumber)) bad('Enter the account number (digits only)');
    if (!i.bank.accountName.trim()) bad('Enter the account holder name');
  }
}

/** The supplier's tax profile per workspace. Writes need a manager; the accountant can read. Crew see nothing. */
export class TaxProfileRepo {
  constructor(
    private readonly db: Db,
    private readonly box: SecretBox,
  ) {}

  private async requireManager(tx: Db, wsId: string): Promise<void> {
    const role = (await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r;
    if (!role) throw new WsError('NOT_FOUND');
    if (role !== 'ROLE_ADMIN' && role !== 'ROLE_SOLO') throw new WsError('FORBIDDEN');
  }

  put(userId: string, wsId: string, i: TaxProfileInput): Promise<void> {
    validateProfile(i);
    const pan = i.pan.toUpperCase();
    return this.db
      .asUser(userId, async (tx) => {
        await this.requireManager(tx, wsId);
        const before = (await tx.query<{ legal_name: string; gstin: string | null; pan_hash: string }>(`SELECT legal_name, gstin, pan_hash FROM workspace_tax_profiles WHERE workspace_id = $1`, [wsId])).rows[0];
        await tx.query(
          `INSERT INTO workspace_tax_profiles (workspace_id, legal_name, trade_name, address, state_code, gst_status, gstin, pan_encrypted, pan_hash, pan_last4,
              udyam_number, udyam_reg_date, upi_vpa, bank_encrypted, bank_last4, ifsc, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, now())
           ON CONFLICT (workspace_id) DO UPDATE SET legal_name = EXCLUDED.legal_name, trade_name = EXCLUDED.trade_name, address = EXCLUDED.address, state_code = EXCLUDED.state_code,
              gst_status = EXCLUDED.gst_status, gstin = EXCLUDED.gstin, pan_encrypted = EXCLUDED.pan_encrypted, pan_hash = EXCLUDED.pan_hash, pan_last4 = EXCLUDED.pan_last4,
              udyam_number = EXCLUDED.udyam_number, udyam_reg_date = EXCLUDED.udyam_reg_date, upi_vpa = EXCLUDED.upi_vpa, bank_encrypted = EXCLUDED.bank_encrypted,
              bank_last4 = EXCLUDED.bank_last4, ifsc = EXCLUDED.ifsc, updated_at = now()`,
          [
            wsId, i.legalName.trim(), i.tradeName?.trim() || null, i.address.trim(), i.stateCode, i.gstStatus, i.gstin?.toUpperCase() ?? null,
            this.box.encrypt(pan), this.box.hash(pan), pan.slice(-4),
            i.udyamNumber?.toUpperCase() ?? null, i.udyamRegDate ?? null, i.upiVpa ?? null,
            i.bank ? this.box.encrypt(JSON.stringify({ ...i.bank, ifsc: i.bank.ifsc.toUpperCase() })) : null, i.bank ? i.bank.accountNumber.slice(-4) : null, i.bank?.ifsc.toUpperCase() ?? null,
          ],
        );
        // Corrections to legal name, PAN and GSTIN are audit-logged (US-01.03). The values themselves are not copied into the log.
        if (before) {
          const changed = [before.legal_name !== i.legalName.trim() && 'legalName', before.pan_hash !== this.box.hash(pan) && 'pan', (before.gstin ?? null) !== (i.gstin?.toUpperCase() ?? null) && 'gstin'].filter(Boolean);
          if (changed.length) await tx.query(`INSERT INTO rights_requests (user_id, kind, status, completed_at, detail) VALUES (app.current_user_id(), 'CORRECTION', 'DONE', now(), $1::jsonb)`, [JSON.stringify({ workspaceId: wsId, fields: changed })]);
        }
      })
      .catch(mapDbError);
  }

  get(userId: string, wsId: string): Promise<TaxProfileView | null> {
    return this.db.asUser(userId, async (tx) => {
      if (!(await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r) throw new WsError('NOT_FOUND');
      const r = await tx.query<{ legal_name: string; trade_name: string | null; address: string; state_code: string; gst_status: GstStatus; gstin: string | null; pan_last4: string; udyam_number: string | null; udyam: string | null; upi_vpa: string | null; bank_last4: string | null; ifsc: string | null; cert: boolean }>(
        `SELECT legal_name, trade_name, address, state_code, gst_status, gstin, pan_last4, udyam_number, to_char(udyam_reg_date, 'YYYY-MM-DD') AS udyam, upi_vpa, bank_last4, ifsc, (udyam_cert_evidence_id IS NOT NULL) AS cert FROM workspace_tax_profiles WHERE workspace_id = $1`,
        [wsId],
      );
      const p = r.rows[0];
      if (!p) return null;
      return {
        legalName: p.legal_name, tradeName: p.trade_name, address: p.address, stateCode: p.state_code, gstStatus: p.gst_status, gstin: p.gstin, panMasked: `••••••${p.pan_last4}`,
        udyamNumber: p.udyam_number, udyamRegDate: p.udyam, upiVpa: p.upi_vpa, bank: p.bank_last4 && p.ifsc ? { last4: p.bank_last4, ifsc: p.ifsc } : null, udyamCertificate: p.cert,
      };
    });
  }

  /** Decrypted supplier details for building an invoice. Internal use only. */
  async secrets(tx: Db, wsId: string): Promise<SupplierSecrets | null> {
    const r = await tx.query<{ legal_name: string; trade_name: string | null; address: string; state_code: string; gst_status: GstStatus; gstin: string | null; pan_encrypted: Uint8Array; pan_hash: string; udyam_number: string | null; udyam: string | null; upi_vpa: string | null; bank_encrypted: Uint8Array | null }>(
      `SELECT legal_name, trade_name, address, state_code, gst_status, gstin, pan_encrypted, pan_hash, udyam_number, to_char(udyam_reg_date, 'YYYY-MM-DD') AS udyam, upi_vpa, bank_encrypted FROM workspace_tax_profiles WHERE workspace_id = $1`,
      [wsId],
    );
    const p = r.rows[0];
    if (!p) return null;
    return {
      legalName: p.legal_name, tradeName: p.trade_name, address: p.address, stateCode: p.state_code, gstStatus: p.gst_status, gstin: p.gstin,
      pan: this.box.decrypt(p.pan_encrypted), panHash: p.pan_hash, udyamNumber: p.udyam_number, udyamRegDate: p.udyam, upiVpa: p.upi_vpa,
      bank: p.bank_encrypted ? (JSON.parse(this.box.decrypt(p.bank_encrypted)) as BankDetails) : null,
    };
  }
}

// ---- clients ----------------------------------------------------------------------------------------------

export interface ClientInput {
  entityName: string;
  contactName?: string;
  phone?: string;
  email?: string;
  address?: string;
  gstin?: string;
  tan?: string;
  pan?: string;
}

export interface ClientOut {
  id: string;
  entityName: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  gstin: string | null;
  registeredStateCode: string | null;
  isRegisteredB2b: boolean;
  tan: string | null;
  remindersPaused: boolean;
}

const TAN = /^[A-Z]{4}\d{5}[A-Z]$/;

function clientFields(i: ClientInput) {
  if (!i.entityName.trim()) throw new WsError('INVALID', 'Enter the client’s name');
  let state: string | null = null;
  const gstin = i.gstin?.trim().toUpperCase() || null;
  if (gstin) {
    const c = checkGstin(gstin);
    if (!c.valid) throw new WsError('INVALID', 'That GSTIN is not valid — check it against the client’s invoice or the GST portal');
    state = c.stateCode ?? null;
  }
  const tan = i.tan?.trim().toUpperCase() || null;
  if (tan && !TAN.test(tan)) throw new WsError('INVALID', 'A TAN looks like MUMP12345A');
  const pan = i.pan?.trim().toUpperCase() || null;
  if (pan && !isValidPan(pan)) throw new WsError('INVALID', 'Enter a valid PAN');
  const phone = i.phone?.trim() ? normalizePhone(i.phone) : null;
  if (i.phone?.trim() && !phone) throw new WsError('INVALID', 'Enter the client’s mobile number with 10 digits');
  const email = i.email?.trim() || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new WsError('INVALID', 'That email address does not look right');
  return { gstin, state, tan, pan, phone, email };
}

export class ClientRepo {
  constructor(private readonly db: Db) {}

  private row = (r: { client_id: string; entity_name: string; contact_name: string | null; phone: string | null; email: string | null; billing_address: string | null; gstin: string | null; registered_state_code: string | null; is_registered_b2b: boolean; tan: string | null; reminders_paused: boolean }): ClientOut => ({
    id: r.client_id, entityName: r.entity_name, contactName: r.contact_name, phone: r.phone, email: r.email, address: r.billing_address, gstin: r.gstin,
    registeredStateCode: r.registered_state_code, isRegisteredB2b: r.is_registered_b2b, tan: r.tan, remindersPaused: r.reminders_paused,
  });
  private static COLS = `client_id, entity_name, contact_name, phone, email, billing_address, gstin, registered_state_code, is_registered_b2b, tan, reminders_paused`;

  list(userId: string, wsId: string): Promise<ClientOut[]> {
    return this.db.asUser(userId, async (tx) => {
      if (!(await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r) throw new WsError('NOT_FOUND');
      const r = await tx.query<Parameters<ClientRepo['row']>[0]>(`SELECT ${ClientRepo.COLS} FROM clients_promoters WHERE workspace_id = $1 ORDER BY entity_name`, [wsId]);
      return r.rows.map(this.row);
    });
  }

  create(userId: string, wsId: string, i: ClientInput): Promise<ClientOut> {
    const f = clientFields(i);
    return this.db
      .asUser(userId, async (tx) => {
        const role = (await tx.query<{ r: string | null }>(`SELECT app.role_in($1) AS r`, [wsId])).rows[0]?.r;
        if (!role) throw new WsError('NOT_FOUND');
        if (role !== 'ROLE_ADMIN' && role !== 'ROLE_SOLO') throw new WsError('FORBIDDEN');
        const r = await tx.query<Parameters<ClientRepo['row']>[0]>(
          `INSERT INTO clients_promoters (workspace_id, entity_name, contact_name, phone, email, billing_address, gstin, registered_state_code, is_registered_b2b, tan, pan)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${ClientRepo.COLS}`,
          [wsId, i.entityName.trim(), i.contactName ?? null, f.phone, f.email, i.address ?? null, f.gstin, f.state, !!f.gstin, f.tan, f.pan],
        );
        return this.row(r.rows[0] as Parameters<ClientRepo['row']>[0]);
      })
      .catch(mapDbError);
  }

  update(userId: string, wsId: string, clientId: string, i: ClientInput): Promise<ClientOut> {
    const f = clientFields(i);
    return this.db
      .asUser(userId, async (tx) => {
        const r = await tx.query<Parameters<ClientRepo['row']>[0]>(
          `UPDATE clients_promoters SET entity_name = $3, contact_name = $4, phone = $5, email = $6, billing_address = $7, gstin = $8, registered_state_code = $9, is_registered_b2b = $10, tan = $11, pan = $12
           WHERE client_id = $2 AND workspace_id = $1 RETURNING ${ClientRepo.COLS}`,
          [wsId, clientId, i.entityName.trim(), i.contactName ?? null, f.phone, f.email, i.address ?? null, f.gstin, f.state, !!f.gstin, f.tan, f.pan],
        );
        if (!r.rows[0]) throw new WsError('NOT_FOUND');
        return this.row(r.rows[0]);
      })
      .catch(mapDbError);
  }

  /** Choose who a gig is billed to. */
  assign(userId: string, gigId: string, clientId: string): Promise<void> {
    return this.db
      .asUser(userId, async (tx) => {
        const g = await tx.query<{ workspace_id: string; ok: boolean }>(`SELECT workspace_id, app.can_manage(workspace_id) AS ok FROM gigs WHERE gig_id = $1`, [gigId]);
        if (!g.rows[0]) throw new WsError('NOT_FOUND');
        if (!g.rows[0].ok) throw new WsError('FORBIDDEN');
        const c = await tx.query(`SELECT 1 FROM clients_promoters WHERE client_id = $1 AND workspace_id = $2`, [clientId, g.rows[0].workspace_id]);
        if (!c.rows.length) throw new WsError('INVALID', 'That client is not in this workspace');
        await tx.query(`UPDATE gigs SET client_id = $2, updated_at = now() WHERE gig_id = $1`, [gigId, clientId]);
      })
      .catch(mapDbError);
  }
}
