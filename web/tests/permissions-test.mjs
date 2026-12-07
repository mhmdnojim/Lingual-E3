// The Permissions tab of the Admin page (web/access.py, js/admin-permissions.js): the owner chooses accounts
// (or everyone) and allows or denies each permission; the server then refuses what is denied — sharing by link,
// sharing with everyone, the conversation tutor — for those accounts only, and "As for everyone" gives it back.
// Run: node web/tests/permissions-test.mjs
import assert from 'node:assert/strict';

process.env.PORT ||= '18992';
const { startServer, stopServer, openBrowser, sleep } = await import('./harness.mjs');
const base = `http://127.0.0.1:${process.env.PORT}`;

const client = () => {
  let cookie = '';
  return async (method, p, body) => {
    const r = await fetch(base + p, { method, redirect: 'manual',
      headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', Origin: base },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
};

const server = await startServer({ args: ['--public'], env: {
  LB_ADMIN_EMAIL: 'boss@example.com', LB_REQUIRE_SUBSCRIPTION: '', LB_ADMIN_SETUP_TOKEN: 'owner-code-1' } });
const { browser, page } = await openBrowser({ width: 1400, height: 1000 });
const errors = [];
try {
  const boss = client(), ann = client(), bob = client();
  await boss('POST', '/api/signup', { email: 'boss@example.com', name: 'Boss', password: 'secret-123', adminSetupCode: 'owner-code-1' });
  await ann('POST', '/api/signup', { email: 'ann@example.com', name: 'Ann', password: 'secret-123' });
  await bob('POST', '/api/signup', { email: 'bob@example.com', name: 'Bob', password: 'secret-123' });
  const ids = Object.fromEntries((await boss('GET', '/api/admin/users')).data.users.map((u) => [u.name, u.id]));
  assert.equal((await ann('GET', '/api/admin/permissions')).status, 403, 'a user cannot see or change permissions');
  assert.equal((await ann('POST', '/api/admin/permissions', { users: [ids.Ann], changes: { share_links: true } })).status, 403);
  const matrix = (await boss('GET', '/api/admin/permissions')).data;
  assert.deepEqual(matrix.users.map((u) => u.name).sort(), ['Ann', 'Bob'], 'accounts that are not admins');
  for (const key of ['add_books', 'share_links', 'public_books', 'assistant', 'my_audio']) assert.ok(matrix.features.some((f) => f.key === key), key);

  const tap = (sel) => page.evaluate((q) => document.querySelector(q).click(), sel);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${base}/web/#/`, { waitUntil: 'load' });
  await page.waitForSelector('#lib-account .btn:not(.primary)', { visible: true, timeout: 15000 });
  await page.click('#lib-account .btn:not(.primary)');
  await page.waitForSelector('.lib-form input[type=email]', { visible: true });
  await page.type('.lib-form input[type=email]', 'boss@example.com');
  await page.type('.lib-form input[type=password][required]', 'secret-123');
  await page.click('.lib-form button[type=submit]');
  await page.waitForFunction(() => !document.querySelector('#library [data-scope="admin"]').hidden, { timeout: 10000 });
  await page.click('#library [data-scope="admin"]');
  await page.waitForSelector('[data-admin-tab="permissions"]');
  await page.click('[data-admin-tab="permissions"]');
  await page.waitForSelector('.perm-people input[type=checkbox]', { timeout: 10000 });

  // ---- Choose Ann and Bob; deny sharing by link for both.
  await tap('.perm [data-act="all"]');
  assert.match(await page.$eval('.perm-what h3', (n) => n.textContent), /2 chosen accounts/);
  const row = (key) => `.perm-row[data-feature="${key}"]`;
  const press = (key, what) => tap(`${row(key)} [data-set="${what}"]`);
  await press('share_links', 'false');
  await page.waitForFunction((sel) => /Denied/.test(document.querySelector(sel + ' .perm-state')?.textContent || ''), {}, row('share_links'));
  const me = async (c) => (await c('GET', '/api/me')).data.features;
  assert.equal((await me(ann)).share_links, false);
  assert.equal((await me(bob)).share_links, false);
  assert.equal((await me(ann)).add_books, true, 'only that one');
  const book = (await ann('POST', '/api/books', { kind: 'text', title: 'Ann text' })).data;
  assert.equal((await ann('POST', `/api/books/${book.id}/share-link`, {})).status, 403, 'the server refuses the link');
  console.log('PASS: denied for the chosen accounts; the server refuses it');

  // ---- Bob only: back to "as for everyone"; the others deny.
  await tap('.perm [data-act="clear"]');
  await tap(`.perm-people input[data-user="${ids.Bob}"]`);
  assert.match(await page.$eval('.perm-what h3', (n) => n.textContent), /Permissions of Bob/);
  await press('share_links', 'null');
  await page.waitForFunction((sel) => /as for everyone/.test(document.querySelector(sel + ' .perm-state')?.textContent || ''), {}, row('share_links'));
  assert.equal((await me(bob)).share_links, true, 'Bob has it again');
  assert.equal((await me(ann)).share_links, false, 'Ann not');
  await press('public_books', 'false');
  await press('assistant', 'false');
  await page.waitForFunction((sel) => /Denied/.test(document.querySelector(sel + ' .perm-state')?.textContent || ''), {}, row('assistant'));
  const bobBook = (await bob('POST', '/api/books', { kind: 'text', title: 'Bob text' })).data;
  const shared = await bob('PUT', `/api/books/${bobBook.id}`, { visibility: 'public' });
  assert.equal(shared.status, 403, 'sharing with everyone is refused');
  assert.match(shared.data.error, /switched off sharing books with everyone/);
  assert.equal((await bob('POST', '/api/assistant-token', {})).status, 403, 'the tutor is refused');
  const annShare = await ann('PUT', `/api/books/${book.id}`, { visibility: 'public' });
  assert.notEqual(annShare.status, 403, 'Ann may still ask to share it (it is not ready yet: another answer)');
  console.log('PASS: one account only; sharing with everyone and the tutor refused');

  // ---- Everyone: allow all, the accounts' own settings stay first.
  await tap('.perm [data-scope="everyone"]');
  await page.waitForFunction(() => /for everyone/.test(document.querySelector('.perm-what h3')?.textContent || ''));
  await press('add_books', 'false');
  await page.waitForFunction((sel) => /Denied/.test(document.querySelector(sel + ' .perm-state')?.textContent || ''), {}, row('add_books'));
  assert.equal((await me(ann)).add_books, false, 'the default for everyone');
    await boss('POST', '/api/admin/permissions', { users: 'everyone', changes: { add_books: null } });
  assert.equal((await me(ann)).add_books, true, 'back on');
  assert.deepEqual(errors, [], errors.join(' ; '));
  console.log('PASS: permissions for everyone');
} finally {
  await browser?.close();
  await stopServer(server);
}
