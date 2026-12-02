import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { MemoryOtpStore, OtpService } from '../src/auth/otp.js';
import { MemoryRefreshStore, TokenService } from '../src/auth/tokens.js';
import { CreditService } from '../src/credits/service.js';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore, sha256Hex } from '../src/evidence.js';
import type { EmailSender, SendResult, WhatsAppSender } from '../src/notify/senders.js';
import { DaySheetRepo } from '../src/gigs/daysheet.js';
import { GigRepo } from '../src/gigs/repo.js';
import { buildServer } from '../src/server.js';

const NOW = Date.parse('2026-12-01T05:00:00Z');
const U = { meera: '00000000-0000-4000-8000-0000000000a2', rohan: '00000000-0000-4000-8000-0000000000a3', zoya: '00000000-0000-4000-8000-0000000000a4' };
const WB = '00000000-0000-4000-8000-0000000000b2';
const STUDIO = '00000000-0000-4000-8000-0000000000c1';
const LIVE = '00000000-0000-4000-8000-0000000000c2';
const PRODUCER = '+919811112222';

class Whats implements WhatsAppSender {
  sent: { to: string; template: string; params: string[] }[] = [];
  fail = false;
  async sendTemplate(to: string, template: string, params: string[]): Promise<SendResult> {
    if (this.fail) return { ok: false, permanent: true, error: 'no' };
    this.sent.push({ to, template, params });
    return { ok: true, id: 'w' };
  }
}
class Mail implements EmailSender {
  sent: { to: string; subject: string; body: string }[] = [];
  async send(to: string, subject: string, body: string): Promise<SendResult> { this.sent.push({ to, subject, body }); return { ok: true, id: 'm' }; }
}

async function setup() {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  await pg.exec(`
    INSERT INTO users (user_id, phone_e164, stage_name, legal_name, iprs_id, isamra_id, dob) VALUES
      ('${U.meera}', '+919820000002', 'Meera', 'Meera Iyer', 'IPRS-1', 'ISM-9', '1990-01-01'), ('${U.rohan}', '+919820000003', 'Rohan', 'Rohan Das', NULL, NULL, '1990-01-01'), ('${U.zoya}', '+919820000004', 'Zoya', 'Zoya Khan', NULL, NULL, '1990-01-01');
    INSERT INTO workspaces (workspace_id, type, name, owner_user_id) VALUES ('${WB}', 'BAND', 'The Kaveri Collective', '${U.meera}');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${WB}', '${U.meera}', 'ROLE_ADMIN'), ('${WB}', '${U.rohan}', 'ROLE_CREW'), ('${WB}', '${U.zoya}', 'ROLE_CREW');
    INSERT INTO gigs (gig_id, workspace_id, title, category, event_date, status, venue_name, created_by) VALUES
      ('${STUDIO}', '${WB}', 'Monsoon Highway', 'STUDIO_SESSION', '2026-12-10', 'CONFIRMED', 'Sound Space, Mumbai', '${U.meera}'),
      ('${LIVE}', '${WB}', 'Club night', 'CLUB', '2026-12-12', 'CONFIRMED', NULL, '${U.meera}');
    INSERT INTO gig_lineup_splits (gig_id, workspace_id, user_id, role_label, offer_status) VALUES ('${STUDIO}', '${WB}', '${U.meera}', 'Vocals', 'ACCEPTED'), ('${STUDIO}', '${WB}', '${U.rohan}', 'Guitar', 'ACCEPTED'), ('${STUDIO}', '${WB}', '${U.zoya}', 'Bass', 'DECLINED');
  `);
  const db = adaptPglite(pg);
  const store = new MemoryEvidenceStore();
  const clock = { t: NOW };
  const wa = new Whats();
  const mail = new Mail();
  const codes: string[] = [];
  const otp = new OtpService(new MemoryOtpStore(), { whatsapp: async (_p, c) => (codes.push(c), 'sent'), sms: async () => 'failed' }, { secret: 'otp-test-secret' });
  const tokens = new TokenService(new MemoryRefreshStore(), { secret: 'a-very-long-signing-secret-for-tests-0123456789' });
  const credits = new CreditService(db, store, otp, { email: mail, whatsapp: wa }, 'https://app.example', () => new Date(clock.t));
  const app = buildServer({ store, repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {}, credits: { credits, tokens, now: () => clock.t }, gigs: { gigs: new GigRepo(db), daySheets: new DaySheetRepo(db), tokens, now: () => clock.t } });
  const call = async (as: keyof typeof U, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => {
    const token = (await tokens.issue(U[as], clock.t)).accessToken;
    return app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });
  };
  const pub = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as never });
  return { pg, call, pub, clock, store, wa, mail, codes };
}
type T = Awaited<ReturnType<typeof setup>>;

const producer = { producerName: 'Anand Rao', producerPhone: '98111 12222', producerEmail: 'anand@studio.example', label: 'Indie Waves', composer: 'Meera Iyer' };
/** The auto-made sheet, filled in the way an artist would before asking the producer. */
async function ready(t: T) {
  const s = (await t.call('meera', 'GET', `/gigs/${STUDIO}/credit-sheets`)).json().sheets[0];
  const body = {
    trackTitle: s.trackTitle, studio: s.studio, ...producer,
    lines: s.lines.map((l: Record<string, unknown>, i: number) => ({ ...l, feePaise: 500_000, rightsType: i === 0 ? 'PERFORMER_ROYALTY_RETAINED' : 'WORK_FOR_HIRE', publishingPct: i === 0 ? 12.5 : null })),
  };
  const r = await t.call('meera', 'PUT', `/credit-sheets/${s.id}`, body);
  expect(r.statusCode).toBe(200);
  return r.json().sheet as { id: string };
}
const token = (t: T) => /\/c\/([A-Za-z0-9_-]+)/.exec(t.wa.sent[0]!.params[2]!)![1]!;
async function signed(t: T) {
  const sheet = await ready(t);
  const r = await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'WHATSAPP' });
  expect(r.statusCode).toBe(200);
  const tk = token(t);
  expect((await t.pub('POST', `/public/credit-sheets/${tk}/otp`)).statusCode).toBe(200);
  const s = await t.pub('POST', `/public/credit-sheets/${tk}/sign`, { code: t.codes.at(-1), name: 'Anand Rao' });
  expect(s.statusCode).toBe(200);
  return { sheet, tk, signed: s.json() as { cosignedAt: string; sha256: string } };
}

describe('credit sheet drafting (US-10.01)', () => {
  it('makes a sheet for a studio session from the lineup, with the artist’s own society IDs, and skips declined players', async () => {
    const t = await setup();
    const r = await t.call('meera', 'GET', `/gigs/${STUDIO}/credit-sheets`);
    expect(r.statusCode).toBe(200);
    const [s] = r.json().sheets;
    expect(r.json().sheets).toHaveLength(1);
    expect(s).toMatchObject({ trackTitle: 'Monsoon Highway', studio: 'Sound Space, Mumbai', status: 'DRAFT', version: 1, sessionDate: '2026-12-10' });
    expect(s.lines.map((l: { legalName: string; role: string }) => `${l.legalName}:${l.role}`)).toEqual(['Meera Iyer:Vocals', 'Rohan Das:Guitar']);
    expect(s.lines[0]).toMatchObject({ iprsId: 'IPRS-1', isamraId: 'ISM-9', rightsType: 'WORK_FOR_HIRE' });
    expect(s.lines[1]).toMatchObject({ iprsId: '', isamraId: '' });
    expect((await t.call('meera', 'GET', `/gigs/${STUDIO}/credit-sheets`)).json().sheets).toHaveLength(1); // asking again does not make another
    expect((await t.call('meera', 'GET', `/gigs/${LIVE}/credit-sheets`)).json().sheets).toEqual([]);
    expect((await t.call('rohan', 'GET', `/gigs/${STUDIO}/credit-sheets`)).statusCode).toBe(403);
  });
  it('adds more tracks, edits a draft, and refuses bad rights', async () => {
    const t = await setup();
    const s = await ready(t);
    const line = { legalName: 'Meera Iyer', role: 'Vocals', rightsType: 'WORK_FOR_HIRE', feePaise: 0 };
    expect((await t.call('meera', 'POST', `/gigs/${STUDIO}/credit-sheets`, { trackTitle: 'Second Track', lines: [line] })).statusCode).toBe(201);
    expect((await t.call('meera', 'POST', `/gigs/${STUDIO}/credit-sheets`, { trackTitle: 'second track', lines: [line] })).statusCode).toBe(409);
    expect((await t.call('meera', 'POST', `/gigs/${LIVE}/credit-sheets`, { trackTitle: 'X', lines: [line] })).statusCode).toBe(400);
    expect((await t.call('meera', 'PUT', `/credit-sheets/${s.id}`, { trackTitle: 'Monsoon Highway', lines: [{ ...line, publishingPct: 10 }] })).json().message).toMatch(/no publishing share/);
    expect((await t.call('meera', 'PUT', `/credit-sheets/${s.id}`, { trackTitle: 'Monsoon Highway', lines: [{ ...line, publishingPct: 150, rightsType: 'PERFORMER_ROYALTY_RETAINED' }] })).statusCode).toBe(400);
    expect((await t.call('rohan', 'PUT', `/credit-sheets/${s.id}`, { trackTitle: 'x', lines: [line] })).statusCode).toBe(404);
    expect((await t.call('meera', 'GET', `/gigs/${STUDIO}/credit-sheets`)).json().sheets).toHaveLength(2);
  });
});

describe('producer co-sign (US-10.02)', () => {
  it('needs the producer’s details, sends the link, and locks the sheet while it is with them', async () => {
    const t = await setup();
    const s = (await t.call('meera', 'GET', `/gigs/${STUDIO}/credit-sheets`)).json().sheets[0];
    expect((await t.call('meera', 'POST', `/credit-sheets/${s.id}/request-cosign`, { channel: 'WHATSAPP' })).json().message).toMatch(/producer’s name/);
    const sheet = await ready(t);
    const r = await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'WHATSAPP' });
    expect(r.json()).toMatchObject({ status: 'AWAITING_PRODUCER' });
    expect(t.wa.sent[0]).toMatchObject({ to: PRODUCER, template: 'credit_cosign_v1' });
    expect(t.wa.sent[0]!.params[2]).toMatch(/^https:\/\/app\.example\/c\/[A-Za-z0-9_-]{30,}$/);
    const again = await t.call('meera', 'PUT', `/credit-sheets/${sheet.id}`, { trackTitle: 'Monsoon Highway', lines: [{ legalName: 'A', role: 'B', rightsType: 'WORK_FOR_HIRE', feePaise: 0 }] });
    expect(again.statusCode).toBe(400);
    expect(again.json().message).toMatch(/with the producer/);
    expect((await t.pg.query(`SELECT token_hash FROM credit_sheets WHERE sheet_id = '${sheet.id}'`)).rows[0]).not.toMatchObject({ token_hash: tokenOf(t) }); // only a hash is stored
  });
  it('can go by email, and a send that fails leaves the sheet as a draft', async () => {
    const t = await setup();
    const sheet = await ready(t);
    t.wa.fail = true;
    const bad = await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'WHATSAPP' });
    expect(bad.statusCode).toBe(400);
    expect((await t.pg.query<{ status: string; h: string | null }>(`SELECT status, token_hash AS h FROM credit_sheets WHERE sheet_id = '${sheet.id}'`)).rows[0]).toEqual({ status: 'DRAFT', h: null });
    expect((await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'EMAIL' })).statusCode).toBe(200);
    expect(t.mail.sent[0]).toMatchObject({ to: 'anand@studio.example' });
    expect(t.mail.sent[0]!.body).toMatch(/https:\/\/app\.example\/c\//);
  });
  it('shows the producer the credits without fees, then co-signs with the code and records who and when', async () => {
    const t = await setup();
    const sheet = await ready(t);
    await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'WHATSAPP' });
    const tk = token(t);
    const page = await t.pub('GET', `/c/${tk}`);
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    const v = (await t.pub('GET', `/public/credit-sheets/${tk}`)).json();
    expect(v).toMatchObject({ trackTitle: 'Monsoon Highway', producerName: 'Anand Rao', phoneHint: '•••• 2222' });
    expect(JSON.stringify(v)).not.toMatch(/feePaise|500000|anand@studio/);
    expect(v.lines[0]).toMatchObject({ rights: 'Performer royalty retained', publishingPct: 12.5 });
    expect((await t.pub('POST', `/public/credit-sheets/${tk}/sign`, { code: '123456', name: 'Anand Rao' })).statusCode).toBe(400); // no code asked for yet
    expect((await t.pub('POST', `/public/credit-sheets/${tk}/otp`)).json().sentTo).toBe('•••• 2222');
    const wrong = await t.pub('POST', `/public/credit-sheets/${tk}/sign`, { code: t.codes[0] === '000000' ? '111111' : '000000', name: 'Anand Rao' });
    expect(wrong.json().message).toMatch(/not right/);
    expect((await t.pub('POST', `/public/credit-sheets/${tk}/sign`, { code: t.codes[0], name: '  ' })).statusCode).toBe(400);
    const ok = await t.pub('POST', `/public/credit-sheets/${tk}/sign`, { code: t.codes[0], name: 'Anand Rao' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'CO_SIGNED', cosignedAt: new Date(NOW).toISOString() });
    const row = (await t.pg.query<Record<string, string>>(`SELECT status, signer_name, signer_phone, pdf_sha256, meta_sha256, token_hash FROM credit_sheets WHERE sheet_id = '${sheet.id}'`)).rows[0]!;
    expect(row).toMatchObject({ status: 'CO_SIGNED', signer_name: 'Anand Rao', signer_phone: PRODUCER, token_hash: null });
    expect(row['pdf_sha256']).toBe(ok.json().sha256);
    const ev = (await t.pg.query<{ sha: string; kind: string }>(`SELECT sha256_hex AS sha, sender_meta->>'kind' AS kind FROM evidence_artifacts ORDER BY kind`)).rows;
    expect(ev.map((e) => e.kind)).toEqual(['CREDIT_SHEET_DATA', 'CREDIT_SHEET_PDF']);
    expect(ev.find((e) => e.kind === 'CREDIT_SHEET_PDF')!.sha).toBe(row['pdf_sha256']);
    const data = JSON.parse(new TextDecoder().decode(t.store.objects.get(`credits/${WB}/${sheet.id}.json`)!));
    expect(sha256Hex(t.store.objects.get(`credits/${WB}/${sheet.id}.json`)!)).toBe(row['meta_sha256']);
    expect(data).toMatchObject({ trackTitle: 'Monsoon Highway', signer: { name: 'Anand Rao', phone: PRODUCER } });
    expect(data.lines).toHaveLength(2);
    // musicians with accounts are told
    expect(t.wa.sent.filter((m) => m.template === 'credit_cosigned_v1').map((m) => m.to).sort()).toEqual(['+919820000002', '+919820000003']);
    // the code and the link cannot be used again
    expect((await t.pub('GET', `/public/credit-sheets/${tk}`)).statusCode).toBe(404);
    expect((await t.pub('POST', `/public/credit-sheets/${tk}/sign`, { code: t.codes[0], name: 'Anand Rao' })).statusCode).toBe(404);
  });
  it('refuses any change to a co-signed sheet, in the app and in the database', async () => {
    const t = await setup();
    const { sheet } = await signed(t);
    const r = await t.call('meera', 'PUT', `/credit-sheets/${sheet.id}`, { trackTitle: 'Changed', lines: [{ legalName: 'A', role: 'B', rightsType: 'WORK_FOR_HIRE', feePaise: 0 }] });
    expect(r.json().message).toMatch(/co-signed sheet cannot be changed/);
    await expect(t.pg.query(`UPDATE credit_sheets SET track_title = 'x' WHERE sheet_id = '${sheet.id}'`)).rejects.toThrow(/CREDIT_SHEET_IMMUTABLE/);
    await expect(t.pg.query(`DELETE FROM credit_sheets WHERE sheet_id = '${sheet.id}'`)).rejects.toThrow(/CREDIT_SHEET_IMMUTABLE/);
    await expect(t.pg.query(`UPDATE credit_sheet_lines SET role = 'Drums' WHERE sheet_id = '${sheet.id}'`)).rejects.toThrow(/locked/);
    await expect(t.pg.query(`DELETE FROM credit_sheet_lines WHERE sheet_id = '${sheet.id}'`)).rejects.toThrow(/locked/);
  });
  it('a change needs a new version and a new co-signature, and the old one stays on record as superseded', async () => {
    const t = await setup();
    const { sheet } = await signed(t);
    const v2 = (await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/new-version`)).json().sheet;
    expect(v2).toMatchObject({ version: 2, status: 'DRAFT', trackTitle: 'Monsoon Highway' });
    expect(v2.lines).toHaveLength(2);
    expect((await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/new-version`)).statusCode).toBe(409);
    t.wa.sent.length = 0;
    await t.call('meera', 'POST', `/credit-sheets/${v2.id}/request-cosign`, { channel: 'WHATSAPP' });
    const tk = token(t);
    await t.pub('POST', `/public/credit-sheets/${tk}/otp`);
    expect((await t.pub('POST', `/public/credit-sheets/${tk}/sign`, { code: t.codes.at(-1), name: 'Anand Rao' })).statusCode).toBe(200);
    const st = (await t.pg.query<{ version: number; status: string }>(`SELECT version, status FROM credit_sheets ORDER BY version`)).rows;
    expect(st).toEqual([{ version: 1, status: 'SUPERSEDED' }, { version: 2, status: 'CO_SIGNED' }]);
  });
  it('lets the producer ask for changes, which reopens the sheet for editing', async () => {
    const t = await setup();
    const sheet = await ready(t);
    await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'WHATSAPP' });
    const tk = token(t);
    expect((await t.pub('POST', `/public/credit-sheets/${tk}/dispute`, { comment: ' ' })).statusCode).toBe(400);
    expect((await t.pub('POST', `/public/credit-sheets/${tk}/dispute`, { comment: 'Guitar player is Rohan Dass' })).statusCode).toBe(204);
    expect((await t.call('meera', 'GET', `/gigs/${STUDIO}/credit-sheets`)).json().sheets[0]).toMatchObject({ status: 'DISPUTED', disputeComment: 'Guitar player is Rohan Dass' });
    expect((await t.pub('GET', `/public/credit-sheets/${tk}`)).statusCode).toBe(404);
    const fixed = await t.call('meera', 'PUT', `/credit-sheets/${sheet.id}`, { trackTitle: 'Monsoon Highway', ...producer, lines: [{ legalName: 'Rohan Dass', role: 'Guitar', rightsType: 'WORK_FOR_HIRE', feePaise: 0 }] });
    expect(fixed.json().sheet).toMatchObject({ status: 'DRAFT', disputeComment: null });
  });
  it('stops working after seven days', async () => {
    const t = await setup();
    const sheet = await ready(t);
    await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'WHATSAPP' });
    t.clock.t = NOW + 8 * 86_400_000;
    expect((await t.pub('GET', `/public/credit-sheets/${token(t)}`)).json().message).toMatch(/no longer valid/);
  });
  it('refuses made-up links', async () => {
    const t = await setup();
    expect((await t.pub('GET', `/public/credit-sheets/${'a'.repeat(32)}`)).statusCode).toBe(404);
    expect((await t.pub('GET', `/public/credit-sheets/short`)).statusCode).toBe(400);
  });
});

describe('Day Sheet reminder (US-10.01 AC-2)', () => {
  const reminder = async (t: T, as: 'meera' | 'rohan', gig = STUDIO) =>
    ((await t.call(as, 'GET', `/gigs/${gig}/daysheet`)).json().timeline as { label: string }[]).some((e) => e.label.startsWith('Lock the IPRS/ISAMRA session credit sheet'));
  it('asks the artist to lock the credit sheet until it is co-signed, and only for studio sessions', async () => {
    const t = await setup();
    expect(await reminder(t, 'meera')).toBe(true);
    expect(await reminder(t, 'rohan')).toBe(false);
    expect(await reminder(t, 'meera', LIVE)).toBe(false);
    await signed(t);
    expect(await reminder(t, 'meera')).toBe(false);
  });
});

describe('discography (US-10.03)', () => {
  it('shows each musician their co-signed credits, gives a CSV and the PDF, and keeps them after leaving the band', async () => {
    const t = await setup();
    expect((await t.call('rohan', 'GET', '/me/discography')).json().items).toEqual([]);
    const { sheet, signed: s } = await signed(t);
    const items = (await t.call('rohan', 'GET', '/me/discography')).json().items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ trackTitle: 'Monsoon Highway', role: 'Guitar', rightsType: 'WORK_FOR_HIRE', producerName: 'Anand Rao', label: 'Indie Waves', workspaceName: 'The Kaveri Collective', sessionDate: '2026-12-10' });
    expect((await t.call('zoya', 'GET', '/me/discography')).json().items).toEqual([]); // she declined and is not on the sheet
    await t.pg.query(`DELETE FROM workspace_members WHERE user_id = '${U.rohan}'`);
    expect((await t.call('rohan', 'GET', '/me/discography')).json().items).toHaveLength(1);
    const csv = await t.call('rohan', 'GET', '/me/discography.csv');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\n')[0]).toBe('Track,Role,IPI,IPRS ID,ISAMRA ID,Rights type,Publishing %,Session date,Studio,Producer,Label,Co-signed (UTC)');
    expect(csv.body).toContain('Monsoon Highway,Guitar,,,,WORK_FOR_HIRE,,2026-12-10,"Sound Space, Mumbai",Anand Rao,Indie Waves,2026-12-01T05:00:00.000Z');
    const pdf = await t.call('rohan', 'GET', `/credit-sheets/${sheet.id}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(sha256Hex(new Uint8Array(pdf.rawPayload))).toBe(s.sha256);
    expect(pdf.headers['content-disposition']).toContain('Credits_Monsoon_Highway_v1.pdf');
    expect((await t.call('zoya', 'GET', `/credit-sheets/${sheet.id}/pdf`)).statusCode).toBe(404);
  });
  it('does not show a sheet that is still a draft or was only sent', async () => {
    const t = await setup();
    const sheet = await ready(t);
    expect((await t.call('rohan', 'GET', '/me/discography')).json().items).toEqual([]);
    await t.call('meera', 'POST', `/credit-sheets/${sheet.id}/request-cosign`, { channel: 'WHATSAPP' });
    expect((await t.call('rohan', 'GET', '/me/discography')).json().items).toEqual([]);
    expect((await t.call('rohan', 'GET', `/credit-sheets/${sheet.id}/pdf`)).statusCode).toBe(404);
  });
});

function tokenOf(t: T): string {
  return t.wa.sent[0] ? token(t) : '';
}
