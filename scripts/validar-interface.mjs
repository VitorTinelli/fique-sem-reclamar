// Execute com node scripts/validar-interface.mjs. O banco só existe durante o teste.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { chromium } from 'playwright-core';
import { createApp } from '../server.mjs';

function locateChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const directories = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? ['chrome.exe'] : ['google-chrome', 'chromium', 'chrome'];
  const windows = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA];
  return [
    ...directories.flatMap(dir => names.map(name => join(dir, name))),
    ...windows.filter(Boolean).map(dir => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(file => existsSync(file));
}

const initialPassword = 'Temporaria-de-teste-42!';
const personalPassword = 'Nova-senha-de-teste-7!';
const hour = 3_600_000;
let time = Date.now();
const errors = [];

async function submit(page, selector, endpoint) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/' + endpoint && r.request().method() === 'POST'),
    page.locator(selector).click(),
  ]);
  const data = await response.json();
  assert.equal(response.status(), 200, endpoint + ' ' + (data.error ?? ''));
  return data;
}

async function login(page, account, password) {
  await page.locator('#email').fill(account + '@example.test');
  await page.locator('#password').fill(password);
  await submit(page, '#login-form [type=submit]', 'login');
}

async function firstAccess(browser, origin, account, viewport) {
  const context = await browser.newContext({ viewport, locale: 'pt-BR' });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.ok(await fits(), 'O login deve caber na largura da tela');
  await page.locator('#entry [data-help]').click();
  await page.locator('#guide .primary').click();
  await login(page, account, initialPassword);
  await page.reload();
  await page.locator('#new-password').waitFor();
  await page.locator('#new-password').fill(personalPassword);
  await page.locator('#confirm-password').fill(personalPassword + 'x');
  await page.locator('#change-form [type=submit]').click();
  await page.locator('#change-form .error').waitFor();
  await page.locator('#confirm-password').fill(personalPassword);
  const { user } = await submit(page, '#change-form [type=submit]', 'password');
  assert.equal(user.mustChangePassword, false);
  await page.locator('#individual').waitFor();
  assert.ok(await fits(), 'O painel deve caber na largura da tela');
  const started = await submit(page, '#clock-button', 'start');
  assert.equal(started.individual.startedAt, time);
  assert.equal(started.group.members.find(member => member.id === user.id).startedAt, time);
  return { page, id: user.id };
}

async function viewGroup(page) {
  await page.locator('[data-mode=group]').click();
  await page.locator('#members .member').first().waitFor();
  assert.equal(await page.locator('#members .member').count(), 12);
}

async function confirm(page) {
  const data = await submit(page, '#confirm', 'complaints');
  await page.locator('#confirmation').waitFor({ state: 'hidden' });
  return data;
}

async function run(browser, origin) {
  const [ana, pedro] = await Promise.all([
    firstAccess(browser, origin, 'ana', { width: 1366, height: 900 }),
    firstAccess(browser, origin, 'pedro', { width: 390, height: 844 }),
  ]);
  const a = ana.page;
  const b = pedro.page;
  time += 25 * hour;
  await a.reload();
  await a.locator('#timer').filter({ hasText: /^25:00:/ }).waitFor();
  await viewGroup(a);
  await a.locator('#timer').filter({ hasText: /^25:00:/ }).waitFor();
  const row = a.locator('#members .member').filter({ hasText: 'Pedro Lima' });
  await row.locator('.record').click();
  assert.equal(await a.getByLabel('Visibilidade no grupo').inputValue(), 'private');
  await a.getByLabel('Qual foi a reclamação? (opcional)').fill('Reclamou do atraso.');
  const proposed = await confirm(a);
  assert.deepEqual(proposed.group.history, []);
  assert.equal(proposed.group.members.find(m => m.id === pedro.id).count, 0);
  const incoming = b.locator('#suggestion-list .suggestion');
  await incoming.getByText('Reclamou do atraso.').waitFor();
  assert.equal(await b.locator('#count').innerText(), '0');
  await submit(b, '#suggestion-list [data-decision=accept]', 'suggestions/decision');
  await b.locator('#suggestions').waitFor({ state: 'hidden' });
  await b.locator('#timer').filter({ hasText: /^00:00:/ }).waitFor();
  await b.locator('#personal-history').getByText('Reclamou do atraso.').waitFor();
  await viewGroup(b);
  await b.locator('#timer').filter({ hasText: /^00:00:/ }).waitFor();
  assert.equal(await b.locator('#group-leader').innerText(), 'Ana Silva');

  await row.locator('.status time').filter({ hasText: /^00:00:/ }).waitFor();
  await row.locator('.record').click();
  await a.getByLabel('Qual foi a reclamação? (opcional)').fill('Indicação recusada.');
  await confirm(a);
  await incoming.getByText('Indicação recusada.').waitFor();
  const rejected = await submit(b, '#suggestion-list [data-decision=reject]', 'suggestions/decision');
  assert.equal(rejected.individual.count, 1);
  await b.locator('#suggestions').waitFor({ state: 'hidden' });

  time += hour;
  await b.reload();
  await b.locator('#clock-button').click();
  await b.getByLabel('Qual foi a reclamação? (opcional)').fill('Motivo individual.');
  const personal = await confirm(b);
  assert.equal(personal.individual.count, 2);
  assert.equal(personal.group.members.find(m => m.id === pedro.id).startedAt, personal.individual.startedAt);
  assert.equal(personal.group.history.length, 1);
  await b.locator('#personal-history').getByText('Motivo individual.').waitFor();
  await viewGroup(b);
  await b.locator('[data-list=activity]').click();
  await b.locator('#activity').getByText('Reclamou do atraso.').waitFor();
  assert.equal(await b.locator('#activity').getByText('Motivo individual.').count(), 0);
  assert.deepEqual(errors, []);
}

const executablePath = locateChrome();
const browser = await chromium.launch(executablePath ? { executablePath, headless: true } : { channel: 'chrome', headless: true });
try {
  const { server, close } = createApp({
    dbPath: ':memory:', initialPassword, now: () => time,
    participantsPath: new URL('../tests/participants.json', import.meta.url),
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await run(browser, 'http://127.0.0.1:' + server.address().port);
    console.log('Interface validada em duas sessões independentes no Chrome.');
  } finally {
    await new Promise(resolve => server.close(resolve));
    close();
  }
} finally {
  await browser.close();
}
