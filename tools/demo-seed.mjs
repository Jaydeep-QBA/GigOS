// Fills a locally running dev API (started with DEMO=1) with a believable band, so every screen has something to show.
// Everything goes through the real HTTP API, signing in with the one-time codes the dev server exposes at /dev/otp.
//   $env:DEMO = "1"; pnpm --filter @stageledger/api dev      (in one terminal)
//   node tools/demo-seed.mjs                                  (in another)
// The people, their numbers and the data are invented.

const API = process.env.API_URL ?? 'http://localhost:3001';

export const PEOPLE = {
  meera: { phone: '9820000002', name: 'Meera Iyer', note: 'band leader (admin) and the invoicing owner' },
  rohan: { phone: '9820000003', name: 'Rohan Das', note: 'drummer (crew)' },
  ishaan: { phone: '9820000004', name: 'Ishaan Khan', note: 'guitarist (crew)' },
  anita: { phone: '9820000005', name: 'Anita Rao CA', note: "the band's chartered accountant (read only)" },
  dev: { phone: '9820000006', name: 'Dev Malhotra', note: 'agency manager' },
  kabir: { phone: '9820000007', name: 'Kabir Sethi', note: 'solo artist' },
};

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = {};
let failures = 0;

async function raw(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json };
}
const call = async (who, method, path, body, quiet = false) => {
  const r = await raw(method, path, T[who], body);
  if (r.status >= 300 && !quiet) { failures++; log(`  ! ${who} ${method} ${path} -> ${r.status} ${JSON.stringify(r.json)?.slice(0, 160)}`); }
  return r;
};

export async function signIn(key) {
  const p = PEOPLE[key];
  await raw('POST', '/auth/otp/request', null, { phone: p.phone });
  await sleep(50);
  const code = (await raw('GET', `/dev/otp/${p.phone}`)).json?.code;
  if (!code) throw new Error('No code from /dev/otp: is the API running with DEMO=1?');
  const v = await raw('POST', '/auth/otp/verify', null, { phone: p.phone, code });
  if (v.json.status === 'SIGNED_IN') { T[key] = v.json.accessToken; return v.json; }
  const notice = (await raw('GET', '/consent-notice?lang=en')).json;
  const consents = Object.fromEntries(notice.purposes.map((x) => [x.code, true]));
  const s = await raw('POST', '/auth/signup', null, { signupToken: v.json.signupToken, dob: '1991-05-14', stageName: p.name, language: 'en', consents });
  if (s.status >= 300) throw new Error(`signup ${key}: ${JSON.stringify(s.json)}`);
  T[key] = s.json.accessToken;
  return s.json;
}

const day = (n) => { const d = new Date(Date.now() + n * 86400000); return new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10); };
const at = (n, hhmm) => `${day(n)}T${hhmm}:00+05:30`;
const rupees = (n) => n * 100;

async function main() {
  log('Signing everyone in');
  for (const k of Object.keys(PEOPLE)) await signIn(k);
  const ws = async (who) => (await call(who, 'GET', '/me/workspaces')).json;
  const meeraWs = await ws('meera');
  const me = (x) => (x.workspaces ?? x);

  log('The band');
  const band = (await call('meera', 'POST', '/workspaces', { name: 'The Kaveri Collective', type: 'BAND' })).json.id;
  for (const [phone, role, instrument, fee] of [['9820000003', 'ROLE_CREW', 'Drums', rupees(12000)], ['9820000004', 'ROLE_CREW', 'Guitar', rupees(12000)], ['9820000005', 'ROLE_CA_READONLY', undefined, undefined]]) {
    await call('meera', 'POST', `/workspaces/${band}/invites`, { phone: `+91${phone}`, role, ...(instrument ? { instrument } : {}), ...(fee ? { defaultFeePaise: fee } : {}) });
  }
  for (const who of ['rohan', 'ishaan', 'anita']) {
    const inv = (await call(who, 'GET', '/me/invitations')).json?.invitations ?? [];
    for (const i of inv) await call(who, 'POST', `/me/invitations/${i.id}/accept`);
  }
  const members = (await call('meera', 'GET', `/workspaces/${band}/members`)).json;
  const uid = (name) => (members.members ?? []).find((m) => (m.name ?? m.stageName ?? '').startsWith(name))?.userId;
  const rohanId = uid('Rohan');
  const ishaanId = uid('Ishaan');

  log('Gigs');
  const mk = async (g) => (await call('meera', 'POST', '/gigs', { workspaceId: band, ...g })).json?.gig?.id;
  const past = await mk({ title: 'Bandra Fort Festival', status: 'CONFIRMED', eventDate: day(-20), cityIata: 'BOM', stateCode: '27', venueName: 'Bandra Fort Amphitheatre', soundcheckAt: at(-20, '16:00'), setStartAt: at(-20, '20:00'), curfewAt: at(-20, '23:00'), dealStructure: 'PLUS_TRAVEL', grossFeePaise: rupees(125000) });
  const next = await mk({ title: 'Hard Rock Cafe, Bengaluru', status: 'CONFIRMED', eventDate: day(6), cityIata: 'BLR', stateCode: '29', venueName: 'Hard Rock Cafe, Church Street', soundcheckAt: at(6, '17:00'), setStartAt: at(6, '21:00'), curfewAt: at(6, '23:30'), dealStructure: 'LANDED', grossFeePaise: rupees(85000) });
  const clash = await mk({ title: 'Sangeet night, Pune', status: 'FIRST_HOLD', eventDate: day(6), cityIata: 'PNQ', stateCode: '27', venueName: 'The Westin Koregaon Park', setStartAt: at(6, '20:00'), grossFeePaise: rupees(60000), holdExpiresAt: at(3, '18:00') });
  const goa = await mk({ title: 'Sunburn Arena warm-up, Goa', status: 'SECOND_HOLD', eventDate: day(21), cityIata: 'GOI', stateCode: '30', venueName: 'Vagator Open Air', setStartAt: at(21, '19:00'), curfewAt: at(21, '22:00'), grossFeePaise: rupees(150000) });
  const studio = await mk({ title: 'Studio session: Monsoon EP', category: 'STUDIO_SESSION', status: 'CONFIRMED', eventDate: day(10), cityIata: 'BOM', stateCode: '27', venueName: 'Offbeat Studios, Andheri', grossFeePaise: rupees(30000) });
  log('  gigs', { past, next, clash, goa, studio });
  await call('meera', 'POST', '/blackouts', { startsAt: at(14, '00:00'), endsAt: at(16, '23:59'), reason: 'Family wedding' }, true);

  log('Lineups, financials and travel');
  for (const g of [next, past]) {
    await call('meera', 'POST', `/gigs/${g}/lineup`, { memberId: rohanId, roleLabel: 'Drums', payoutPaise: rupees(12000) });
    await call('meera', 'POST', `/gigs/${g}/lineup`, { memberId: ishaanId, roleLabel: 'Guitar', payoutPaise: rupees(12000) });
  }
  await call('rohan', 'POST', `/gigs/${next}/respond`, { answer: 'ACCEPTED' });
  await call('meera', 'POST', `/gigs/${next}/travel`, { mode: 'FLIGHT', carrierCode: '6E', flightNumber: '6E 531', pnr: 'KQ7M2P', originIata: 'BOM', destIata: 'BLR', depAt: at(5, '09:15'), arrAt: at(5, '11:00'), bookedBy: 'PROMOTER' });
  await call('meera', 'POST', `/gigs/${next}/travel`, { mode: 'HOTEL', hotelName: 'The Park, Bengaluru', confirmationNo: 'HX55821', bookedBy: 'PROMOTER' });
  await call('meera', 'POST', '/me/gear', { name: 'Telecaster', weightGrams: 3600, cabin: true }, true);
  await call('meera', 'POST', '/me/gear', { name: 'Pedalboard', weightGrams: 5200, cabin: false }, true);
  await call('meera', 'POST', '/me/gear', { name: 'Lithium battery pack', weightGrams: 400, cabin: true, lithium: true }, true);
  await call('rohan', 'POST', `/gigs/${next}/ack`, undefined, true);

  log('Money: tax profile, client, invoice, payment');
  const { default: gstin } = { default: null };
  void gstin;
  const gst = (state, pan) => { const f = `${state}${pan}1Z`; return f + checkDigit(f); };
  const myGstin = gst('27', 'AABCK4120F');
  const clientGstin = gst('29', 'AAACH8921K');
  await call('meera', 'PUT', `/workspaces/${band}/tax-profile`, { legalName: 'The Kaveri Collective LLP', address: 'Bandra West, Mumbai, Maharashtra', stateCode: '27', gstStatus: 'REGULAR', gstin: myGstin, pan: 'AABCK4120F', udyamNumber: 'UDYAM-MH-18-0148920', udyamRegDate: '2025-06-01', upiVpa: 'kaveri.collective@okicici', bank: { accountName: 'The Kaveri Collective LLP', accountNumber: '50200048192011', ifsc: 'HDFC0001204' } });
  const client = (await call('meera', 'POST', `/workspaces/${band}/clients`, { entityName: 'Hard Rock Cafe India Pvt Ltd', address: 'Church Street, Bengaluru', gstin: clientGstin, tan: 'BLRH12345A' })).json?.client?.id;
  if (client) { await call('meera', 'PUT', `/gigs/${past}/client`, { clientId: client }); await call('meera', 'PUT', `/gigs/${next}/client`, { clientId: client }); }
  await call('rohan', 'POST', `/gigs/${next}/expenses`, { category: 'TAXI', merchant: 'Uber', amountPaise: rupees(1850), classification: 'ARTIST_COST' }, true);
  await call('meera', 'POST', `/gigs/${next}/expenses`, { category: 'MEAL', merchant: 'Toit Brewpub', amountPaise: rupees(3200), classification: 'ARTIST_COST' }, true);
  await call('meera', 'POST', `/gigs/${past}/expenses`, { category: 'FLIGHT', merchant: 'IndiGo', amountPaise: rupees(18400), classification: 'ARTIST_COST' }, true);
  const inv = await call('meera', 'POST', `/gigs/${past}/invoices`, { kind: 'FULL', invoiceDate: day(-12), agreedCreditDays: 30 });
  const invId = inv.json?.invoice?.id;
  if (invId) {
    // Paid in two parts, so the payment history and then the band payouts both have something to show.
    await call('meera', 'POST', `/invoices/${invId}/payments`, { creditPaise: rupees(60000), receivedOn: day(-6) }, true);
    const left = (await call('meera', 'GET', `/invoices/${invId}`, undefined, true)).json?.invoice?.outstandingPaise;
    if (left > 0) await call('meera', 'POST', `/invoices/${invId}/payments`, { creditPaise: left, receivedOn: day(-2) });
  }
  await call('meera', 'PUT', `/workspaces/${band}/band-rule`, { mode: 'PERCENT_AFTER_FUND', fundBps: 1000 });
  if (rohanId) await call('meera', 'PUT', `/workspaces/${band}/band-members/${rohanId}`, { shareBps: 5000, upiVpa: 'rohan.das@okaxis' });
  if (ishaanId) await call('meera', 'PUT', `/workspaces/${band}/band-members/${ishaanId}`, { shareBps: 5000, upiVpa: 'ishaan@okhdfcbank' });

  log('Riders, advance and contract');
  const rider = (await call('meera', 'POST', `/workspaces/${band}/riders`, { name: 'Technical Rider & Stage Plot' })).json?.rider;
  if (rider) {
    const v = (await call('meera', 'POST', `/workspaces/${band}/riders/${rider.riderId}/versions`, { label: 'v2.4', requirements: ['2 x active monitors on stage', 'Drum riser 8ft by 8ft', '16-channel digital mixer'], notes: 'Load-in via the rear dock', inputList: [{ channel: 1, source: 'Kick', mic: 'Beta 52', stand: 'Short boom' }, { channel: 2, source: 'Vocals', mic: 'SM58', stand: 'Tall boom' }] })).json?.version;
    if (v) await call('meera', 'PUT', `/gigs/${next}/rider`, { versionId: v.versionId });
  }
  const adv = (await call('meera', 'POST', `/gigs/${next}/advance`, { phone: '+919820033333' })).json;
  await call('meera', 'POST', `/gigs/${next}/contracts`, undefined, true);
  await call('meera', 'POST', `/workspaces/${band}/subs`, { name: 'Karan Shah', phone: '+919820011111', roleLabel: 'Guitar', callRank: 1 }, true);
  await call('meera', 'POST', `/workspaces/${band}/subs`, { name: 'Neha Pillai', phone: '+919820022222', roleLabel: 'Drums', callRank: 1 }, true);
  await call('meera', 'POST', `/gigs/${studio}/credit-sheets`, { trackTitle: 'Monsoon', lines: [{ name: 'Meera Iyer', roleLabel: 'Vocals', phone: '+919820000002', splitBps: 5000 }] }, true);

  log('Agency');
  const agency = (await call('dev', 'POST', '/workspaces', { name: 'Stagecraft Artist Management', type: 'AGENCY' })).json?.id;
  if (agency) {
    const act1 = (await call('dev', 'POST', `/workspaces/${agency}/acts`, { name: 'Aarav & The Monsoon', homeCityIata: 'BOM' })).json?.act?.actId;
    await call('dev', 'POST', `/workspaces/${agency}/acts`, { name: 'Zoya Rao Trio', homeCityIata: 'DEL' });
    if (act1) await call('dev', 'POST', `/workspaces/${agency}/tours`, { actId: act1, name: 'Winter run', stops: [{ eventDate: day(30), cityIata: 'BOM', venueName: 'Blue Frog' }, { eventDate: day(32), cityIata: 'BLR', venueName: 'Biergarten' }, { eventDate: day(34), cityIata: 'DEL' }] });
  }

  log('The solo artist');
  const kabirWs = (await call('kabir', 'GET', '/me/workspaces')).json;
  const solo = me(kabirWs).find((w) => w.type === 'PERSONAL' || w.type === 'SOLO')?.id ?? me(kabirWs)[0]?.id;
  if (solo) {
    await call('kabir', 'POST', '/gigs', { workspaceId: solo, title: 'Open mic, Hauz Khas Social', status: 'CONFIRMED', eventDate: day(4), cityIata: 'DEL', stateCode: '07', venueName: 'Hauz Khas Social', setStartAt: at(4, '20:30'), grossFeePaise: rupees(15000) });
    await call('kabir', 'POST', '/gigs', { workspaceId: solo, title: 'College fest, Pune', status: 'FIRST_HOLD', eventDate: day(18), cityIata: 'PNQ', stateCode: '27', grossFeePaise: rupees(40000), holdExpiresAt: at(5, '18:00') });
  }

  log(failures ? `\nDone with ${failures} step(s) that did not apply (listed above).` : '\nAll steps applied.');
  log('\nSign in with any of these numbers (the code appears in the API terminal, or at /dev/otp/<number>):');
  for (const p of Object.values(PEOPLE)) log(`  ${p.phone}  ${p.name}: ${p.note}`);
  if (adv?.link) log(`\nPromoter advance link: ${adv.link}`);
  const ids = { band, agency, solo, past, next, clash, goa, studio, invId, rohanId, ishaanId, advanceLink: adv?.link ?? null };
  (await import('node:fs')).writeFileSync(new URL('./demo-ids.json', import.meta.url), JSON.stringify(ids, null, 2));
  log(JSON.stringify(ids));
}

/** The GSTIN check character (mod-36), kept here so the seed has no build step. */
function checkDigit(f) {
  const cs = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < f.length; i++) {
    const v = cs.indexOf(f[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return cs[(36 - (sum % 36)) % 36];
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('demo-seed.mjs')) await main();
