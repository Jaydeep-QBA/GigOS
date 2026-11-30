import type { FastifyInstance, FastifyRequest } from 'fastify';
import { todayIST } from '@stageledger/domain';
import { z } from 'zod';
import { hashIp, isPurpose, NOTICE, NOTICE_VERSION, PURPOSES, REQUIRED_PURPOSES } from './consent.js';
import { normalizePhone } from './phone.js';
import { OtpError, type OtpService } from './otp.js';
import { AuthError, type TokenService } from './tokens.js';
import { SignupError, type UserRepo } from './users.js';

export interface AuthDeps {
  otp: OtpService;
  tokens: TokenService;
  users: UserRepo;
  ipSecret: string;
  now?: () => number;
}

const phoneBody = z.object({ phone: z.string().min(5).max(30) });
const verifyBody = phoneBody.extend({ code: z.string().regex(/^\d{6}$/) });
const signupBody = z.object({
  signupToken: z.string(),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  stageName: z.string().max(100).optional(),
  legalName: z.string().max(200).optional(),
  language: z.enum(['en', 'hi']),
  /** purpose → explicit true/false. Absent = declined. Nothing is ever pre-ticked server-side. */
  consents: z.record(z.string(), z.boolean()),
});

const bad = (message: string, code: string) => ({ error: code, message });

export function registerAuthRoutes(app: FastifyInstance, d: AuthDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());

  async function authed(req: FastifyRequest): Promise<string | null> {
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) return null;
    try {
      return (await d.tokens.verify(h.slice(7), 'access', clock())).sub;
    } catch {
      return null;
    }
  }

  // The standalone consent notice, in English or Hindi (US-01.01 AC-1).
  app.get('/consent-notice', async (req) => {
    const lang = (req.query as { lang?: string }).lang === 'hi' ? 'hi' : 'en';
    return {
      version: NOTICE_VERSION,
      language: lang,
      purposes: PURPOSES.map((p) => ({ code: p, required: REQUIRED_PURPOSES.includes(p), preTicked: false, ...NOTICE[lang][p] })),
    };
  });

  app.post('/auth/otp/request', async (req, reply) => {
    const body = phoneBody.safeParse(req.body);
    const phone = body.success ? normalizePhone(body.data.phone) : null;
    if (!phone) return reply.code(400).send(bad('Enter a valid mobile number', 'INVALID_PHONE'));
    try {
      const r = await d.otp.request(phone, clock());
      return reply.code(202).send(r);
    } catch (e) {
      if (e instanceof OtpError) {
        const status = e.code === 'DELIVERY_FAILED' ? 502 : 429;
        return reply.code(status).header('retry-after', String(e.retryAfterSeconds ?? 60)).send(bad('Could not send code', e.code));
      }
      throw e;
    }
  });

  app.post('/auth/otp/verify', async (req, reply) => {
    const body = verifyBody.safeParse(req.body);
    const phone = body.success ? normalizePhone(body.data.phone) : null;
    if (!body.success || !phone) return reply.code(400).send(bad('Invalid request', 'INVALID_REQUEST'));
    try {
      await d.otp.verify(phone, body.data.code, clock());
    } catch (e) {
      if (e instanceof OtpError) return reply.code(e.code === 'LOCKED' ? 429 : 401).send(bad('Code not accepted', e.code));
      throw e;
    }
    const user = await d.users.findByPhone(phone);
    if (!user) return { status: 'NEEDS_SIGNUP', signupToken: await d.tokens.signupToken(phone, clock()) };
    return { status: 'SIGNED_IN', ...(await d.tokens.issue(user.user_id, clock())) };
  });

  app.post('/auth/signup', async (req, reply) => {
    const body = signupBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send(bad('Invalid request', 'INVALID_REQUEST'));
    let phone: string;
    try {
      phone = (await d.tokens.verify(body.data.signupToken, 'signup', clock())).sub;
    } catch {
      return reply.code(401).send(bad('Verify your number again', 'INVALID_SIGNUP_TOKEN'));
    }
    const consents: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(body.data.consents)) if (isPurpose(k)) consents[k] = v;
    try {
      const user = await d.users.signup({
        phone,
        dob: body.data.dob,
        stageName: body.data.stageName,
        legalName: body.data.legalName,
        language: body.data.language,
        consents,
        ipHash: hashIp(req.ip, d.ipSecret),
        today: todayIST(new Date(clock())),
      });
      return reply.code(201).send({ status: 'SIGNED_IN', ...(await d.tokens.issue(user.user_id, clock())) });
    } catch (e) {
      if (e instanceof SignupError) {
        const status = e.code === 'ALREADY_REGISTERED' ? 409 : e.code === 'AGE_GATE' ? 403 : 400;
        const msg = e.code === 'AGE_GATE' ? 'StageLedger is for people aged 18 and over.' : 'Sign-up could not be completed';
        return reply.code(status).send(bad(msg, e.code));
      }
      throw e;
    }
  });

  app.post('/auth/refresh', async (req, reply) => {
    const body = z.object({ refreshToken: z.string() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send(bad('Invalid request', 'INVALID_REQUEST'));
    try {
      return await d.tokens.rotate(body.data.refreshToken, clock());
    } catch (e) {
      if (e instanceof AuthError) return reply.code(401).send(bad('Sign in again', e.code));
      throw e;
    }
  });

  app.get('/me/consents', async (req, reply) => {
    const userId = await authed(req);
    if (!userId) return reply.code(401).send(bad('Sign in', 'UNAUTHENTICATED'));
    return { noticeVersion: NOTICE_VERSION, purposes: await d.users.consentState(userId) };
  });

  // Grant or withdraw one purpose (US-01.03). Withdrawing core consent means leaving the service → erasure flow.
  app.put('/me/consents/:purpose', async (req, reply) => {
    const userId = await authed(req);
    if (!userId) return reply.code(401).send(bad('Sign in', 'UNAUTHENTICATED'));
    const purpose = (req.params as { purpose: string }).purpose;
    const body = z.object({ granted: z.boolean(), language: z.enum(['en', 'hi']).default('en') }).safeParse(req.body);
    if (!isPurpose(purpose) || !body.success) return reply.code(400).send(bad('Invalid request', 'INVALID_REQUEST'));
    if (REQUIRED_PURPOSES.includes(purpose) && !body.data.granted) {
      return reply.code(409).send(bad('Core consent cannot be withdrawn; request account erasure instead', 'USE_ERASURE'));
    }
    await d.users.setConsent(userId, purpose, body.data.granted, body.data.language, hashIp(req.ip, d.ipSecret));
    return { purposes: await d.users.consentState(userId) };
  });
}
