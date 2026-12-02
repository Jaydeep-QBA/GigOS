import { describe, expect, it } from 'vitest';
import { MemoryEvidenceRepo, MemoryEvidenceStore } from '../src/evidence.js';
import { consoleEmail, type EmailSender } from '../src/notify/senders.js';
import { noticeLine, noticeUrl, withNoticeFooter, withPrivacyNotice } from '../src/privacy/notice.js';
import { buildServer } from '../src/server.js';

const build = (contact?: string) => buildServer({ store: new MemoryEvidenceStore(), repo: new MemoryEvidenceRepo(), whatsapp: { appSecret: 's', verifyToken: 'v' }, resolveWorkspace: async () => null, enqueue: async () => {}, ...(contact ? { privacyContact: contact } : {}) });

describe('privacy notice for people without an account (US-01.07)', () => {
  it('publishes a short notice with a way to ask for removal', async () => {
    const r = await build('privacy@example.test').inject({ method: 'GET', url: '/privacy' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.body).toContain('How StageLedger handles your contact details');
    expect(r.body).toContain('/public/privacy/removal-requests');
    expect(r.body).toContain('privacy@example.test');
    expect((await build().inject({ method: 'GET', url: '/privacy' })).body).not.toContain('You can also write to');
  });

  it('puts the link at the foot of every email to someone who may not be a user', async () => {
    const sent: { body: string }[] = [];
    const inner: EmailSender = { send: async (_to, _s, body) => { sent.push({ body }); return consoleEmail.send('x', 'y', 'z').then(() => ({ ok: true as const, id: '1' })); } };
    const wrapped = withPrivacyNotice(inner, 'https://app.example.test/');
    await wrapped.send('a@b.test', 'Invoice', 'Hello');
    expect(sent[0]!.body).toBe(`Hello\n\n--\n${noticeLine('https://app.example.test/')}`);
    expect(noticeUrl('https://app.example.test/')).toBe('https://app.example.test/privacy');
  });

  it('adds a footer link to the pages a promoter, client, producer or sub opens by link', async () => {
    const html = '<html><body><main>x</main></body></html>';
    expect(withNoticeFooter(html)).toContain('<a href="/privacy"');
    expect(withNoticeFooter(html).endsWith('</body></html>')).toBe(true);
  });
});
