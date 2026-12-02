import { withNoticeFooter } from '../privacy/notice.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { ContractService } from './service.js';

export interface ContractDeps {
  contracts: ContractService;
  tokens: TokenService;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();

// Only values can be changed. The sentences belong to the template.
const clauses = z.object({
  advancePercent: z.number().min(0).max(100),
  balanceDueDays: z.number().int().min(0).max(90),
  cancellation: z.array(z.object({ minDaysBefore: z.number().int().min(0).max(730), feePercent: z.number().min(0).max(100) })).min(2).max(6),
  soundcheckMinutes: z.number().int().min(0).max(480),
  subPolicy: z.enum(['WITH_CONSENT', 'NOT_ALLOWED']),
  recordingForPromotion: z.boolean(),
  forceMajeure: z.boolean(),
  safeVenue: z.boolean(),
}).partial().strict();

export function registerContractRoutes(app: FastifyInstance, d: ContractDeps): void {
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
  const ip = (req: FastifyRequest) => d.contracts.hashIp(req.ip);

  app.get('/gigs/:id/contracts', (req, reply) => run(req, reply, async (u) => ({ contracts: await d.contracts.list(u!, param(req)) })));
  app.post('/gigs/:id/contracts', (req, reply) => run(req, reply, async (u) => reply.code(201).send({ contract: await d.contracts.create(u!, param(req), clauses.parse(req.body ?? {})) })));
  app.put('/contracts/:id', (req, reply) => run(req, reply, async (u) => ({ contract: await d.contracts.update(u!, param(req), clauses.parse(req.body ?? {})) })));
  app.get('/contracts/:id/preview', (req, reply) => run(req, reply, async (u) => ({ doc: await d.contracts.preview(u!, param(req)) })));
  app.post('/contracts/:id/send', (req, reply) => run(req, reply, async (u) => d.contracts.send(u!, param(req), z.object({ channel: z.enum(['WHATSAPP', 'EMAIL']) }).parse(req.body).channel)));
  app.post('/contracts/:id/cancel', (req, reply) => run(req, reply, async (u) => ({ contract: await d.contracts.cancel(u!, param(req)) })));
  for (const which of ['pdf', 'audit'] as const) {
    app.get(`/contracts/:id/${which}`, (req, reply) =>
      run(req, reply, async (u) => {
        const f = await d.contracts.file(u!, param(req), which);
        return reply.header('content-type', f.type).header('content-disposition', `attachment; filename="${f.name}"`).send(Buffer.from(f.bytes));
      }),
    );
  }

  // The client: no account. The link is the key, the code sent to their phone is the signature.
  app.get('/public/contracts/:token', (req, reply) => run(req, reply, () => d.contracts.publicView(token(req), ip(req)), false));
  app.post('/public/contracts/:token/otp', (req, reply) => run(req, reply, () => d.contracts.publicOtp(token(req), ip(req)), false));
  app.post('/public/contracts/:token/sign', (req, reply) =>
    run(req, reply, () => d.contracts.publicSign(token(req), z.object({ code: z.string().trim().regex(/^[0-9]{6}$/), name: z.string().trim().min(1).max(200) }).parse(req.body), ip(req)), false),
  );
  app.post('/public/contracts/:token/decline', (req, reply) =>
    run(req, reply, async () => {
      await d.contracts.publicDecline(token(req), z.object({ comment: z.string().trim().min(1).max(1000) }).parse(req.body).comment, ip(req));
      return reply.code(204).send();
    }, false),
  );
  app.get('/k/:token', async (_req, reply) => reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send(withNoticeFooter(SIGN_PAGE)));
}

const SIGN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign the agreement</title>
<style>body{font:16px system-ui,sans-serif;margin:0;background:#0B0F17;color:#F2F5FA}main{max-width:600px;margin:0 auto;padding:20px}.c{background:#121826;border:1px solid #27324A;border-radius:12px;padding:14px;margin:12px 0}
h1{font-size:20px}h2{font-size:16px;margin:12px 0 4px}p{margin:6px 0;line-height:1.45}input,textarea,button{font:inherit;width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #27324A;background:#1A2233;color:#F2F5FA;margin:6px 0}button{background:#6366F1;border:0;font-weight:700}
button.s{background:#1A2233;border:1px solid #27324A}.m{color:#9BA7BD;font-size:14px}.e{color:#FB7185}.ok{color:#34D399}</style></head><body><main><h1 id="t">Please read and sign this agreement</h1><div id="v" class="m">Loading…</div><div id="a"></div></main>
<script>
var t=location.pathname.split('/').pop(),api='/public/contracts/'+t,$=function(i){return document.getElementById(i)};
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function post(p,b){return fetch(api+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})}).then(function(r){return r.status===204?{}:r.json().then(function(j){if(!r.ok)throw new Error(j.message||'Something went wrong');return j})})}
fetch(api).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message);return j})}).then(function(s){
 var d=s.doc,h='<div class="c"><b>'+esc(d.title)+'</b>'+d.intro.map(function(p){return '<p>'+esc(p)+'</p>'}).join('');
 d.sections.forEach(function(x){h+='<h2>'+esc(x.heading)+'</h2>'+x.paragraphs.map(function(p){return '<p>'+esc(p)+'</p>'}).join('')});
 h+='<p class="m">'+esc(d.footer)+'</p></div>';$('v').innerHTML=h;
 $('a').innerHTML='<div class="c"><button id="o">Send me a code on '+esc(s.phoneHint)+'</button><div id="m" class="m"></div><input id="n" placeholder="Your full name" autocomplete="name"><input id="k" placeholder="6-digit code" inputmode="numeric" maxlength="6"><button id="g">I agree. Sign this agreement</button><button id="x" class="s">I would like something changed</button><textarea id="d" rows="3" placeholder="What should change?" style="display:none"></textarea><button id="y" class="s" style="display:none">Send to the artist</button></div>';
 function say(x,c){$('m').className='m '+(c||'');$('m').textContent=x}
 $('o').onclick=function(){post('/otp').then(function(r){say('Code sent to '+r.sentTo+'. It works for '+Math.round(r.expiresInSeconds/60)+' minutes.')}).catch(function(e){say(e.message,'e')})};
 $('g').onclick=function(){post('/sign',{code:$('k').value,name:$('n').value}).then(function(){$('a').innerHTML='<div class="c ok">Signed. Thank you. The artist has been told and the booking is confirmed.</div>'}).catch(function(e){say(e.message,'e')})};
 $('x').onclick=function(){$('d').style.display='block';$('y').style.display='block'};
 $('y').onclick=function(){post('/decline',{comment:$('d').value}).then(function(){$('a').innerHTML='<div class="c ok">Sent. The artist will get back to you.</div>'}).catch(function(e){say(e.message,'e')})};
}).catch(function(e){$('v').innerHTML='<div class="c e">'+esc(e.message)+'</div>'});
</script></body></html>`;
