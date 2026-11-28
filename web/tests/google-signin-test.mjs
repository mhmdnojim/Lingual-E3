// Google provider responses are simulated. The browser uses real app session
// cookies and /api/me, including the g_state cookie that used to hide the login.
import assert from 'node:assert/strict';

process.env.PORT ||= '8856';
const { startServer, stopServer, openBrowser } = await import('./harness.mjs');
const base = `http://127.0.0.1:${process.env.PORT}`;
const server = await startServer({ args: ['--public'], env: {
  LB_ADMIN_EMAIL: 'owner@gmail.com', LB_REQUIRE_SUBSCRIPTION: '',
} });
let browser;
try {
  const created = await fetch(`${base}/api/signup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@gmail.com', name: 'Google Owner', password: 'secret-123' }),
  });
  assert.equal(created.status, 200);
  const user = (await created.json()).user;
  const opened = await openBrowser();
  browser = opened.browser;
  const page = opened.page;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let discardCookie = false;
  await page.evaluateOnNewDocument(() => {
    window.google = { accounts: { id: {
      initialize(config) { window.googleTestCallback = config.callback; },
      renderButton(host) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'test-google-button';
        button.textContent = 'Continue with Google';
        button.onclick = () => window.googleTestCallback({ credential: 'test-credential' });
        host.append(button);
      },
    } } };
  });
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/google/config') {
      await request.respond({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ enabled: true, clientId: 'test.apps.googleusercontent.com', nonce: 'test-nonce' }) });
    } else if (pathname === '/api/google-login') {
      // Simulate a verified Google identity by issuing the real app session using
      // this temporary test account. The production Google verifier is never bypassed.
      const { device } = JSON.parse(request.postData());
      const login = await fetch(`${base}/api/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@gmail.com', password: 'secret-123', device }),
      });
      const data = await login.json();
      assert.equal(login.status, 200);
      const headers = discardCookie ? {} : { 'Set-Cookie': login.headers.getSetCookie()[0] };
      await request.respond({ status: 200, contentType: 'application/json', headers,
        body: JSON.stringify({ ...data, created: false }) });
    } else if (pathname === '/api/google-link') {
      const body = JSON.parse(request.postData());
      assert.equal(body.adminSetupCode, '', 'connecting Google works with the default setup-code callback');
      await request.respond({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, linked: true, user }) });
    } else {
      await request.continue();
    }
  });

  const openSignIn = async () => {
    await page.goto(`${base}/web/?google_test=${Date.now()}#/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.aef?.me?.user === null);
    await page.waitForSelector('#lib-account .btn:not(.primary)', { visible: true });
    await page.evaluate(() => {
      document.cookie = 'g_state={"i_l":0,"i_ll":1795800000000}; Path=/; SameSite=Lax';
    });
    await page.click('#lib-account .btn:not(.primary)');
    await page.waitForSelector('#test-google-button', { visible: true });
  };

  await openSignIn();
  await page.click('#test-google-button');
  await page.waitForFunction(() => window.aef?.me?.user?.name === 'Google Owner');
  await page.waitForFunction(() => !document.querySelector('#lib-account').textContent.includes('Log in'));
  assert.ok(await page.$eval('#lib-account', (node) => node.textContent.includes('Google Owner')));
  assert.ok(await page.$eval('#library [data-scope="admin"]', (node) => !node.hidden));
  assert.equal(await page.evaluate(() => document.querySelector('#md-body').closest('dialog').open), false);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.aef?.me?.user?.name === 'Google Owner');
  assert.equal((await page.evaluate(async () => (await fetch('/api/me')).json())).user.id, user.id);
  console.log('PASS: Google sign-in shows the account and Admin tab and survives a reload with g_state present');

  await page.evaluate(async () => {
    const { mountGoogleButton } = await import('/web/js/google-auth.js');
    const host = document.createElement('div');
    document.body.append(host);
    await mountGoogleButton(host, { endpoint: '/api/google-link',
      onSuccess: () => { window.googleLinkFinished = true; },
      onError: (error) => { window.googleLinkError = error.message; } });
    host.querySelector('button').click();
  });
  await page.waitForFunction(() => window.googleLinkFinished || window.googleLinkError);
  assert.equal(await page.evaluate(() => window.googleLinkError), undefined);
  console.log('PASS: connecting Google from an existing account works without an owner setup code');

  await page.evaluate(async () => {
    await fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  });
  discardCookie = true;
  await openSignIn();
  await page.click('#test-google-button');
  await page.waitForFunction(() => document.querySelector('.google-auth-section').textContent.includes('session could not be saved'));
  assert.equal(await page.evaluate(() => window.aef.me.user), null);
  assert.equal(await page.evaluate(() => document.querySelector('#md-body').closest('dialog').open), true);
  assert.ok(!await page.$eval('#toast', (node) => node.textContent.includes('Logged in with Google')));
  console.log('PASS: a missing session keeps the dialog open and never reports a successful login');
  assert.deepEqual(errors, []);
} finally {
  if (browser) await browser.close();
  await stopServer(server);
}
