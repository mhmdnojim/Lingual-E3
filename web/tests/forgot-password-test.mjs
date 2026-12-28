// "Forgot password?" on a website (accounts.py, mailer.py, js/library.js forgotDialog): the link is
// on the Log in tab only; it e-mails a code (here into a file, LB_MAIL_OUTBOX); a wrong code is
// refused; the right code and a new password log the person in, and only the new password works
// then. The owner sets the website's e-mail account in Admin → API (its password never sent back)
// and sends a test e-mail. A website without an e-mail account says to ask the admin.
// Run: node web/tests/forgot-password-test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PORT ||= '8861';
const { startServer, stopServer, openBrowser, sleep } = await import('./harness.mjs');
const PORT2 = Number(process.env.PORT) + 1;
const shots = process.env.SHOTS;
const temp = mkdtempSync(path.join(os.tmpdir(), 'lb-mail-'));
const outbox = path.join(temp, 'outbox.txt');
// (the e-mails as a mail program shows them: quoted-printable lines joined and decoded)
const mails = () => (existsSync(outbox) ? readFileSync(outbox, 'utf8') : '')
  .replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

const client = (base) => {
  let cookie = '';
  return async (method, p, body) => {
    const r = await fetch(base + p, { method, redirect: 'manual',
      headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
};
const env = { LB_ADMIN_EMAIL: 'boss@example.com', LB_REQUIRE_SUBSCRIPTION: '', LB_PUBLIC_URL: 'https://books.example.com' };
const dialogText = (page) => page.$eval('#md-body', (b) => b.textContent);
const openLogin = async (page, base) => {
  await page.goto(`${base}/web/#/`, { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });  // (the same address: loaded again, to see who is logged in now)
  await page.waitForSelector('#lib-account .btn:not(.primary)', { visible: true, timeout: 15000 });
  await page.click('#lib-account .btn:not(.primary)');
  await page.waitForSelector('.lib-form input[type=email]', { visible: true, timeout: 10000 });
};

let server = await startServer({ args: ['--public'], env: { ...env, LB_MAIL_OUTBOX: outbox } });
let { browser, page } = await openBrowser({ width: 1280, height: 900 });
const errors = [];
try {
  const base = `http://127.0.0.1:${process.env.PORT}`;
  const ann = client(base), boss = client(base);
  assert.equal((await ann('POST', '/api/signup', { email: 'ann@example.com', name: 'Ann', password: 'old-secret-1' })).status, 200);
  assert.equal((await boss('POST', '/api/signup', { email: 'boss@example.com', name: 'Boss', password: 'boss-secret-1' })).status, 200);
  assert.equal((await ann('GET', '/api/me')).data.resetByMail, true);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());

  // The link: on the Log in tab, not on Create an account.
  await openLogin(page, base);
  const linkShown = () => page.$eval('.forgot-link', (b) => !b.hidden && b.offsetParent !== null);
  assert.ok(await linkShown(), 'Forgot password? on the Log in tab');
  await page.click('.seg [data-t="signup"]');
  assert.ok(!(await linkShown()), 'not on Create an account');
  await page.click('.seg [data-t="login"]');
  await page.type('.lib-form input[type=email]', 'ann@example.com');
  if (shots) await page.screenshot({ path: path.join(shots, 'forgot-1-login.png') });
  await page.click('.forgot-link');
  await page.waitForFunction(() => document.querySelector('#md-title')?.textContent === 'Forgot password', { timeout: 10000 });
  assert.equal(await page.$eval('.forgot-form input[type=email]', (i) => i.value), 'ann@example.com', 'the e-mail typed is kept');

  // The code by e-mail.
  await page.click('.forgot-form button[type=submit]');
  await page.waitForSelector('.forgot-form input[autocomplete="one-time-code"]', { visible: true, timeout: 10000 });
  assert.match(await dialogText(page), /a code is on its way.*30 minutes/);
  let code = '';
  for (let i = 0; i < 50 && !code; i++) { code = (mails().match(/Your code: (\d{8})/) || [])[1] || ''; if (!code) await sleep(100); }
  assert.ok(code, 'the e-mail with the code was sent');
  assert.match(mails(), /To: ann@example\.com/);
  assert.match(mails(), /https:\/\/books\.example\.com/);
  if (shots) await page.screenshot({ path: path.join(shots, 'forgot-2-code.png') });

  // A wrong code, then the right one.
  const wrong = `${(Number(code) + 1) % 1e8}`.padStart(8, '0');
  await page.type('.forgot-form input[autocomplete="one-time-code"]', wrong);
  await page.type('.forgot-form input[autocomplete="new-password"]', 'new-secret-2');
  await page.click('.forgot-form button[type=submit]');
  await page.waitForFunction(() => /not right, or it is too old/.test(document.querySelector('.forgot-form .form-msg')?.textContent || ''), { timeout: 10000 });
  await page.$eval('.forgot-form input[autocomplete="one-time-code"]', (i) => { i.value = ''; });
  await page.type('.forgot-form input[autocomplete="one-time-code"]', code);
  await page.click('.forgot-form button[type=submit]');
  await page.waitForFunction(() => !document.querySelector('dialog[open] .forgot-form'), { timeout: 10000 });
  const me = await page.evaluate(() => fetch('/api/me').then((r) => r.json()));
  assert.equal(me.user?.email, 'ann@example.com', 'logged in after the new password');
  await page.evaluate(() => fetch('/api/logout', { method: 'POST' }));  // (frees this device: an account has few)
  assert.equal((await client(base)('POST', '/api/login', { email: 'ann@example.com', password: 'old-secret-1' })).status, 400, 'the old password no longer works');
  assert.equal((await client(base)('POST', '/api/login', { email: 'ann@example.com', password: 'new-secret-2' })).status, 200, 'the new one does');
  assert.equal((await client(base)('POST', '/api/reset', { email: 'ann@example.com', code, password: 'third-secret-3' })).status, 400, 'the code is used up');
  const unknown = await client(base)('POST', '/api/forgot', { email: 'nobody@example.com' });
  assert.deepEqual([unknown.status, unknown.data.ok], [200, true], 'an address without an account: the same answer');

  // The owner: the website's e-mail account in Admin → API, and a test e-mail.
  await page.evaluate(() => fetch('/api/logout', { method: 'POST' }));
  await openLogin(page, base);
  await page.type('.lib-form input[type=email]', 'boss@example.com');
  await page.type('.lib-form input[type=password][required]', 'boss-secret-1');
  await page.click('.lib-form button[type=submit]');
  await page.waitForFunction(() => !document.querySelector('#library [data-scope="admin"]').hidden, { timeout: 10000 });
  await page.click('#library [data-scope="admin"]');
  await page.waitForSelector('[data-admin-tab="api"]', { timeout: 10000 });
  await page.click('[data-admin-tab="api"]');
  await page.waitForSelector('.mail-setting', { timeout: 10000 });
  await page.type('.mail-setting input[aria-label="E-mail server"]', 'smtp.example.com');
  await page.type('.mail-setting input[aria-label="E-mail address"]', 'books@example.com');
  await page.type('.mail-setting input[type=password]', 'app-pass-9876');
  await page.click('[data-save="mail"]');
  await page.waitForFunction(() => /Saved \(…9876\)/.test(document.querySelector('.mail-setting input[type=password]')?.placeholder || ''), { timeout: 10000 });
  const told = await boss('GET', '/api/admin/services');
  assert.equal(told.data.mail.host, 'smtp.example.com');
  assert.ok(!JSON.stringify(told.data).includes('app-pass'), 'the password is never sent back');
  assert.equal((await ann('GET', '/api/admin/services')).status, 401, 'Ann’s log-in from before the new password has ended');
  await page.click('.mail-setting [data-test="mail"]');
  await page.waitForFunction(() => /A test e-mail was sent to boss@example\.com/.test(document.querySelector('.mail-setting .service-said')?.textContent || ''), { timeout: 10000 });
  assert.match(mails(), /Subject: Lingua Books: a test e-mail/);
  if (shots) await page.screenshot({ path: path.join(shots, 'forgot-3-admin-mail.png'), fullPage: true });
  assert.deepEqual(errors, []);

  // A website without an e-mail account: ask the admin.
  await browser.close();
  await stopServer(server);
  server = await startServer({ port: PORT2, args: ['--public'], env });
  ({ browser, page } = await openBrowser({ width: 1280, height: 900 }));
  page.on('pageerror', (e) => errors.push(e.message));
  const base2 = `http://127.0.0.1:${PORT2}`;
  assert.equal((await client(base2)('GET', '/api/me')).data.resetByMail, false);
  const refused = await client(base2)('POST', '/api/forgot', { email: 'ann@example.com' });
  assert.deepEqual([refused.status, refused.data.mail], [400, false]);
  await openLogin(page, base2);
  await page.click('.forgot-link');
  await page.waitForFunction(() => /cannot send e-mails yet/.test(document.querySelector('#md-body')?.textContent || ''), { timeout: 10000 });
  assert.match(await dialogText(page), /Ask the website’s admin to set a new password/);
  if (shots) await page.screenshot({ path: path.join(shots, 'forgot-4-no-mail.png') });
  await page.evaluate(() => [...document.querySelectorAll('#md-body button')].find((b) => b.textContent === 'Back').click());
  await page.waitForSelector('.lib-form .forgot-link', { visible: true, timeout: 10000 });
  assert.deepEqual(errors, []);
  console.log('forgot-password-test: PASS');
} catch (err) {
  console.error('forgot-password-test: FAIL', err);
  process.exitCode = 1;
} finally {
  await browser.close();
  await stopServer(server);
  rmSync(temp, { recursive: true, force: true });
}
