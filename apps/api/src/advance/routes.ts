import { withNoticeFooter } from '../privacy/notice.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { userFromRequest } from '../auth/guard.js';
import type { TokenService } from '../auth/tokens.js';
import { WsError } from '../workspaces/repo.js';
import type { ReviewInbox } from './inbox.js';
import type { RiderService } from './riders.js';
import { ADVANCE_UPLOAD_BYTES, type AdvanceService } from './service.js';

export interface AdvanceDeps {
  riders: RiderService;
  advance: AdvanceService;
  inbox: ReviewInbox;
  tokens: TokenService;
  now?: () => number;
}

const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, ALREADY_MEMBER: 409, DUPLICATE_INVITE: 409, CA_SEAT_TAKEN: 409, LAST_ADMIN: 409, INVITE_INVALID: 409, DUPLICATE: 409 } as const;
const uuid = z.string().uuid();
const channel = z.object({ channel: z.number().int().min(1).max(128), source: z.string().trim().min(1).max(60), mic: z.string().trim().max(60).default(''), stand: z.string().trim().max(40).default('') }).strict();
const version = z.object({
  label: z.string().trim().min(1).max(120),
  inputList: z.array(channel).max(128).default([]),
  requirements: z.array(z.string().trim().min(1).max(300)).max(60).default([]),
  notes: z.string().trim().max(2000).nullable().optional(),
}).strict();
const BINARY = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'application/octet-stream'];

/** Rider, input list and stage plot (US-04.07), the promoter's show advance (US-04.08) and the review inbox they feed. */
export function registerAdvanceRoutes(app: FastifyInstance, d: AdvanceDeps): void {
  const clock = () => (d.now ? d.now() : Date.now());
  const param = (req: FastifyRequest, k = 'id') => uuid.parse((req.params as Record<string, string>)[k]);
  const token = (req: FastifyRequest) => z.string().min(20).max(80).regex(/^[A-Za-z0-9_-]+$/).parse((req.params as Record<string, string>)['token']);
  const ip = (req: FastifyRequest) => d.advance.hashIp(req.ip);

  // Files arrive as the raw bytes. The finance routes may already have registered the same parsers.
  if (!app.hasContentTypeParser('application/pdf')) app.addContentTypeParser(BINARY, { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  async function run(req: FastifyRequest, reply: FastifyReply, fn: (userId: string | null) => Promise<unknown>, needUser = true) {
    const userId = needUser ? await userFromRequest(req, d.tokens, clock()) : null;
    if (needUser && !userId) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'Sign in' });
    try {
      return await fn(userId);
    } catch (e) {
      if (e instanceof WsError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST', message: e.issues[0]?.message ?? 'Invalid request' });
      throw e;
    }
  }
  const bytesOf = (req: FastifyRequest): Uint8Array => {
    if (!Buffer.isBuffer(req.body)) throw new WsError('INVALID', 'Send the file as the request body');
    return req.body;
  };
  const typeOf = (req: FastifyRequest) => String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();

  // ---- riders -----------------------------------------------------------------------------------------------
  app.get('/workspaces/:id/riders', (req, reply) => run(req, reply, async (u) => ({ riders: await d.riders.list(u!, param(req)) })));
  app.post('/workspaces/:id/riders', (req, reply) =>
    run(req, reply, async (u) => {
      const b = z.object({ name: z.string().trim().min(1).max(120), makeDefault: z.boolean().optional() }).strict().parse(req.body);
      return reply.code(201).send({ rider: await d.riders.create(u!, param(req), b.name, b.makeDefault) });
    }),
  );
  app.put('/workspaces/:id/riders/:riderId/default', (req, reply) => run(req, reply, async (u) => { await d.riders.setDefault(u!, param(req), param(req, 'riderId')); return { ok: true }; }));
  app.post('/workspaces/:id/riders/:riderId/versions', (req, reply) =>
    run(req, reply, async (u) => reply.code(201).send({ version: await d.riders.addVersion(u!, param(req), param(req, 'riderId'), version.parse(req.body)) })),
  );
  for (const kind of ['pdf', 'plot'] as const) {
    app.put(`/rider-versions/:id/${kind}`, { bodyLimit: 10 * 1024 * 1024 }, (req, reply) =>
      run(req, reply, async (u) => reply.code(201).send({ version: await d.riders.putFile(u!, param(req), kind, bytesOf(req), typeOf(req)) })),
    );
    app.get(`/gigs/:id/rider/${kind}`, (req, reply) =>
      run(req, reply, async (u) => {
        const f = await d.riders.gigFile(u!, param(req), kind);
        return reply.header('content-type', f.contentType).header('content-disposition', `inline; filename="${f.name}"`).header('cache-control', 'private, max-age=300').send(Buffer.from(f.bytes));
      }),
    );
  }
  app.get('/gigs/:id/rider', (req, reply) => run(req, reply, async (u) => ({ rider: await d.riders.forGig(u!, param(req)) })));
  app.put('/gigs/:id/rider', (req, reply) =>
    run(req, reply, async (u) => ({ rider: await d.riders.setForGig(u!, param(req), z.object({ versionId: uuid.nullable() }).strict().parse(req.body).versionId) })),
  );

  // ---- the artist's side of the advance ----------------------------------------------------------------------
  app.get('/gigs/:id/advance', (req, reply) => run(req, reply, async (u) => ({ advances: await d.advance.list(u!, param(req)) })));
  app.post('/gigs/:id/advance', (req, reply) =>
    run(req, reply, async (u) => reply.code(201).send(await d.advance.create(u!, param(req), z.object({ phone: z.string().trim().min(5).max(20).optional() }).strict().parse(req.body ?? {}).phone))),
  );
  app.delete('/advances/:id', (req, reply) => run(req, reply, async (u) => { await d.advance.revoke(u!, param(req)); return { ok: true }; }));
  app.get('/advances/:id/addendum', (req, reply) =>
    run(req, reply, async (u) => {
      const f = await d.advance.addendum(u!, param(req));
      return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${f.name}"`).send(Buffer.from(f.bytes));
    }),
  );

  // ---- the review inbox ------------------------------------------------------------------------------------
  app.get('/workspaces/:id/review-inbox', (req, reply) =>
    run(req, reply, async (u) => ({ items: await d.inbox.list(u!, param(req), z.object({ status: z.enum(['PENDING_REVIEW', 'APPROVED', 'ARCHIVED']).default('PENDING_REVIEW') }).parse(req.query).status) })),
  );
  app.post('/workspaces/:id/review-inbox/:artifactId', (req, reply) =>
    run(req, reply, async (u) => {
      await d.inbox.decide(u!, param(req), param(req, 'artifactId'), z.object({ decision: z.enum(['APPROVED', 'ARCHIVED']) }).strict().parse(req.body).decision);
      return { ok: true };
    }),
  );
  app.get('/workspaces/:id/review-inbox/:artifactId/file', (req, reply) =>
    run(req, reply, async (u) => {
      const f = await d.inbox.file(u!, param(req), param(req, 'artifactId'));
      return reply.header('content-type', f.contentType).header('content-disposition', `inline; filename="${f.name.replace(/"/g, '')}"`).header('cache-control', 'private, no-store').send(Buffer.from(f.bytes));
    }),
  );

  // ---- the promoter: no account. Viewing needs the link; locking the advance needs the code sent to their phone. --------
  app.get('/public/advance/:token', (req, reply) => run(req, reply, () => d.advance.publicView(token(req), ip(req)), false));
  app.post('/public/advance/:token/marks', (req, reply) =>
    run(req, reply, async () => {
      await d.advance.mark(token(req), z.object({ itemIndex: z.number().int().min(0).max(100), mark: z.enum(['VENUE', 'GAP']), comment: z.string().trim().max(500).nullable().optional() }).strict().parse(req.body), ip(req));
      return { ok: true };
    }, false),
  );
  app.post('/public/advance/:token/times', (req, reply) =>
    run(req, reply, async () => {
      await d.advance.propose(token(req), z.object({ field: z.enum(['LOAD_IN', 'SOUNDCHECK', 'CURFEW']), at: z.string().datetime({ offset: true }) }).strict().parse(req.body), ip(req));
      return { ok: true };
    }, false),
  );
  app.post('/public/advance/:token/files', { bodyLimit: ADVANCE_UPLOAD_BYTES + 1024 }, (req, reply) =>
    run(req, reply, async () => {
      const q = z.object({ kind: z.enum(['FLIGHT', 'HOTEL', 'OTHER']).default('OTHER'), name: z.string().trim().max(120).default('file') }).parse(req.query);
      return reply.code(201).send(await d.advance.upload(token(req), { kind: q.kind, name: q.name, contentType: typeOf(req), bytes: bytesOf(req) }, ip(req)));
    }, false),
  );
  app.post('/public/advance/:token/otp', (req, reply) => run(req, reply, () => d.advance.publicOtp(token(req), ip(req)), false));
  app.post('/public/advance/:token/confirm', (req, reply) =>
    run(req, reply, () => d.advance.confirm(token(req), z.object({ code: z.string().trim().regex(/^[0-9]{6}$/), name: z.string().trim().min(1).max(200) }).strict().parse(req.body), ip(req)), false),
  );
  app.get('/advance/:token', async (_req, reply) => reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send(withNoticeFooter(ADVANCE_PAGE)));
}

const ADVANCE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Show advance</title>
<style>body{font:16px system-ui,sans-serif;margin:0;background:#0B0F17;color:#F2F5FA}main{max-width:640px;margin:0 auto;padding:20px}.c{background:#121826;border:1px solid #27324A;border-radius:12px;padding:14px;margin:12px 0}
h1{font-size:20px}h2{font-size:16px;margin:10px 0 4px}p{margin:6px 0;line-height:1.45}input,textarea,select,button{font:inherit;width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #27324A;background:#1A2233;color:#F2F5FA;margin:6px 0}button{background:#6366F1;border:0;font-weight:700}
button.s{background:#1A2233;border:1px solid #27324A}.m{color:#9BA7BD;font-size:14px}.e{color:#FB7185}.ok{color:#34D399}.r{display:flex;gap:8px}.r button{margin:4px 0}.on{outline:2px solid #34D399}.g.on{outline-color:#FBBF24}</style></head><body><main><h1 id="t">Show advance</h1><div id="v" class="m">Loading…</div></main>
<script>
var t=location.pathname.split('/').pop(),api='/public/advance/'+t,$=function(i){return document.getElementById(i)},S=null;
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function post(p,b){return fetch(api+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message||'Something went wrong');return j})})}
function ist(iso){if(!iso)return 'not set';var d=new Date(Date.parse(iso)+19800000);return d.toISOString().slice(0,10)+' '+d.toISOString().slice(11,16)}
function toIso(v,date){var m=/^(\\d{1,2}):(\\d{2})$/.exec(v);return m?new Date(Date.parse(date+'T'+('0'+m[1]).slice(-2)+':'+m[2]+':00+05:30')).toISOString():null}
function say(x,c){var e=$('m');if(e){e.className='m '+(c||'');e.textContent=x}}
function load(){fetch(api).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message);return j})}).then(function(s){S=s;draw()}).catch(function(e){$('v').innerHTML='<div class="c e">'+esc(e.message)+'</div>'})}
function draw(){var s=S,h='<div class="c"><b>'+esc(s.gig.title)+'</b><p class="m">'+esc(s.gig.eventDate)+(s.gig.venue?' · '+esc(s.gig.venue):'')+(s.gig.city?', '+esc(s.gig.city):'')+'<br>Artist: '+esc(s.artist)+'</p></div>';
 if(s.rider){h+='<div class="c"><h2>Rider: '+esc(s.rider.label)+' (v'+s.rider.version+')</h2><p class="m">For each item, say whether the venue provides it or there is a gap.</p>';
  s.rider.requirements.forEach(function(r){h+='<div><p>'+esc(r.text)+'</p><div class="r"><button class="s'+(r.mark==='VENUE'?' on':'')+'" data-i="'+r.index+'" data-m="VENUE">Provided by venue</button><button class="s g'+(r.mark==='GAP'?' on':'')+'" data-i="'+r.index+'" data-m="GAP">Gap</button></div>'+(r.mark==='GAP'?'<input data-c="'+r.index+'" value="'+esc(r.comment||'')+'" placeholder="What is missing?">':'')+'</div>'});
  if(s.rider.notes)h+='<p class="m">'+esc(s.rider.notes)+'</p>';h+='</div>'}
 h+='<div class="c"><h2>Times (IST)</h2>';s.times.forEach(function(x){h+='<p>'+esc(x.label)+': <b>'+esc(ist(x.proposed||x.current))+'</b>'+(x.proposed&&x.proposed!==x.current?' <span class="m">(was '+esc(ist(x.current))+')</span>':'')+'</p><div class="r"><button class="s" data-ok="'+x.field+'">Confirm</button><input data-f="'+x.field+'" placeholder="Other time, HH:MM"><button class="s" data-p="'+x.field+'">Propose</button></div>'});h+='</div>';
 h+='<div class="c"><h2>Flight and hotel files</h2><p class="m">PDF, JPEG or PNG up to 5 MB. The artist reviews them before they reach the crew.</p><select id="k"><option value="FLIGHT">Flight</option><option value="HOTEL">Hotel</option><option value="OTHER">Other</option></select><input type="file" id="f" accept="application/pdf,image/jpeg,image/png">'+s.uploads.map(function(u){return '<p class="ok">Sent: '+esc(u.name)+'</p>'}).join('')+'</div>';
 if(s.invoice){var i=s.invoice;h+='<div class="c"><h2>Invoice '+esc(i.number)+'</h2><p>Total '+(i.totalPaise/100).toFixed(2)+' INR. Still to pay: <b>'+(i.outstandingPaise/100).toFixed(2)+' INR</b>, due '+esc(i.dueDate)+'.</p>'+(i.qrDataUrl?'<img alt="UPI QR" style="width:220px;background:#fff;padding:6px;border-radius:8px" src="'+i.qrDataUrl+'"><p class="m"><a style="color:#8B93FF" href="'+esc(i.upiUri)+'">Open in a UPI app</a></p>':'')+'</div>'}
 h+='<div class="c"><h2>Lock the advance</h2><p class="m">We will send a code to '+esc(s.phoneHint)+'. Locking records the rider answers and the times, and tells the crew about any change.</p><button id="o">Send me a code</button><div id="m" class="m"></div><input id="n" placeholder="Your full name" autocomplete="name"><input id="k2" placeholder="6-digit code" inputmode="numeric" maxlength="6"><button id="g">Confirm and lock</button></div>';
 $('v').innerHTML=h;
 [].forEach.call(document.querySelectorAll('[data-m]'),function(b){b.onclick=function(){var i=+b.getAttribute('data-i'),m=b.getAttribute('data-m'),c=document.querySelector('[data-c="'+i+'"]');if(m==='GAP'&&!(c&&c.value)){S.rider.requirements[i].mark='GAP';draw();return}post('/marks',{itemIndex:i,mark:m,comment:c?c.value:null}).then(load).catch(function(e){say(e.message,'e')})}});
 [].forEach.call(document.querySelectorAll('[data-c]'),function(c){c.onchange=function(){var i=+c.getAttribute('data-c');post('/marks',{itemIndex:i,mark:'GAP',comment:c.value}).then(load).catch(function(e){say(e.message,'e')})}});
 [].forEach.call(document.querySelectorAll('[data-ok]'),function(b){b.onclick=function(){var x=S.times.filter(function(y){return y.field===b.getAttribute('data-ok')})[0],v=x.proposed||x.current;if(!v){say('There is no time to confirm. Propose one.','e');return}post('/times',{field:x.field,at:v}).then(load).catch(function(e){say(e.message,'e')})}});
 [].forEach.call(document.querySelectorAll('[data-p]'),function(b){b.onclick=function(){var f=b.getAttribute('data-p'),v=document.querySelector('[data-f="'+f+'"]').value,iso=toIso(v,S.gig.eventDate);if(!iso){say('Write the time as HH:MM, for example 18:30','e');return}post('/times',{field:f,at:iso}).then(load).catch(function(e){say(e.message,'e')})}});
 $('f').onchange=function(){var f=$('f').files[0];if(!f)return;fetch(api+'/files?kind='+$('k').value+'&name='+encodeURIComponent(f.name),{method:'POST',headers:{'content-type':f.type||'application/octet-stream'},body:f}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message);load()})}).catch(function(e){say(e.message,'e')})};
 $('o').onclick=function(){post('/otp').then(function(r){say('Code sent to '+r.sentTo+'.')}).catch(function(e){say(e.message,'e')})};
 $('g').onclick=function(){post('/confirm',{code:$('k2').value,name:$('n').value}).then(function(r){$('v').innerHTML='<div class="c ok">The advance is locked. Thank you.'+(r.timesChanged.length?' New times: '+esc(r.timesChanged.join(', '))+'.':'')+'</div>'}).catch(function(e){say(e.message,'e')})}}
load();
</script></body></html>`;
