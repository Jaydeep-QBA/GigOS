import { createSign, generateKeyPairSync } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '@stageledger/db';
import { describe, expect, it } from 'vitest';
import { adaptPglite } from '../src/dev-db.js';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { parseSesEvent, SesWebhook, snsCanonical, verifySns, withSuppression, type EmailCounters, type SnsMessage } from '../src/email/ses.js';
import type { EmailSender } from '../src/notify/senders.js';
import { buildServer } from '../src/server.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = publicKey.export({ type: 'spki', format: 'pem' }) as string;
const CERT = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem';
const TOPIC = 'arn:aws:sns:ap-south-1:111122223333:ses-events';

function signed(fields: Record<string, string>, version: '1' | '2' = '2'): SnsMessage {
  const m = { SignatureVersion: version, SigningCertURL: CERT, ...fields } as unknown as SnsMessage;
  const sig = createSign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(snsCanonical(m)!, 'utf8').sign(privateKey, 'base64');
  return { ...m, Signature: sig };
}
const note = (event: unknown, extra: Record<string, string> = {}) => signed({ Type: 'Notification', MessageId: 'm1', TopicArn: TOPIC, Timestamp: '2027-02-20T10:00:00.000Z', Message: JSON.stringify(event), ...extra });
const bounce = (id: string, type: 'Permanent' | 'Transient', ...to: string[]) => ({ notificationType: 'Bounce', bounce: { bounceType: type, bounceSubType: 'General', bouncedRecipients: to.map((emailAddress) => ({ emailAddress })) }, mail: { messageId: id } });

async function setup(topics = [TOPIC]) {
  const pg = new PGlite();
  for (const m of loadMigrations()) await pg.exec(m.sql);
  const db = adaptPglite(pg);
  const counters: EmailCounters = { sent: 0, bounced: 0, complaints: 0 };
  const confirmed: string[] = [];
  const hook = new SesWebhook({ db, getCert: async () => PEM, confirm: async (u) => { confirmed.push(u); }, topicArns: topics, counters });
  return { pg, db, hook, counters, confirmed };
}

describe('SNS signatures', () => {
  it('accepts a message AWS signed, in both signature versions, and nothing else', async () => {
    const good = note(bounce('a', 'Permanent', 'x@y.com'));
    expect(await verifySns(good, async () => PEM)).toBe(true);
    expect(await verifySns(signed({ Type: 'Notification', MessageId: 'm', TopicArn: TOPIC, Timestamp: 't', Message: '{}' }, '1'), async () => PEM)).toBe(true);
    expect(await verifySns({ ...good, Message: '{"tampered":true}' }, async () => PEM)).toBe(false);
    expect(await verifySns({ ...good, SigningCertURL: 'https://evil.example.com/SimpleNotificationService-1.pem' }, async () => PEM)).toBe(false);
    expect(await verifySns({ ...good, SigningCertURL: 'http://sns.ap-south-1.amazonaws.com/SimpleNotificationService-1.pem' }, async () => PEM)).toBe(false);
    expect(await verifySns({ ...good, Signature: undefined }, async () => PEM)).toBe(false);
    expect(await verifySns(good, async () => { throw new Error('no network'); })).toBe(false);
  });
});

describe('reading SES notices', () => {
  it('understands bounces, complaints and deliveries in both styles', () => {
    expect(parseSesEvent(JSON.stringify(bounce('a', 'Permanent', 'X@Y.com')))).toEqual({ kind: 'BOUNCE_PERMANENT', providerId: 'a', emails: ['x@y.com'], detail: 'Permanent/General' });
    expect(parseSesEvent(JSON.stringify(bounce('a', 'Transient', 'x@y.com')))?.kind).toBe('BOUNCE_TRANSIENT');
    expect(parseSesEvent(JSON.stringify({ eventType: 'Complaint', complaint: { complainedRecipients: [{ emailAddress: 'c@d.com' }], complaintFeedbackType: 'abuse' }, mail: { messageId: 'b' } }))).toEqual({ kind: 'COMPLAINT', providerId: 'b', emails: ['c@d.com'], detail: 'abuse' });
    expect(parseSesEvent(JSON.stringify({ notificationType: 'Delivery', delivery: { recipients: ['d@e.com'] }, mail: { messageId: 'c' } }))?.kind).toBe('DELIVERY');
    expect(parseSesEvent('not json')).toBeNull();
    expect(parseSesEvent(JSON.stringify({ notificationType: 'Open', mail: { messageId: 'z' } }))).toBeNull();
  });
});

describe('bounces and complaints (US-00.12)', () => {
  it('suppresses an address after a permanent bounce, counts it once, and ignores a replay', async () => {
    const t = await setup();
    expect(await t.hook.handle(JSON.stringify(note(bounce('a', 'Permanent', 'dead@club.example'))))).toBe('RECORDED');
    expect(await t.hook.handle(JSON.stringify(note(bounce('a', 'Permanent', 'dead@club.example'))))).toBe('RECORDED'); // SNS delivered it twice
    expect(t.counters.bounced).toBe(1);
    expect((await t.pg.query(`SELECT email, reason, hits FROM email_suppressions`)).rows).toEqual([{ email: 'dead@club.example', reason: 'HARD_BOUNCE', hits: 1 }]);
  });

  it('does not suppress for a temporary bounce or a delivery', async () => {
    const t = await setup();
    await t.hook.handle(JSON.stringify(note(bounce('b', 'Transient', 'full@box.example'))));
    await t.hook.handle(JSON.stringify(note({ notificationType: 'Delivery', delivery: { recipients: ['ok@fine.example'] }, mail: { messageId: 'c' } })));
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM email_suppressions`)).rows).toEqual([{ n: 0 }]);
    expect(t.counters.bounced).toBe(0);
  });

  it('records a complaint, and a complaint outranks an earlier bounce', async () => {
    const t = await setup();
    await t.hook.handle(JSON.stringify(note(bounce('d', 'Permanent', 'a@b.example'))));
    await t.hook.handle(JSON.stringify(note({ notificationType: 'Complaint', complaint: { complainedRecipients: [{ emailAddress: 'a@b.example' }] }, mail: { messageId: 'e' } })));
    expect((await t.pg.query(`SELECT reason, hits FROM email_suppressions`)).rows).toEqual([{ reason: 'COMPLAINT', hits: 2 }]);
    expect(t.counters.complaints).toBe(1);
  });

  it('refuses unsigned messages and messages from another topic, and confirms the subscription only for ours', async () => {
    const t = await setup();
    expect(await t.hook.handle(JSON.stringify({ ...note(bounce('f', 'Permanent', 'x@y.example')), Signature: 'AAAA' }))).toBe('INVALID');
    expect(await t.hook.handle('nonsense')).toBe('INVALID');
    expect(await t.hook.handle(JSON.stringify(note(bounce('g', 'Permanent', 'x@y.example'), { TopicArn: 'arn:aws:sns:ap-south-1:999:other' })))).toBe('FORBIDDEN');
    const sub = signed({ Type: 'SubscriptionConfirmation', MessageId: 's', TopicArn: TOPIC, Timestamp: 't', Token: 'tok', Message: 'confirm', SubscribeURL: 'https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&Token=tok' });
    expect(await t.hook.handle(JSON.stringify(sub))).toBe('CONFIRMED');
    expect(t.confirmed).toHaveLength(1);
    const evil = signed({ Type: 'SubscriptionConfirmation', MessageId: 's', TopicArn: TOPIC, Timestamp: 't', Token: 'tok', Message: 'confirm', SubscribeURL: 'https://evil.example.com/steal' });
    expect(await t.hook.handle(JSON.stringify(evil))).toBe('INVALID');
    expect(t.confirmed).toHaveLength(1);
    expect((await t.pg.query(`SELECT count(*)::int AS n FROM email_suppressions`)).rows).toEqual([{ n: 0 }]);
  });

  it('is reachable over HTTP as text/plain, the way SNS posts it', async () => {
    const t = await setup();
    const app = buildServer({ store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {}, ses: { ses: t.hook } });
    const ok = await app.inject({ method: 'POST', url: '/webhooks/ses', payload: JSON.stringify(note(bounce('h', 'Permanent', 'http@x.example'))), headers: { 'content-type': 'text/plain; charset=UTF-8' } });
    expect(ok.statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/webhooks/ses', payload: '{"Type":"Notification"}', headers: { 'content-type': 'text/plain' } })).statusCode).toBe(400);
    expect((await t.pg.query(`SELECT email FROM email_suppressions`)).rows).toEqual([{ email: 'http@x.example' }]);
  });
});

describe('sending', () => {
  it('never sends to a suppressed address, whatever the letter case, and counts what it does send', async () => {
    const t = await setup();
    await t.hook.handle(JSON.stringify(note(bounce('i', 'Permanent', 'gone@club.example'))));
    const sent: string[] = [];
    const inner: EmailSender = { send: async (to) => (sent.push(to), { ok: true, id: 'x' }) };
    const sender = withSuppression(inner, t.db, t.counters);
    const refused = await sender.send('Gone@Club.example ', 's', 'b');
    expect(refused).toMatchObject({ ok: false, permanent: true });
    expect((refused as { error: string }).error).toContain('bounced before');
    expect(await sender.send('fine@club.example', 's', 'b')).toMatchObject({ ok: true });
    expect(sent).toEqual(['fine@club.example']);
    expect(t.counters.sent).toBe(1);
  });
});
