// Records a role-by-role walkthrough of the local app as a video, driving the real screens in a real browser.
//   1. API running with DEMO=1 and the web app running (see README "Run it locally").  2. node tools/demo-seed.mjs  3. node record.mjs
// Everything shown is invented demo data. The video is written to ./videos/ as .webm.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { APP, IDS, PHONES, launch, route, sleep } from './lib.mjs';

// ---- Voice-over: Windows' built-in speech (no network, no account). NARRATE=0 records a silent .webm only; VOICE picks another installed voice.
const NARRATE = process.env.NARRATE !== '0';
const VOICE = process.env.VOICE ?? 'Microsoft Zira Desktop';
const RATE = 22050; // samples per second of every clip
const WAVDIR = fileURLToPath(new URL('./narration/', import.meta.url));
const PS1 = fileURLToPath(new URL('./speak.ps1', import.meta.url));
mkdirSync(WAVDIR, { recursive: true });
const clips = [];
let clipNo = 0;
/** Speaks `words` into a wave file now (the screen is still on the previous scene, so the wait is not seen) and returns its length. */
function speak(words) {
  if (!NARRATE || !words) return null;
  const id = ++clipNo;
  const txt = `${WAVDIR}n${id}.txt`, wav = `${WAVDIR}n${id}.wav`;
  writeFileSync(txt, words, 'utf8');
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, '-Voice', VOICE, '-InFile', txt, '-OutFile', wav, '-Rate', String(RATE)], { encoding: 'utf8' });
  if (r.status !== 0) { console.log('  speech failed:', (r.stderr || r.stdout || '').slice(0, 200)); return null; }
  const b = readFileSync(wav);
  const at = b.indexOf('data');
  const bytes = b.readUInt32LE(at + 4);
  const clip = { wav, pcm: b.subarray(at + 8, at + 8 + bytes), ms: Math.round((bytes / 2 / RATE) * 1000), startMs: 0 };
  clips.push(clip);
  return clip;
}
const startClip = (clip, t0) => { if (clip) clip.startMs = Date.now() - t0; };

const OUT = fileURLToPath(new URL('./videos/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const FAST = process.env.FAST === '1'; // shorter pauses, for a trial run
const wait = (ms) => sleep(FAST ? Math.min(ms, 400) : ms);

const HOST = `<!doctype html><meta charset=utf-8><title>StageLedger walkthrough</title>
<style>
 *{box-sizing:border-box} body{margin:0;width:1280px;height:800px;background:#070b14;color:#e8ecf5;font-family:Segoe UI,system-ui,sans-serif;display:flex;overflow:hidden}
 .left{width:800px;padding:44px 56px;display:flex;flex-direction:column;gap:18px}
 .brand{font-size:15px;letter-spacing:.18em;text-transform:uppercase;color:#7c86a8}
 .role{display:inline-flex;align-items:center;gap:12px;font-size:20px;font-weight:600;padding:8px 18px;border-radius:999px;background:#151c30;align-self:flex-start;border:1px solid #2a3556}
 .dot{width:12px;height:12px;border-radius:50%;background:#6366f1}
 h1{font-size:46px;line-height:1.1;margin:8px 0 0;font-weight:700} h2{font-size:30px;line-height:1.2;margin:0;font-weight:650;min-height:72px}
 p{font-size:22px;line-height:1.5;color:#b8c0d8;margin:0;min-height:140px} .who{font-size:17px;color:#7c86a8;line-height:1.7}
 .who b{color:#e8ecf5} .bar{margin-top:auto;height:6px;border-radius:3px;background:#151c30;overflow:hidden} .bar i{display:block;height:100%;width:0;background:#6366f1;transition:width .6s}
 .right{flex:1;display:flex;align-items:center;justify-content:center;position:relative}
 .phone{width:404px;height:784px;border-radius:38px;background:#000;padding:12px;box-shadow:0 20px 60px #000a,0 0 0 2px #2a3556} iframe{width:380px;height:760px;border:0;border-radius:28px;background:#0a0e18;display:block}
 #cur{position:fixed;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:#fff5;border:2px solid #fff;pointer-events:none;transition:left .55s ease,top .55s ease,transform .15s;left:1000px;top:700px;z-index:9;opacity:0}
 #cur.down{transform:scale(.6);background:#6366f1aa}
</style>
<div class=left>
 <div class=brand>StageLedger · GigOS India · local walkthrough</div>
 <div class=role id=role><span class=dot id=dot></span><span id=rolename></span></div>
 <h1 id=title></h1><h2 id=sub></h2><p id=text></p>
 <div class=who id=who></div>
 <div class=bar><i id=prog></i></div>
</div>
<div class=right><div class=phone><iframe id=app src="/"></iframe></div></div>
<div id=cur></div>
<script>
 const $=(i)=>document.getElementById(i);
 window.setRole=(n,c,blurb)=>{$("rolename").textContent=n;$("dot").style.background=c;$("prog").style.background=c;$("who").innerHTML=blurb||""};
 window.say=(t,x)=>{$("sub").textContent=t;$("text").textContent=x||""};
 window.big=(t)=>{$("title").textContent=t||""};
 window.setProg=(p)=>{$("prog").style.width=p+"%"};
 window.moveCur=(x,y,down)=>{const c=$("cur");c.style.opacity=1;c.style.left=x+"px";c.style.top=y+"px";c.classList.toggle("down",!!down)};
</script>`;

const { browser, context } = await launch({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: OUT, size: { width: 1280, height: 800 } } });
const T0 = Date.now(); // the video starts when the page opens, so every clip is placed relative to this
const page = await context.newPage();
await page.route(`${APP}/__host`, (r) => r.fulfill({ contentType: 'text/html', body: HOST }));
await page.goto(`${APP}/__host`);
const frame = () => page.frames().find((f) => f !== page.mainFrame());
const issues = [];

const say = (t, x) => page.evaluate(([a, b]) => window.say(a, b), [t, x ?? '']);
const big = (t) => page.evaluate((a) => window.big(a), t);
const setRole = (n, c, blurb) => page.evaluate(([a, b, d]) => window.setRole(a, b, d), [n, c, blurb]);
const progress = (p) => page.evaluate((a) => window.setProg(a), p);

async function tap(loc) {
  const box = await loc.boundingBox();
  if (!box) throw new Error('not visible');
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.evaluate(([a, b]) => window.moveCur(a, b, false), [x, y]);
  await wait(650);
  await page.evaluate(([a, b]) => window.moveCur(a, b, true), [x, y]);
  await wait(160);
  await loc.click({ timeout: 6000 });
  await page.evaluate(([a, b]) => window.moveCur(a, b, false), [x, y]);
}
async function typeInto(loc, text) {
  await tap(loc);
  await loc.fill('');
  await loc.pressSequentially(text, { delay: FAST ? 5 : 55 });
}
async function scroll(dy, times = 1, gap = 900) {
  await page.mouse.move(1040, 400);
  for (let i = 0; i < times; i++) { await page.mouse.wheel(0, dy); await wait(gap); }
}
async function visit(path, q = {}, settle = 2000) {
  await frame().goto(route(path, q), { waitUntil: 'domcontentloaded' });
  await wait(settle);
}
/** One scene: a caption, then the action. A scene that fails is noted and skipped so one slip never loses the whole video. */
async function scene(title, text, fn, hold = 2200, words = `${title}. ${text}`) {
  const clip = speak(words);
  await say(title, text);
  startClip(clip, T0);
  const began = Date.now();
  try { await fn?.(); } catch (e) { issues.push(`${title}: ${String(e).split('\n')[0]}`); console.log('  skipped:', title, String(e).split('\n')[0]); }
  if (process.env.SHOTS) await page.screenshot({ path: OUT + '../shots/rec-' + String(++shotNo).padStart(2, '0') + '.png' });
  // Stay on this screen until the voice has finished, then a short beat.
  const speaking = clip ? Math.max(0, clip.ms + 700 - (Date.now() - began)) : 0;
  await wait(Math.max(hold, speaking));
}
let shotNo = 0;
const text = (t, o = {}) => frame().getByText(t, { exact: true, ...o }).first();
const textRe = (re) => frame().getByText(re).first();
const input = (i) => frame().locator('input, textarea').nth(i);

async function signIn(who, blurb) {
  const f = frame();
  await f.goto(APP, { waitUntil: 'domcontentloaded' });
  const field = f.getByPlaceholder('10-digit Indian mobile number');
  await field.waitFor({ timeout: 30000 });
  const first = !signedInBefore++;
  const speech = first ? undefined : `Signing in as ${NAMES[who]}.`;
  await scene('Sign in with a phone number', 'No password: a one-time code goes to WhatsApp, or SMS if WhatsApp is slow. On this local copy any six digits work.', async () => {
    await typeInto(field, PHONES[who]);
    await tap(text('Send code'));
    const code = f.getByRole('textbox', { name: '6-digit code' });
    await code.waitFor({ timeout: 15000 });
    await typeInto(code, '123456');
    await f.getByText('Verify', { exact: true }).last().click({ timeout: 2500 }).catch(() => undefined);
    await f.getByText('Calendar').first().waitFor({ timeout: 30000 });
  }, 1200, speech);
}
let signedInBefore = 0;
let signedOutBefore = 0;
const NAMES = { kabir: 'Kabir', meera: 'Meera', rohan: 'Rohan', ishaan: 'Ishaan', anita: 'Anita', dev: 'Dev' };
async function signOut() {
  const first = !signedOutBefore++;
  await scene('Sign out', 'Signing out also removes this phone from alerts, so the next person on it gets none.', async () => { await tap(text('Sign out')); }, 1200, first ? undefined : '');
}

const TOTAL = 6;
let done = 0;
async function chapter(name, color, headline, blurb) {
  const clip = speak(`${headline}. ${blurb}`);
  await setRole(name, color, blurb);
  await big(headline);
  await progress(Math.round((done / TOTAL) * 100));
  await say('', '');
  startClip(clip, T0);
  await wait(Math.max(2600, clip ? clip.ms + 800 : 0));
  done++;
}

// ---------- Opening ----------
const openText = 'We follow six people through a week with one band, and then the promoter, who never installs the app.';
const openClip = speak(`StageLedger, one app for the working musician. Calendar, travel, money and tax. ${openText}`);
await setRole('Overview', '#6366f1', '');
await big('One app for the working musician');
await say('Calendar, travel, money and tax', openText);
startClip(openClip, T0);
await page.evaluate(() => { document.getElementById('who').innerHTML = '<b>Kabir</b> solo artist · <b>Meera</b> band leader and admin · <b>Rohan</b> drummer · <b>Ishaan</b> guitarist<br><b>Anita</b> the band’s CA, read only · <b>Dev</b> agency manager<br>All names, numbers and amounts are invented.'; });
await wait(Math.max(7000, openClip ? openClip.ms + 800 : 0));

// ---------- 1. Solo artist ----------
await chapter('Solo artist · Kabir', '#22c55e', 'A solo artist', 'Works alone in a personal workspace: his own gigs, holds, gear and money.');
await signIn('kabir');
await scene('His calendar', 'Confirmed gigs and holds in date order. A first hold counts down to the moment it lapses.', async () => { await scroll(260, 2); });
await scene('Add a gig', 'A new enquiry takes ten seconds: title, date, city and, if known, the fee.', async () => {
  await tap(text('+ Add gig'));
  await wait(1200);
  await typeInto(input(0), 'Wedding reception, Jaipur');
  await typeInto(input(2), 'JAI');
  await typeInto(input(3), 'Rambagh Palace');
  await scroll(300, 1, 700);
  await typeInto(input(7), '90,000');
  await scroll(400, 1, 600);
  await tap(text('Save gig'));
}, 2600);
await scene('What he flies with', 'Gear is checked against each airline’s cabin and weight rules, so a guitar is never surprised at the gate.', async () => {
  await visit('gear');
  await typeInto(input(0), 'Keyboard, 61 keys');
  await typeInto(input(1), '7.2');
  await tap(text('Add to my gear'));
}, 2200);
await scene('Plan and usage', 'The Free plan allows five gigs a month. This shows how many are used before the app has to say no.', async () => { await visit('plan', { workspaceId: IDS.solo }); });
await scene('Privacy and his data', 'He can download everything held about him, name a nominee, or ask for erasure. Withdrawing a consent takes effect at once.', async () => { await visit('privacy'); await scroll(300, 2); });
await signOut();

// ---------- 2. Band leader ----------
await chapter('Band leader · Meera', '#f59e0b', 'The band leader', 'Admin of The Kaveri Collective: confirms gigs, runs the lineup, and does the invoicing and the money.');
await signIn('meera');
await scene('The band’s calendar', 'Every gig for the band. Holds show when they expire, and a confirmed gig that clashes with another needs a written reason.', async () => { await scroll(300, 3); });
await scene('Confirm a hold', 'Confirming Pune on a day already taken in Bengaluru asks for an override reason, which is kept with the gig.', async () => {
  await scroll(-900, 2, 300);
  await tap(text('Confirm'));
  await wait(1800);
});
await scene('Day Sheet', 'One page for everybody on the gig: times, curfew meter, tech rider, travel, expenses. It is the single source of truth.', async () => {
  await visit('', {}, 1500);
  await tap(text('Open Day Sheet'));
  await wait(1500);
  await scroll(350, 3);
});
await scene('Change a time', 'Moving the set start tells every crew member at once. They see what it was and what it is now, and confirm they have seen it.', async () => {
  await visit('edit-times', { gigId: IDS.next });
  await typeInto(input(2), '21:30');
  await scroll(500, 2, 500);
  await tap(text('Save changes'));
}, 2600);
await scene('Who is playing', 'The lineup shows each person’s reply and their payout. Crew see only their own amount.', async () => { await visit('lineup', { gigId: IDS.next, workspaceId: IDS.band }); });
await scene('Find a sub', 'If someone is out, Auto-Book asks the first-call sub, then the next, until someone says yes.', async () => { await visit('subs', { workspaceId: IDS.band, gigId: IDS.next, roleLabel: 'Guitar' }); await scroll(300, 1); });
await scene('Travel from pasted text', 'Paste an e-ticket and the app reads it into a flight for the person to check. Nothing is saved until they confirm.', async () => {
  await visit('add-travel', { gigId: IDS.next });
  await typeInto(input(0), 'IndiGo 6E 531 Mumbai BOM to Bengaluru BLR on 08 Dec 2026 departs 09:15 arrives 11:00 PNR KQ7M2P');
  await tap(text('Read it'));
  await wait(1500);
});
await scene('Log an expense', 'Cab, flight or meal: amount, who bears it, and a photo of the receipt. Bills to the client are kept apart from the artist’s own costs.', async () => {
  await visit('add-expense', { gigId: IDS.next });
  await tap(text('Cab / toll'));
  await typeInto(input(0), '1,850');
  await typeInto(input(2), 'Uber');
  await scroll(500, 1, 500);
});
await scene('The deal and profit', 'Fee, deal type and commission in one place, and the real profit after travel and costs.', async () => { await visit('deal', { gigId: IDS.next }); });
await scene('Tax profile and clients', 'PAN and bank details are encrypted before they are stored. Clients carry the GSTIN used on every invoice.', async () => { await visit('tax-profile', { workspaceId: IDS.band }); await scroll(300, 1); await visit('clients', { workspaceId: IDS.band }); });
await scene('Invoices', 'Gap-free numbering, GST worked out by state, and a PDF with a UPI code. An issued invoice is never edited, only credited.', async () => { await visit('invoices', { workspaceId: IDS.band }); });
await scene('One invoice', 'Payments, tax deducted at source and the balance still due. Late payers get a gentle reminder, then a formal notice if needed.', async () => { await visit('invoice', { invoiceId: IDS.invId, workspaceId: IDS.band }); await scroll(350, 3); });
await scene('GSTR-1 for the CA', 'The month’s sales laid out the way the GST portal wants them, ready to hand to the accountant.', async () => { await visit('gstr1', { workspaceId: IDS.band }); await scroll(300, 2); });
await scene('TDS and Form 26AS', 'What clients deducted, checked against the tax department’s own record.', async () => { await visit('tds', { workspaceId: IDS.band }); });
await scene('At a glance', 'Cash flow, how fast each client pays, and a warning when the schedule gets punishing.', async () => { await visit('insights'); await scroll(350, 3); });
await scene('Commission', 'Manager and agent commission rules with caps, applied to each confirmed gig and kept on a statement.', async () => { await visit('commission', { workspaceId: IDS.band }); });
await scene('Band payouts', 'Once the client has paid in full, each member’s share is worked out and paid by UPI. The app builds the link and records the reference. It never holds money.', async () => { await visit('payouts', { gigId: IDS.past, workspaceId: IDS.band }); await scroll(400, 3); });
await scene('Tech rider and show advance', 'A versioned rider goes onto the Day Sheet. The promoter gets a link, answers the advance, and locks it with a code.', async () => { await visit('riders', { workspaceId: IDS.band }); await visit('advance', { gigId: IDS.next, workspaceId: IDS.band }); await scroll(350, 2); });
await scene('Agreement', 'A performance agreement is drafted from the gig. The client signs with a one-time code, and the signed copy is hashed and kept.', async () => { await visit('contract', { gigId: IDS.next, workspaceId: IDS.band }); await scroll(350, 2); });
await scene('Session credits', 'For a studio session: who played what and the split, co-signed by the producer and kept in each person’s discography.', async () => { await visit('credits', { gigId: IDS.studio }); });
await scene('Plan and usage', 'The band has used all five Free gigs this month, so a sixth is refused with a clear message and nothing typed is lost.', async () => { await visit('plan', { workspaceId: IDS.band }); });
await scene('Review inbox', 'Forwarded messages and files land here as proposals. Nothing becomes a gig or an invoice until a person approves it.', async () => { await visit('inbox', { workspaceId: IDS.band }); });
await scene('The band', 'Members, roles and invitations by phone number. A CA can be added with read-only access.', async () => { await visit('band'); await scroll(350, 2); });
await signOut();

// ---------- 3. Drummer ----------
await chapter('Crew · Rohan (drummer)', '#38bdf8', 'A crew member', 'Sees only the gigs he is on and only his own payout. Cannot see fees, splits or invoices.');
await signIn('rohan');
await scene('His gigs', 'Only the gigs he is playing, with his own fee.', async () => { await scroll(250, 1); });
await scene('Day Sheet with a change', 'The set start moved. He sees the old time and the new one, and taps to confirm he has seen it. The band leader can see who has not.', async () => {
  await visit('daysheet', { gigId: IDS.next }, 2200);
  await scroll(200, 1, 500);
  await tap(textRe(/acknowledge|seen|got it/i));
});
await scene('Stage view', 'A countdown and delay alerts for the stage, with cues 10, 5 and 2 minutes before the set.', async () => { await visit('stage', { gigId: IDS.next }); });
await scene('Safe gig toolkit', 'Emergency numbers, a trusted contact who is told only when he taps, and a private log of what happened that only he can open.', async () => { await visit('safety', { gigId: IDS.next, gigTitle: 'Hard Rock Cafe, Bengaluru', venue: 'Church Street' }); await scroll(400, 3); });
await scene('What he is owed', 'Amounts show here once the client has paid, with the reference when the band leader pays him.', async () => { await visit('my-payouts'); });
await signOut();

// ---------- 4. Guitarist ----------
await chapter('Crew · Ishaan (guitarist)', '#a78bfa', 'Replying to an offer', 'A gig offer arrives with the payout. Accepting puts it on his calendar; declining sends it to the next sub.');
await signIn('ishaan');
await scene('An offer is waiting', 'Hard Rock Cafe, Bengaluru, ₹12,000. He can accept, decline, or open the Day Sheet first.', async () => { await scroll(150, 1, 500); });
await scene('Accept', 'One tap. The band leader sees the reply straight away.', async () => { await tap(text('Accept')); await wait(1200); });
await signOut();

// ---------- 5. CA ----------
await chapter('The CA · Anita (read only)', '#f43f5e', 'The accountant', 'Invited by the band leader with read-only access to the money screens. She can look, export and check, but cannot change anything.');
await signIn('anita');
await scene('Invoices', 'Every invoice, its tax and its status.', async () => { await visit('invoices', { workspaceId: IDS.band }); });
await scene('GSTR-1', 'Download the month’s return in the portal’s layout, as JSON or CSV.', async () => { await visit('gstr1', { workspaceId: IDS.band }); await scroll(300, 2); });
await scene('TDS check', 'Compare what clients deducted with Form 26AS.', async () => { await visit('tds', { workspaceId: IDS.band }); });
await scene('Cash flow', 'Overdue amounts and how long each client takes to pay.', async () => { await visit('insights'); await scroll(300, 2); });
await signOut();

// ---------- 6. Agency ----------
await chapter('Agency manager · Dev', '#14b8a6', 'An agency manager', 'Runs several acts from one place: roster, tours, festival curfews and a report for each artist.');
await signIn('dev');
await scene('The agency', 'Acts on the roster, with their home cities.', async () => { await visit('agency'); });
await scene('Tours', 'A run of dates is checked for impossible hops, such as two cities on one night.', async () => { await tap(text('Tours')); await wait(1200); await scroll(250, 1); });
await scene('Festivals and reports', 'Known festival curfews are kept for planning, and a report can be sent to each act.', async () => { await tap(text('Festivals')); await wait(1200); await tap(text('Report')); await wait(1200); });
await signOut();

// ---------- External people ----------
await chapter('Outside the app · promoter and client', '#eab308', 'People who never install anything', 'They get a link on their phone. Nothing they see includes fees or splits.');
await scene('The promoter’s show advance', 'The promoter answers the rider, confirms times and locks it with a code sent to their number.', async () => {
  const link = IDS.advanceLink?.replace('http://localhost:3000', 'http://localhost:3001');
  await frame().goto(link, { waitUntil: 'domcontentloaded' });
  await wait(2000);
  await scroll(350, 3);
}, 2500);

const endText = 'Calendar, Day Sheet, travel, expenses, invoicing, tax files, payouts, riders, agreements and the agency view, for six kinds of person.';
const endClip = speak(`That is the whole week. ${endText}`);
await say('That is the whole week', endText);
startClip(endClip, T0);
await big('All of it runs locally');
await progress(100);
await wait(Math.max(5000, endClip ? endClip.ms + 1200 : 0));

const totalMs = Date.now() - T0;
const recorded = await page.video().path();
await context.close();
await browser.close();
const webm = OUT + 'StageLedger-walkthrough.webm';
renameSync(recorded, webm);
console.log('\nVideo:', webm);

if (clips.length) {
  // Lay every spoken clip onto one silent track at the moment its scene began, then join picture and voice.
  const track = Buffer.alloc(Math.ceil(((totalMs + 1500) / 1000) * RATE) * 2);
  for (const c of clips) {
    const at = Math.round(((c.startMs + 250) / 1000) * RATE) * 2; // a quarter second in, so the words land just after the caption
    if (at + c.pcm.length <= track.length) c.pcm.copy(track, at);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + track.length, 4); hdr.write('WAVEfmt ', 8); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(RATE, 24); hdr.writeUInt32LE(RATE * 2, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(track.length, 40);
  const voiceWav = OUT + 'voice-over.wav';
  writeFileSync(voiceWav, Buffer.concat([hdr, track]));
  const ffmpeg = createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg').path;
  const mp4 = OUT + 'StageLedger-walkthrough-with-voice.mp4';
  const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', webm, '-i', voiceWav, '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', mp4], { encoding: 'utf8' });
  if (r.status === 0) { console.log('Video with voice-over:', mp4); rmSync(WAVDIR, { recursive: true, force: true }); } else console.log('Could not join voice and picture:', r.stderr);
}
if (issues.length) console.log('\nScenes that did not complete:\n - ' + issues.join('\n - '));
