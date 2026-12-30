// Adding a book's recordings again (js/library.js mediaBox): only those the book has not got yet are sent
// (a folder with a few new units added sends only those); the same files again send nothing; Stop stops
// sending (the file being sent is not kept), and adding them again sends the rest.
// Run: node web/tests/media-add-test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PORT ||= '18774';
const { startServer, stopServer, openBrowser, sleep } = await import('./harness.mjs');
const base = `http://127.0.0.1:${process.env.PORT}`;
const server = await startServer();
let browser;
try {
  const j = async (method, p, body, raw) => (await fetch(base + p, { method,
    headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
    body: raw || (body !== undefined ? JSON.stringify(body) : undefined) })).json();
  // A finished book with two recordings already.
  const book = await j('POST', '/api/books', { kind: 'text', title: 'Word list' });
  await j('PUT', `/api/books/${book.id}/source/text`, undefined, Buffer.from(JSON.stringify({ text: 'Unit 1\n\n1. hello\n\n2. goodbye' })));
  await j('POST', `/api/books/${book.id}/make`, {});
  for (let i = 0; ; i++) {
    if ((await j('GET', `/api/books/${book.id}/job`)).status === 'ready') break;
    if (i > 300) throw new Error('the book was not made');
    await sleep(200);
  }
  const wav = Buffer.alloc(44 + 800); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 800, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
  wav.write('data', 36); wav.writeUInt32LE(800, 40);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'media-add-'));
  const file = (name, k) => { const f = path.join(dir, name); writeFileSync(f, Buffer.concat([wav, Buffer.from([k])])); return f; };
  const names = ['1. hello.wav', '2. goodbye.wav', '3. thanks.wav', '4. please.wav', '5. sorry.wav'];
  const files = names.map((n, k) => file(n, k));
  for (const k of [0, 1]) await j('PUT', `/api/books/${book.id}/tracks?name=${encodeURIComponent(names[k])}`, undefined, Buffer.concat([wav, Buffer.from([k])]));

  const opened = await openBrowser({ width: 1100, height: 900 });
  browser = opened.browser;
  const page = opened.page;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Each recording sent is counted; while `hold` the sending of one waits (to press Stop meanwhile).
  let sent = [], hold = false;
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (r.method() === 'PUT' && u.pathname.endsWith('/tracks') && u.searchParams.get('name')) {
      if (hold) return; // (never answered: Stop cancels it)
      sent.push(u.searchParams.get('name'));
    }
    r.continue().catch(() => {});
  });
  await page.goto(base + '/web/#/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.aef?.library);
  await page.evaluate(async (id) => window.aef.library.settings(await (await fetch(`/api/books/${id}`)).json()), book.id);
  await page.waitForFunction(() => /2 recordings/.test(document.querySelector('.media-box')?.textContent || ''), { timeout: 10000 });
  const state = () => page.$eval('.media-box > .hint', (e) => e.textContent);
  const choose = async (list) => (await page.$('.media-box input[type=file]:not([webkitdirectory])')).uploadFile(...list);
  const idle = () => page.waitForFunction(() => !document.querySelector('.media-add-files').disabled, { timeout: 20000 });

  // 1. The two in the book and a new one: only the new one is sent.
  await choose(files.slice(0, 3));
  await page.waitForFunction(() => /3 recordings/.test(document.querySelector('.media-box > .hint')?.textContent || ''), { timeout: 20000 });
  await idle();
  assert.deepEqual(sent, ['3. thanks.wav']);
  assert.match(await state(), /1 new recording added; 2 were in the book already and were not sent again\./);

  // 2. The same again: nothing is sent.
  sent = [];
  await choose(files.slice(0, 3));
  await page.waitForFunction(() => /nothing was sent/.test(document.querySelector('.media-box > .hint')?.textContent || ''), { timeout: 20000 });
  await idle();
  assert.deepEqual(sent, []);
  assert.match(await state(), /All 3 recordings are in the book already: nothing was sent\./);

  // 3. Two new ones, and Stop while the first is being sent: none is kept; the buttons work again.
  hold = true;
  await choose([files[0], files[3], files[4]]);
  await page.waitForSelector('[data-role=media-stop]', { timeout: 10000 });
  assert.match(await state(), /Adding 1 of 2 \(1 already in the book: not sent again\): 4\. please\.wav/);
  assert.equal(await page.$eval('.media-add-folder', (b) => b.disabled), true, 'no other adding meanwhile');
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'media-stop.png') });
  await page.click('[data-role=media-stop]');
  await page.waitForFunction(() => /Stopped: 0 of 2 sent/.test(document.querySelector('.media-box > .hint')?.textContent || ''), { timeout: 10000 });
  await idle();
  assert.equal(await page.$('[data-role=media-stop]'), null, 'Stop goes away');
  assert.equal((await j('GET', `/api/books/${book.id}/tracks`)).files, 3, 'the one stopped is not in the book');

  // 4. Added again: the rest is sent.
  hold = false; sent = [];
  await choose([files[0], files[3], files[4]]);
  await page.waitForFunction(() => /5 recordings/.test(document.querySelector('.media-box > .hint')?.textContent || ''), { timeout: 20000 });
  await idle();
  assert.deepEqual(sent, ['4. please.wav', '5. sorry.wav']);
  assert.match(await state(), /2 new recordings added; 1 was in the book already and was not sent again\./);
  assert.deepEqual(errors, []);
  console.log('PASS adding recordings: only those not in the book are sent; the same again sends nothing; Stop stops sending and the rest is sent later');
} finally {
  await browser?.close();
  await stopServer(server);
}
