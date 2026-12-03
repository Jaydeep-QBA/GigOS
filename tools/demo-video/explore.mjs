// Walks every screen as each role, in a real browser, and reports crashes and what is on screen. Run after the seed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { IDS, launch, route, signInUi, signOutUi, PHONES, sleep } from './lib.mjs';

const B = IDS.band, N = IDS.next, P = IDS.past;
const common = [
  ['calendar', ''], ['daysheet', 'daysheet', { gigId: N }], ['band', 'band'], ['safety', 'safety', { gigId: N, gigTitle: 'Hard Rock Cafe', venue: 'Church Street' }],
  ['stage', 'stage', { gigId: N }], ['gear', 'gear'], ['privacy', 'privacy'], ['discography', 'discography'], ['sync', 'sync'], ['my-payouts', 'my-payouts'], ['insights', 'insights'], ['add-gig', 'add-gig'],
];
const admin = [
  ['lineup', 'lineup', { gigId: N, workspaceId: B }], ['add-expense', 'add-expense', { gigId: N }], ['add-travel', 'add-travel', { gigId: N }], ['deal', 'deal', { gigId: N }], ['edit-times', 'edit-times', { gigId: N }],
  ['tax-profile', 'tax-profile', { workspaceId: B }], ['clients', 'clients', { workspaceId: B }], ['invoice-new', 'invoice-new', { gigId: N, workspaceId: B }], ['invoice', 'invoice', { invoiceId: IDS.invId, workspaceId: B }],
  ['invoices', 'invoices', { workspaceId: B }], ['odr', 'odr', { invoiceId: IDS.invId, workspaceId: B }], ['notice', 'notice', { invoiceId: IDS.invId }], ['evidence', 'evidence', { workspaceId: B }], ['tds', 'tds', { workspaceId: B }],
  ['contract', 'contract', { gigId: N, workspaceId: B }], ['credits', 'credits', { gigId: IDS.studio }], ['payouts', 'payouts', { gigId: P, workspaceId: B }], ['commission', 'commission', { workspaceId: B }], ['riders', 'riders', { workspaceId: B }],
  ['advance', 'advance', { gigId: N, workspaceId: B }], ['subs', 'subs', { workspaceId: B, gigId: N, roleLabel: 'Guitar' }], ['inbox', 'inbox', { workspaceId: B }], ['gateway-events', 'gateway-events', { workspaceId: B }], ['plan', 'plan', { workspaceId: B }], ['gstr1', 'gstr1', { workspaceId: B }],
];
const plan = {
  meera: [...common, ...admin],
  rohan: [['calendar', ''], ['daysheet', 'daysheet', { gigId: N }], ['my-payouts', 'my-payouts'], ['add-expense', 'add-expense', { gigId: N }], ['band', 'band']],
  anita: [['calendar', ''], ['invoices', 'invoices', { workspaceId: B }], ['gstr1', 'gstr1', { workspaceId: B }], ['tds', 'tds', { workspaceId: B }], ['insights', 'insights']],
  dev: [['calendar', ''], ['agency', 'agency'], ['band', 'band']],
  kabir: [['calendar', ''], ['add-gig', 'add-gig'], ['gear', 'gear'], ['plan', 'plan', { workspaceId: IDS.solo }], ['privacy', 'privacy']],
};

mkdirSync(new URL('./shots/', import.meta.url), { recursive: true });
const { browser, context } = await launch();
const page = await context.newPage();
const report = [];
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });

for (const [who, screens] of Object.entries(plan)) {
  if (process.env.ONLY && process.env.ONLY !== who) continue;
  await page.evaluate(() => localStorage.clear()).catch(() => undefined);
  await signInUi(page, PHONES[who]);
  for (const [name, path, q] of screens) {
    errs.length = 0;
    await page.goto(route(path ?? '', q ?? {}), { waitUntil: 'domcontentloaded' });
    await sleep(2200);
    const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 220);
    const crashed = /Uncaught Error|Something went wrong|Unhandled/i.test(text) || (await page.getByText('Uncaught Error').count()) > 0;
    await page.screenshot({ path: new URL(`./shots/${who}-${name}.png`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
    report.push({ who, name, crashed, errors: [...new Set(errs)].slice(0, 2), text });
    console.log(`${crashed ? 'CRASH' : 'ok   '} ${who}/${name}  ${errs.length ? 'errors:' + errs.length : ''}  ${text.slice(0, 90)}`);
  }
}
writeFileSync(new URL('./shots/report.json', import.meta.url), JSON.stringify(report, null, 2));
await browser.close();
