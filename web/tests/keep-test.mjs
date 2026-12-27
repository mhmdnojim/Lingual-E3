// What was opened is kept on the device (js/keep.js, sw.js): a book open for 10 seconds is downloaded
// (words, pictures, translations, sounds); opened again, the app, the library, the book and its pages
// are shown without waiting for the network, then what changed on the server follows; it all works
// offline; a correction is never shown old after it was saved; a new version of the app comes by
// itself; switched off or logged out, nothing stays.
// Run: node web/tests/keep-test.mjs
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.PORT ||= '8836';
const { startServer, stopServer, openBrowser, sleep } = await import('./harness.mjs');
const base = `http://127.0.0.1:${process.env.PORT}`;
const here = path.dirname(fileURLToPath(import.meta.url));
let failed = 0, passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}\n   ${String(e.stack).split('\n').filter((l) => /keep-test/.test(l)).slice(0, 2).join(' ')}`); } };

const client = () => {
  let cookie = '';
  return async (method, p, body, raw) => {
    const r = await fetch(base + p, { method, redirect: 'manual',
      headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
      body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
};
const until = async (fn, ms = 20000, what = 'waiting') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`); await sleep(150); } };

const env = { LB_ADMIN_EMAIL: 'boss@example.com', LB_REQUIRE_SUBSCRIPTION: '1', LB_ADMIN_SETUP_TOKEN: 'owner-code-1', LB_PUBLIC_URL: 'https://books.example.com' };
const first = await startServer({ args: ['--public'], env });
let server = first;
/** The server stopped (the website not reached), and started again with the same books. */
const down = async () => { server.kill(); await sleep(700); };
const up = async () => {
  const at = (d) => path.join(first.data, d);
  server = await startServer({ args: ['--public'], env: { ...env, AEF_EDITS_DIR: at('edits'), AEF_RECORDINGS_DIR: at('recordings'), AEF_WORDS_DIR: at('words'), AEF_TRANSLATIONS_DIR: at('translations'),
    AEF_TRANSCRIPTS_DIR: at('transcripts'), LB_DATA_DIR: at('library'), AEF_CONFIG_FILE: at('server-config.json') } });
};
const { browser, page } = await openBrowser({ width: 1200, height: 850 });
const errors = [];
let asked = [];
try {
  const boss = client();
  await boss('POST', '/api/signup', { email: 'boss@example.com', name: 'Boss', password: 'secret-123', adminSetupCode: 'owner-code-1' });
  const book = (await boss('POST', '/api/books', { kind: 'text', title: 'Kept lesson' })).data;
  const text = Array.from({ length: 60 }, (_, i) => `Sentence number ${i + 1} of this lesson is here. It is followed by another one about the weather in spring.`).join('\n\n');
  await boss('PUT', `/api/books/${book.id}/source/text`, undefined, Buffer.from(JSON.stringify({ text })));
  await boss('POST', `/api/books/${book.id}/make`, {});
  await until(async () => (await boss('GET', `/api/books/${book.id}/job`)).data.status === 'ready', 60000, 'the book made');
  await boss('PUT', `/api/books/${book.id}`, { visibility: 'public', license: 'own' });
  // A sound on page 1 (a very short MP3 of silent frames).
  const mp3 = Buffer.concat(Array.from({ length: 120 }, () => Buffer.concat([Buffer.from([0xff, 0xf3, 0x64, 0xc4]), Buffer.alloc(140)])));
  await boss('PUT', `/api/books/${book.id}/tracks?name=${encodeURIComponent('01-Track 1.mp3')}`, undefined, mp3);
  const track = (await boss('GET', `/api/books/${book.id}/tracks`)).data.items?.[0];
  const put = track && await boss('POST', `/api/books/${book.id}/buttons/1`, { file: track.file, x: 100, y: 100 });
  const full = (await boss('GET', `/api/books/${book.id}`)).data;
  const pages = full.pages.length, sound = full.pages.flatMap((p) => p.a || [])[0]?.src;
  console.log(`(the book: ${pages} pages; its sound: ${sound || JSON.stringify([track, put])})`);
  assert.ok(pages >= 3 && sound, 'a book with pages and a sound');

  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  // The translator: a stand-in (the sentence between brackets).
  await page.setRequestInterception(true);
  page.on('request', async (r) => {
    const u = new URL(r.url());
    asked.push(`${r.method()} ${u.pathname}${u.search}`);
    if (u.pathname === '/api/translate') {
      const b = JSON.parse(r.postData());
      asked.push(`translate ${b.page} ${b.keep ? 'keep' : 'shown'}`);
      r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ translations: b.paragraphs.map((p) => p.map((s) => `[${s}]`)), fetched: 1, missing: 0, none: [] }) }).catch(() => {});
      return;
    }
    r.continue().catch(() => {});
  });
  const pageShown = () => page.waitForFunction(() => { const i = document.querySelector('.page-img'); return i && i.naturalWidth > 0 && window.aef?.views?.[0]?.text; }, { timeout: 20000 });
  await page.goto(`${base}/web/#/`, { waitUntil: 'load' });
  await page.waitForSelector('#lib-account .btn:not(.primary)', { visible: true, timeout: 15000 });
  await page.click('#lib-account .btn:not(.primary)');
  await page.waitForSelector('.lib-form input[type=email]', { visible: true });
  await page.type('.lib-form input[type=email]', 'boss@example.com');
  await page.type('.lib-form input[type=password][required]', 'secret-123');
  await page.click('.lib-form button[type=submit]');
  await page.waitForFunction(() => window.aef?.me?.user, { timeout: 10000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.evaluate(() => { localStorage.setItem('aef3.trLang', '"ar"'); });

  await check('a book open for 10 seconds is downloaded: words, pictures, translations, sounds', async () => {
    await page.goto(`${base}/web/?a#/${book.id}/1`, { waitUntil: 'load' });
    await pageShown();
    await sleep(3000);
    assert.equal(await page.evaluate((id) => caches.match(`/api/text/${id}/p3`).then(Boolean), book.id), false, 'not before 10 seconds');
    await until(() => page.evaluate((id) => Boolean(JSON.parse(localStorage.getItem('aef3.keptBooks') || '{}')[id]?.done), book.id), 60000, 'kept');
    const there = await page.evaluate(async (full, sound) => {
      const has = async (u) => Boolean(await caches.match(u));
      const out = { words: 0, pictures: 0, thumbs: 0 };
      for (const p of full.pages) { out.words += await has(`/api/text/${full.id}/${p.path}`); out.pictures += await has(p.img); out.thumbs += await has(p.thumb); }
      out.sound = await has(sound);
      out.search = await has(`/api/search/${full.id}`);
      return out;
    }, full, sound);
    assert.deepEqual(there, { words: pages, pictures: pages, thumbs: pages, sound: true, search: true });
    const tr = new Set(asked.filter((a) => /^translate p\d+ keep/.test(a)).map((a) => a.split(' ')[1]));
    assert.equal(tr.size, pages, `every page translated once (${[...tr]})`);
    assert.equal(await page.$eval('#keep-chip', (p) => p.hidden), true, 'the sign goes when it is done');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/keep-done.png` });
  });

  await check('opened again: the app, the book, its words and a translation are there before the server answers', async () => {
    await until(() => page.evaluate(() => caches.keys().then((k) => k.some((x) => x.startsWith('lingua-app-')))), 30000, 'the app kept');
    await page.evaluate(() => { localStorage.setItem('aef3.trOn', 'true'); });
    await down();
    const t = Date.now();
    await page.goto(`${base}/web/?b#/${book.id}/3`, { waitUntil: 'domcontentloaded' });
    await pageShown();
    const ms = Date.now() - t;
    console.log(`  (page 3 on the screen after ${ms} ms, the server not answering)`);
    assert.ok(ms < 5000);
    await page.waitForFunction(() => /\[Sentence number/.test(document.querySelector('#text-view')?.textContent || ''), { timeout: 8000 });
    assert.equal(await page.evaluate(() => window.aef.me.user.name), 'Boss');
    const heard = await page.evaluate((s) => fetch(s, { headers: { Range: 'bytes=0-99' } }).then((r) => [r.status, r.headers.get('Content-Range')]), sound);
    assert.deepEqual(heard, [206, `bytes 0-99/${mp3.length}`]);
    await page.evaluate(() => window.aef.goHome());
    await page.waitForFunction(() => /Kept lesson/.test(document.querySelector('#lib-body')?.textContent || ''), { timeout: 5000 });
  });

  await check('the server reached again: what was corrected elsewhere meanwhile is shown', async () => {
    await up();
    const doc = (await boss('GET', `/api/text/${book.id}/p3`)).data;
    doc.words[0][4] = 'Corrected';
    assert.equal((await boss('PUT', `/api/text/${book.id}/p3`, doc)).status, 200);
    await page.goto(`${base}/web/?c#/${book.id}/3`, { waitUntil: 'load' });
    await pageShown();
    await page.waitForFunction(() => /Corrected/.test(document.querySelector('#text-view')?.textContent || ''), { timeout: 10000 });
  });

  await check('a correction made here: the old words are not shown again', async () => {
    await page.evaluate(() => window.aef.editor.start());
    await page.waitForFunction(() => window.aef.editor.active, { timeout: 8000 });
    await page.evaluate(() => { const v = window.aef.views[0]; v.doc.words[1][4] = 'Mended'; v.applyDoc(v.doc, true); return window.aef.editor.save(v); });
    await page.evaluate(() => window.aef.editor.stop());
    const shown = [];
    await page.exposeFunction('noteText', (t) => shown.push(t));
    await page.evaluate(() => window.aef.go(window.aef.book.id, '4'));
    await pageShown();
    await page.evaluate(() => window.aef.go(window.aef.book.id, '3').then(() => window.aef.pageReady).then(() => window.noteText(window.aef.views[0].doc.words.slice(0, 2).map((w) => w[4]).join(' '))));
    assert.deepEqual(shown, ['Corrected Mended']);
  });

  await check('opened the second time: nothing is downloaded again', async () => {
    asked = [];
    await page.goto(`${base}/web/?d#/${book.id}/1`, { waitUntil: 'load' });
    await pageShown();
    await until(() => page.evaluate((id) => { const k = JSON.parse(localStorage.getItem('aef3.keptBooks'))[id]; return k.done && k.words === window.aef.book.textsVersion; }, book.id), 40000, 'looked through again');
    const again = asked.filter((a) => /^translate/.test(a));
    assert.ok(again.length <= 1, `only the page corrected is translated again: ${again}`);
  });

  await check('a new version of the app: downloaded in the background, shown by itself', async () => {
    const file = path.resolve(here, '..', 'js', 'zz-keep-test.js');
    const before = await page.evaluate(() => caches.keys().then((k) => k.find((x) => x.startsWith('lingua-app-'))));
    writeFileSync(file, '// (a test: web/tests/keep-test.mjs)\n');
    try {
      await sleep(5500); // (the server looks at its files every 5 seconds; the worker asks at most every 20)
      await page.evaluate(() => navigator.serviceWorker.ready);
      await sleep(16000);
      let loads = 0;
      page.on('load', () => { loads++; });
      await page.goto(`${base}/web/?e#/${book.id}/2`, { waitUntil: 'load' });
      await until(() => page.evaluate((old) => caches.keys().then((k) => { const mine = k.filter((x) => x.startsWith('lingua-app-')); return mine.length === 1 && mine[0] !== old; }), before).catch(() => false), 30000, 'the new version kept');
      await until(() => loads >= 2, 10000, 'opened again by itself');
      await pageShown();
      assert.equal(await page.evaluate(() => window.aef.views[0].page.n), '2');
      // Touched already: offered, not forced.
      writeFileSync(file, '// (a test: web/tests/keep-test.mjs, changed)\n');
      await page.mouse.click(600, 400);
      await page.evaluate(() => { window.mark = 1; });
      await sleep(21000);
      await page.evaluate(() => fetch('/web/index.html')); // (the worker looks again)
      await page.waitForSelector('#new-version', { visible: true, timeout: 20000 });
      assert.equal(await page.evaluate(() => window.mark), 1);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/keep-new-version.png` });
    } finally { rmSync(file, { force: true }); }
  });

  await check('removed in the settings; switched off: nothing is downloaded', async () => {
    await page.goto(`${base}/web/?f#/${book.id}/1`, { waitUntil: 'load' });
    await pageShown();
    const r = await page.evaluate(async (id) => {
      window.aef.openSettings('screen');
      await new Promise((ok) => setTimeout(ok, 500));
      const said = document.querySelector('#keep-info').textContent, seen = !document.querySelector('#keep-part').hidden;
      document.querySelector('#keep-on').click();
      document.querySelector('#keep-remove').click();
      await new Promise((ok) => setTimeout(ok, 1500));
      return [seen, said, Boolean(await caches.match(`/api/text/${id}/p5`)), localStorage.getItem('aef3.keepBooks'), localStorage.getItem('aef3.keptBooks')];
    }, book.id);
    assert.equal(r[0], true);
    assert.match(r[1], /^1 book on this device/);
    assert.deepEqual(r.slice(2), [false, 'false', '{}']);
    await sleep(12000);
    assert.equal(await page.evaluate((id) => caches.match(`/api/text/${id}/p5`).then(Boolean), book.id), false);
  });

  await check('logged out: nothing of the books stays on the device', async () => {
    await page.evaluate(() => fetch('/api/logout', { method: 'POST' }));
    await page.goto(`${base}/web/?g#/`, { waitUntil: 'load' });
    await until(() => page.evaluate(async (id) => !window.aef?.me?.user && !(await caches.match(`/api/books/${id}`)) && !(await caches.match('/api/me')), book.id).catch(() => false), 15000, 'emptied');
  });
} catch (err) {
  failed++;
  console.log('FAIL', err.stack);
} finally {
  await browser.close();
  await stopServer(server);
  if (server !== first) rmSync(first.data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (errors.length) { failed++; console.log('FAIL page errors', errors); }
console.log(`${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
