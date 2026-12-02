import { withNoticeFooter } from '../privacy/notice.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { SubService } from './service.js';

export interface SubDeps { subs: SubService; tokens: TokenService; now?: () => number }

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();

/** The sub roster, the cascade (US-03.13, 03.14) and the sub's answer page (US-03.15). */
export function registerSubRoutes(app: FastifyInstance, d: SubDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);
  const token = (req: FastifyRequest) => z.string().min(20).max(80).regex(/^[A-Za-z0-9_-]+$/).parse((req.params as Record<string, string>)['token']);

  async function run(req: FastifyRequest, reply: FastifyReply, fn: (userId: string) => Promise<unknown>, needUser = true) {
    const userId = needUser ? await userFromRequest(req, d.tokens, clock()) : '';
    if (needUser && !userId) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    try {
      return await fn(userId ?? '');
    } catch (e) {
      if (e instanceof WsError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST', message: e.issues[0]?.message ?? 'Invalid request' });
      throw e;
    }
  }

  app.get('/workspaces/:id/subs', (req, reply) => run(req, reply, async (u) => ({ subs: await d.subs.subs(u, param(req)) })));
  app.post('/workspaces/:id/subs', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ name: z.string().trim().min(1).max(80), phone: z.string().trim().min(5).max(20), roleLabel: z.string().trim().min(1).max(60), cityIata: z.string().trim().length(3).nullable().optional(), callRank: z.number().int().min(1).max(999).optional() }).strict().parse(req.body);
      return reply.code(201).send({ sub: await d.subs.addSub(u, param(req), b) });
    }),
  );
  app.delete('/workspaces/:id/subs/:subId', (req, reply) => run(req, reply, async (u) => { await d.subs.removeSub(u, param(req), param(req, 'subId')); return { ok: true }; }));

  app.get('/gigs/:id/sub-slots', (req, reply) => run(req, reply, async (u) => ({ slots: await d.subs.slotsForGig(u, param(req)) })));
  app.post('/gigs/:id/sub-slots', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ roleLabel: z.string().trim().min(1).max(60).optional(), mode: z.enum(['AUTO', 'SHOTGUN']), timerMinutes: z.number().int().min(5).max(1440).optional(), payoutPaise: z.number().int().min(0).optional(), replacesSplitId: uuid.optional() }).strict().parse(req.body);
      return reply.code(201).send({ slot: await d.subs.start(u, param(req), b) });
    }),
  );
  app.get('/sub-slots/:id', (req, reply) => run(req, reply, async (u) => ({ slot: await d.subs.slot(u, param(req)) })));
  app.delete('/sub-slots/:id', (req, reply) => run(req, reply, async (u) => { await d.subs.cancel(u, param(req)); return { ok: true }; }));
  app.post('/sub-slots/:id/offers/:offerId/link', (req, reply) => run(req, reply, (u) => d.subs.link(u, param(req), param(req, 'offerId'))));

  // The sub needs no account.
  app.get('/public/sub/:token', (req, reply) => run(req, reply, () => d.subs.publicView(token(req)), false));
  app.post('/public/sub/:token/accept', (req, reply) => run(req, reply, () => d.subs.respond(token(req), 'ACCEPT'), false));
  app.post('/public/sub/:token/decline', (req, reply) => run(req, reply, () => d.subs.respond(token(req), 'DECLINE'), false));
  app.get('/sub/:token', async (_req, reply) => reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send(withNoticeFooter(SUB_PAGE)));
}

const SUB_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Gig offer</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#0b1020;color:#e8ecf5}main{max-width:520px;margin:0 auto;padding:20px}.c{background:#151b30;border:1px solid #2a3350;border-radius:12px;padding:16px;margin:12px 0}h1{font-size:22px}button{font:inherit;font-weight:700;border:0;border-radius:10px;padding:14px;width:100%;margin-top:10px}.y{background:#34d399;color:#06281c}.n{background:#2a3350;color:#e8ecf5}.m{color:#9aa6c6;font-size:14px}.e{color:#fb7185}</style></head>
<body><main><h1 id="h">Gig offer</h1><div id="v" class="c m">Loading…</div></main>
<script>
var t=location.pathname.split('/').pop(),api='/public/sub/'+t;
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function post(a){return fetch(api+'/'+a,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message);return j})})}
function show(m,cls){document.getElementById('v').innerHTML='<div class="'+(cls||'')+'">'+esc(m)+'</div>'}
fetch(api).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message);return j})}).then(function(o){
 var g=o.gig,pay='Rs '+(o.payoutPaise/100).toLocaleString('en-IN');
 document.getElementById('h').textContent=o.artist+' needs a '+o.roleLabel;
 var h='<p><b>'+esc(g.title)+'</b><br>'+esc(g.eventDate)+(g.venue?'<br>'+esc(g.venue):'')+(g.city?' ('+esc(g.city)+')':'')+'</p><p>Pay: <b>'+pay+'</b></p>';
 if(o.state==='OPEN'){h+='<button class="y" id="a">Yes, I can do it</button><button class="n" id="d">No, I cannot</button><p class="m">The first person to say yes gets the gig.</p>';document.getElementById('v').innerHTML=h;
  document.getElementById('a').onclick=function(){post('accept').then(function(r){show(r.message)}).catch(function(e){show(e.message,'e')})};
  document.getElementById('d').onclick=function(){post('decline').then(function(r){show(r.message)}).catch(function(e){show(e.message,'e')})}}
 else{var m={ACCEPTED:'You are booked for this gig.',DECLINED:'You said no. Thanks.',FILLED:'Sorry, this slot has been filled.',EXPIRED:'The time to answer has passed.',CANCELLED:'This call has been cancelled.'}[o.state];document.getElementById('v').innerHTML=h+'<p class="m">'+esc(m)+'</p>'}
}).catch(function(e){show(e.message,'e')});
</script></body></html>`;
