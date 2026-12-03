// Shared bits for exploring and recording the local app with a real browser.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

export const APP = process.env.APP_URL ?? 'http://localhost:8081';
export const IDS = JSON.parse(readFileSync(new URL('../demo-ids.json', import.meta.url), 'utf8'));
export const PHONES = { meera: '9820000002', rohan: '9820000003', ishaan: '9820000004', anita: '9820000005', dev: '9820000006', kabir: '9820000007' };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(opts = {}) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--hide-scrollbars'] });
  const context = await browser.newContext({ viewport: opts.viewport ?? { width: 430, height: 860 }, ...(opts.recordVideo ? { recordVideo: opts.recordVideo } : {}) });
  return { browser, context };
}

/** Signs in through the real sign-in screens. Any six digits are accepted by the local server. */
export async function signInUi(frame, phone, { pause = 700 } = {}) {
  await frame.goto(APP, { waitUntil: 'domcontentloaded' });
  const field = frame.getByPlaceholder('10-digit Indian mobile number');
  await field.waitFor({ timeout: 30000 });
  await field.fill(phone);
  await sleep(pause);
  await frame.getByText('Send code', { exact: true }).click();
  const code = frame.getByRole('textbox', { name: '6-digit code' });
  await code.waitFor({ timeout: 15000 });
  await code.fill('123456');
  await sleep(pause);
  // Six digits sign in on their own; the button is there for anyone who prefers it.
  await frame.getByText('Verify', { exact: true }).last().click({ timeout: 2500 }).catch(() => undefined);
  await frame.getByText('Calendar').first().waitFor({ timeout: 30000 });
}

export async function signOutUi(frame) {
  await frame.getByText('Sign out', { exact: true }).first().click().catch(() => undefined);
  await sleep(800);
}

export const route = (path, q = {}) => `${APP}/${path}${Object.keys(q).length ? '?' + new URLSearchParams(q).toString() : ''}`;
