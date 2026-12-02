import { withNoticeFooter } from '../privacy/notice.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { CreditService } from './service.js';

export interface CreditDeps {
  credits: CreditService;
  tokens: TokenService;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();
const text = (n: number) => z.string().trim().max(n).nullish();

const line = z.object({
  musicianUserId: uuid.nullish(),
  legalName: z.string().trim().min(1).max(200),
  stageName: text(200),
  role: z.string().trim().min(1).max(100),
  ipiId: text(30),
  iprsId: text(30),
  isamraId: text(30),
  rightsType: z.enum(['WORK_FOR_HIRE', 'PERFORMER_ROYALTY_RETAINED']),
  publishingPct: z.number().min(0).max(100).nullish(),
  feePaise: z.number().int().min(0).max(100_000_000_00).default(0),
});
const sheet = z.object({
  trackTitle: z.string().trim().min(1).max(200),
  composer: text(200), producerName: text(200), producerPhone: text(30), producerEmail: text(200), label: text(200), studio: text(200),
  lines: z.array(line).max(60),
});

export function registerCreditRoutes(app: FastifyInstance, d: CreditDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);
  const token = (req: FastifyRequest) => z.string().min(20).max(80).regex(/^[A-Za-z0-9_-]+$/).parse((req.params as Record<string, string>)['token']);

  async function run(req: FastifyRequest, reply: FastifyReply, fn: (userId: string | null) => Promise<unknown>, needUser = true) {
    const userId = needUser ? await userFromRequest(req, d.tokens, clock()) : null;
    if (needUser && !userId) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    try {
      return await fn(userId);
    } catch (e) {
      if (e instanceof WsError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'Invalid request' });
      throw e;
    }
  }

  app.get('/gigs/:id/credit-sheets', (req, reply) => run(req, reply, async (u) => ({ sheets: await d.credits.forGig(u!, param(req)) })));
  app.post('/gigs/:id/credit-sheets', (req, reply) => run(req, reply, async (u) => reply.code(201).send({ sheet: await d.credits.addTrack(u!, param(req), sheet.parse(req.body) as never) })));
  app.put('/credit-sheets/:id', (req, reply) => run(req, reply, async (u) => ({ sheet: await d.credits.update(u!, param(req), sheet.parse(req.body) as never) })));
  app.post('/credit-sheets/:id/new-version', (req, reply) => run(req, reply, async (u) => reply.code(201).send({ sheet: await d.credits.newVersion(u!, param(req)) })));
  app.post('/credit-sheets/:id/request-cosign', (req, reply) =>
    run(req, reply, async (u) => d.credits.requestCosign(u!, param(req), z.object({ channel: z.enum(['WHATSAPP', 'EMAIL']) }).parse(req.body).channel)),
  );
  app.get('/credit-sheets/:id/pdf', (req, reply) =>
    run(req, reply, async (u) => {
      const f = await d.credits.pdf(u!, param(req));
      return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${f.name}"`).send(Buffer.from(f.bytes));
    }),
  );
  app.get('/me/discography', (req, reply) => run(req, reply, async (u) => ({ items: await d.credits.discography(u!) })));
  app.get('/me/discography.csv', (req, reply) =>
    run(req, reply, async (u) => reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="discography.csv"').send(await d.credits.discographyCsv(u!))),
  );

  // The producer: no account. The link is the key, the code sent to their phone is the signature.
  app.get('/public/credit-sheets/:token', (req, reply) => run(req, reply, () => d.credits.publicView(token(req)), false));
  app.post('/public/credit-sheets/:token/otp', (req, reply) => run(req, reply, () => d.credits.publicOtp(token(req)), false));
  app.post('/public/credit-sheets/:token/sign', (req, reply) =>
    run(req, reply, () => d.credits.publicSign(token(req), z.object({ code: z.string().trim().regex(/^[0-9]{6}$/), name: z.string().trim().min(1).max(200) }).parse(req.body)), false),
  );
  app.post('/public/credit-sheets/:token/dispute', (req, reply) =>
    run(req, reply, async () => {
      await d.credits.publicDispute(token(req), z.object({ comment: z.string().trim().min(1).max(1000) }).parse(req.body).comment);
      return reply.code(204).send();
    }, false),
  );
  app.get('/c/:token', async (_req, reply) => reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send(withNoticeFooter(SIGN_PAGE)));
}

/** The producer's page: reads the sheet, asks for a code, signs or asks for changes. Plain HTML so it opens on any phone. */
const SIGN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Co-sign session credits</title>
<style>body{font:16px system-ui,sans-serif;margin:0;background:#0B0F17;color:#F2F5FA}main{max-width:560px;margin:0 auto;padding:20px}.c{background:#121826;border:1px solid #27324A;border-radius:12px;padding:14px;margin:12px 0}
h1{font-size:20px}input,textarea,button{font:inherit;width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #27324A;background:#1A2233;color:#F2F5FA;margin:6px 0}button{background:#6366F1;border:0;font-weight:700}
button.s{background:#1A2233;border:1px solid #27324A}.m{color:#9BA7BD;font-size:14px}.e{color:#FB7185}.ok{color:#34D399}</style></head><body><main><h1>Please check and co-sign these session credits</h1><div id="v" class="m">Loading…</div><div id="a"></div></main>
<script>
var t=location.pathname.split('/').pop(),api='/public/credit-sheets/'+t,$=function(i){return document.getElementById(i)};
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function post(p,b){return fetch(api+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})}).then(function(r){return r.status===204?{}:r.json().then(function(j){if(!r.ok)throw new Error(j.message||'Something went wrong');return j})})}
fetch(api).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message);return j})}).then(function(s){
 var h='<div class="c"><b>'+esc(s.trackTitle)+'</b><div class="m">'+esc(s.sessionDate)+(s.studio?' · '+esc(s.studio):'')+(s.composer?' · Composer: '+esc(s.composer):'')+'<br>Producer: '+esc(s.producerName)+(s.label?' · '+esc(s.label):'')+'<br>From '+esc(s.workspaceName)+'</div></div>';
 s.lines.forEach(function(l){h+='<div class="c"><b>'+esc(l.legalName)+(l.stageName&&l.stageName!==l.legalName?' ('+esc(l.stageName)+')':'')+'</b> · '+esc(l.role)+'<div class="m">'+esc(l.rights)+(l.publishingPct?' · '+esc(l.publishingPct)+'% publishing':'')+'<br>'+[l.ipiId&&'IPI '+esc(l.ipiId),l.iprsId&&'IPRS '+esc(l.iprsId),l.isamraId&&'ISAMRA '+esc(l.isamraId)].filter(Boolean).join(' · ')+'</div></div>'});
 $('v').innerHTML=h;
 $('a').innerHTML='<div class="c"><button id="o">Send me a code on '+esc(s.phoneHint||'my phone')+'</button><div id="m" class="m"></div><input id="n" placeholder="Your full name" autocomplete="name"><input id="k" placeholder="6-digit code" inputmode="numeric" maxlength="6"><button id="g">Co-sign these credits</button><button id="x" class="s">Something is wrong</button><textarea id="d" rows="3" placeholder="What needs to change?" style="display:none"></textarea><button id="y" class="s" style="display:none">Send to the artist</button></div>';
 function say(x,c){$('m').className='m '+(c||'');$('m').textContent=x}
 $('o').onclick=function(){post('/otp').then(function(r){say('Code sent to '+r.sentTo+'. It works for '+Math.round(r.expiresInSeconds/60)+' minutes.')}).catch(function(e){say(e.message,'e')})};
 $('g').onclick=function(){post('/sign',{code:$('k').value,name:$('n').value}).then(function(){$('a').innerHTML='<div class="c ok">Signed. Thank you. Everyone on the sheet has been told.</div>'}).catch(function(e){say(e.message,'e')})};
 $('x').onclick=function(){$('d').style.display='block';$('y').style.display='block'};
 $('y').onclick=function(){post('/dispute',{comment:$('d').value}).then(function(){$('a').innerHTML='<div class="c ok">Sent. The artist will fix it and ask you again.</div>'}).catch(function(e){say(e.message,'e')})};
}).catch(function(e){$('v').innerHTML='<div class="c e">'+esc(e.message)+'</div>'});
</script></body></html>`;
