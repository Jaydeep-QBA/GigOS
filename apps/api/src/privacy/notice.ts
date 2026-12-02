import type { FastifyInstance } from 'fastify';
import type { EmailSender } from '../notify/senders.js';

/**
 * The short privacy notice for people who are not StageLedger users but whose contact details an artist keeps: promoters,
 * clients, bandmates and subs (US-01.07). The wording is a draft for the lawyer's review (OQ-13); the link and the way to
 * ask for removal are what this file wires up.
 */
export const noticeUrl = (baseUrl: string): string => `${baseUrl.replace(/\/$/, '')}/privacy`;

export const noticeLine = (baseUrl: string): string => `How your contact details are handled, and how to ask us to remove them: ${noticeUrl(baseUrl)}`;

/** A small line at the bottom of every page a non-user can open by link. */
export const NOTICE_FOOTER_HTML = '<p style="max-width:520px;margin:16px auto;padding:0 20px;font:13px system-ui,sans-serif;color:#9BA7BD"><a href="/privacy" style="color:#9BA7BD">How your details are handled</a></p>';

/** Appends the notice link to every email that goes to someone who may have no account. */
export function withPrivacyNotice(inner: EmailSender, baseUrl: string): EmailSender {
  return { send: (to, subject, body, attachments) => inner.send(to, subject, `${body}\n\n--\n${noticeLine(baseUrl)}`, attachments) };
}

/** Puts the footer on a page's HTML, just before the closing body tag. */
export const withNoticeFooter = (html: string): string => html.replace('</body>', `${NOTICE_FOOTER_HTML}</body>`);

export function registerNoticeRoutes(app: FastifyInstance, contactEmail: string | null): void {
  app.get('/privacy', async (_req, reply) => reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'public, max-age=300').send(noticePage(contactEmail)));
}

function noticePage(contact: string | null): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>How StageLedger handles your contact details</title>
<style>body{font:16px/1.55 system-ui,sans-serif;margin:0;background:#0b1020;color:#e8ecf5}main{max-width:620px;margin:0 auto;padding:20px}h1{font-size:22px}h2{font-size:17px;margin-top:24px}input,textarea,button{font:inherit;width:100%;box-sizing:border-box;margin-top:8px;padding:12px;border-radius:10px;border:1px solid #2a3350;background:#151b30;color:#e8ecf5}button{background:#34d399;color:#06281c;font-weight:700;border:0}.m{color:#9aa6c6;font-size:14px}.ok{color:#34d399}.e{color:#fb7185}</style></head>
<body><main><h1>How StageLedger handles your contact details</h1>
<p class="m">You are reading this because an artist, band or agency that uses StageLedger has your name and a phone number or email address, for example as a promoter, client, bandmate or stand-in. You have not signed up for anything.</p>
<h2>What we hold</h2><p>Your name, phone number and email, and the shows, invoices and messages you are part of. We hold them for the artist who added you, so they can run their work with you.</p>
<h2>Why</h2><p>To send you what you are expecting: a show advance link, an agreement to sign, an invoice, a reminder. We do not sell your details or use them to market to you.</p>
<h2>How long</h2><p>For as long as the artist keeps working with you, and after that for the periods the law requires for tax and accounting records. Signed agreements and invoices may have to be kept even if your contact details are removed.</p>
<h2>Ask us to remove your details</h2>
<p>You can ask for your phone number and email to be removed from the artists' client records. Tell us the number or email, and we will confirm once it is done.</p>
<form id="f"><input id="p" placeholder="Your mobile number" autocomplete="tel"><input id="e" type="email" placeholder="Your email (optional)" autocomplete="email"><textarea id="n" rows="3" placeholder="Anything we should know (optional)"></textarea><button type="submit">Ask to remove my details</button></form>
<p id="r" class="m"></p>
${contact ? `<p class="m">You can also write to ${esc(contact)}.</p>` : ''}
<script>
document.getElementById('f').onsubmit=function(ev){ev.preventDefault();var b={};var p=document.getElementById('p').value.trim(),e=document.getElementById('e').value.trim(),n=document.getElementById('n').value.trim();if(p)b.phone=p;if(e)b.email=e;if(n)b.note=n;var r=document.getElementById('r');
if(!p&&!e){r.className='e';r.textContent='Enter your mobile number or email.';return}
fetch('/public/privacy/removal-requests',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(function(x){return x.json().then(function(j){if(!x.ok)throw new Error(j.message||'Could not send the request');return j})}).then(function(){r.className='ok';r.textContent='Thank you. We have your request and will remove your details.'}).catch(function(err){r.className='e';r.textContent=err.message})};
</script></body></html>`;
}
