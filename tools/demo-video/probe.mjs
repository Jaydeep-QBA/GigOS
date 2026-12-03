import { IDS, launch, route, signInUi, PHONES, sleep } from './lib.mjs';
const [who, ...paths] = process.argv.slice(2);
const { browser, context } = await launch();
const page = await context.newPage();
await signInUi(page, PHONES[who]);
for (const p of paths) {
  const [path, qs] = p.split('?');
  const q = Object.fromEntries(new URLSearchParams((qs ?? '').replace(/\{(\w+)\}/g, (_, k) => IDS[k] ?? k)));
  await page.goto(route(path, q), { waitUntil: 'domcontentloaded' });
  await sleep(2000);
  console.log('=====', p);
  console.log((await page.locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 1500));
  console.log('inputs:', await page.locator('input,textarea').evaluateAll((els) => els.map((e) => e.placeholder || e.getAttribute('aria-label') || e.type)));
}
await browser.close();
