/**
 * Delivery channels for crew alerts. Real implementations call Expo's push service and Meta's WhatsApp Cloud API;
 * `fetch` is injectable so they are tested against recorded provider responses without credentials.
 */

export type SendResult = { ok: true; id: string } | { ok: false; permanent: boolean; error: string };

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
}

/** `deviceGone` means the token is dead (app uninstalled): stop sending to it. */
export type PushResult = SendResult & { deviceGone?: boolean };

export interface PushSender {
  send(messages: PushMessage[]): Promise<PushResult[]>;
}

export interface WhatsAppSender {
  /** Send a pre-approved Utility template. `to` is E.164 (with +). */
  sendTemplate(to: string, template: string, params: string[]): Promise<SendResult>;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

/** 5xx and 429 are worth retrying; other 4xx will fail the same way again. */
const transient = (status: number) => status === 429 || status >= 500;

export class ExpoPushSender implements PushSender {
  constructor(
    private readonly opts: { accessToken?: string; fetchImpl?: FetchLike; endpoint?: string } = {},
  ) {}

  async send(messages: PushMessage[]): Promise<PushResult[]> {
    const out: PushResult[] = [];
    const f = this.opts.fetchImpl ?? (fetch as unknown as FetchLike);
    for (let i = 0; i < messages.length; i += 100) {
      const chunk = messages.slice(i, i + 100);
      let res;
      try {
        res = await f(this.opts.endpoint ?? 'https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', ...(this.opts.accessToken ? { authorization: `Bearer ${this.opts.accessToken}` } : {}) },
          // channelId must match the Android channel the app creates; high priority wakes a sleeping device.
          body: JSON.stringify(chunk.map((m) => ({ ...m, sound: 'default', priority: 'high', channelId: 'gig-changes' }))),
        });
      } catch (e) {
        chunk.forEach(() => out.push({ ok: false, permanent: false, error: `network: ${(e as Error).message}` }));
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        chunk.forEach(() => out.push({ ok: false, permanent: !transient(res.status), error: `HTTP ${res.status}` }));
        continue;
      }
      const body = (await res.json().catch(() => null)) as { data?: { status: string; id?: string; message?: string; details?: { error?: string } }[] } | null;
      chunk.forEach((_, k) => {
        const t = body?.data?.[k];
        if (t?.status === 'ok' && t.id) out.push({ ok: true, id: t.id });
        else if (t?.details?.error === 'DeviceNotRegistered') out.push({ ok: false, permanent: true, error: 'DeviceNotRegistered', deviceGone: true });
        else out.push({ ok: false, permanent: t?.details?.error === 'InvalidCredentials', error: t?.message ?? 'no ticket returned' });
      });
    }
    return out;
  }
}

export class WhatsAppCloudSender implements WhatsAppSender {
  constructor(private readonly opts: { accessToken: string; phoneNumberId: string; apiVersion?: string; language?: string; fetchImpl?: FetchLike }) {}

  async sendTemplate(to: string, template: string, params: string[]): Promise<SendResult> {
    const f = this.opts.fetchImpl ?? (fetch as unknown as FetchLike);
    let res;
    try {
      res = await f(`https://graph.facebook.com/${this.opts.apiVersion ?? 'v21.0'}/${this.opts.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.accessToken}` },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: to.replace(/^\+/, ''),
          type: 'template',
          template: {
            name: template,
            language: { code: this.opts.language ?? 'en' },
            components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }],
          },
        }),
      });
    } catch (e) {
      return { ok: false, permanent: false, error: `network: ${(e as Error).message}` };
    }
    const body = (await res.json().catch(() => null)) as { messages?: { id: string }[]; error?: { message?: string; code?: number } } | null;
    if (res.status >= 200 && res.status < 300 && body?.messages?.[0]?.id) return { ok: true, id: body.messages[0].id };
    return { ok: false, permanent: !transient(res.status), error: body?.error ? `${body.error.code ?? res.status}: ${body.error.message ?? 'error'}` : `HTTP ${res.status}` };
  }
}

export interface SmsSender {
  /** Send a DLT-registered template SMS. `vars` fill the template variables in order. `to` is E.164. */
  send(to: string, vars: string[]): Promise<SendResult>;
}

/**
 * MSG91 "Flow" API (DLT-registered templates, required for any SMS in India). The template id is the one registered with
 * TRAI DLT and mapped in MSG91; variables are passed as var1, var2, var3.
 */
export class Msg91SmsSender implements SmsSender {
  constructor(private readonly opts: { authKey: string; templateId: string; fetchImpl?: FetchLike }) {}

  async send(to: string, vars: string[]): Promise<SendResult> {
    const f = this.opts.fetchImpl ?? (fetch as unknown as FetchLike);
    let res;
    try {
      res = await f('https://control.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', authkey: this.opts.authKey },
        body: JSON.stringify({
          template_id: this.opts.templateId,
          short_url: '0',
          recipients: [{ mobiles: to.replace(/^\+/, ''), ...Object.fromEntries(vars.map((v, i) => [`var${i + 1}`, v])) }],
        }),
      });
    } catch (e) {
      return { ok: false, permanent: false, error: `network: ${(e as Error).message}` };
    }
    const body = (await res.json().catch(() => null)) as { type?: string; message?: string } | null;
    if (res.status >= 200 && res.status < 300 && body?.type === 'success') return { ok: true, id: body.message ?? 'msg91' };
    return { ok: false, permanent: !transient(res.status), error: body?.message ?? `HTTP ${res.status}` };
  }
}

/** Development senders: print instead of sending. */
export const consolePush: PushSender = {
  async send(messages) {
    return messages.map((m) => (console.log(`[DEV PUSH] ${m.to}: ${m.title} — ${m.body}`), { ok: true as const, id: 'dev-push' }));
  },
};
/** Plain email, used for payment reminders when a client has no WhatsApp number (or WhatsApp could not reach it). */
export interface EmailAttachment {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}
export interface EmailSender {
  send(to: string, subject: string, body: string, attachments?: EmailAttachment[]): Promise<SendResult>;
}
export const consoleEmail: EmailSender = {
  async send(to, subject, body, attachments) {
    console.log(`[DEV EMAIL] ${to}: ${subject}${attachments?.length ? ` (+${attachments.map((a) => a.name).join(', ')})` : ''}\n${body}`);
    return { ok: true, id: 'dev-email' };
  },
};

export const consoleWhatsApp: WhatsAppSender = {
  async sendTemplate(to, template, params) {
    console.log(`[DEV WHATSAPP] ${to} template ${template}: ${params.join(' | ')}`);
    return { ok: true, id: 'dev-wa' };
  },
};
export const consoleSms: SmsSender = {
  async send(to, vars) {
    console.log(`[DEV SMS] ${to}: ${vars.join(' | ')}`);
    return { ok: true, id: 'dev-sms' };
  },
};
