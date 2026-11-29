// A book's own audio (web/js/recordings.js syncBookVoice, generateOfflineVoice; server /api/book-voice):
//  - a reader whose device has no voice at all gets the book's audio of the page opened, and a sentence
//    clicked plays from it (English and Chinese); the page's list says "Part of the book";
//  - audio the owner took out of the book goes away for the reader too;
//  - the owner generates with "Make it part of the book": English and Chinese in one MP3 (the "Read"
//    setting), with a Chinese voice, and the book keeps it.
// No online voice is used: the voices and the making of the MP3 are stand-ins.
// Run: node web/tests/book-voice-test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { startServer, stopServer, openBrowser, gotoPage } from './harness.mjs';

let server, browser;
try {
  server = await startServer();
  const opened = await openBrowser();
  browser = opened.browser;
  const { page } = opened;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(window.speechSynthesis, 'getVoices', { value: () => [] }); // (a phone with no voice)
  });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.url().includes('/api/voices')) return request.respond({ contentType: 'application/json', body: JSON.stringify([
      { id: 'en-US-AnaNeural', name: 'Ana', locale: 'en-US', gender: 'Female' },
      { id: 'zh-CN-YunxiNeural', name: 'Yunxi', locale: 'zh-CN', gender: 'Male' },
      { id: 'zh-CN-XiaoxiaoNeural', name: 'Xiaoxiao', locale: 'zh-CN', gender: 'Female' },
    ]) });
    request.continue();
  });

  // ---- The book's audio of page 25, made by its owner (English and Chinese).
  await gotoPage(page, '#/1705/24');
  await page.waitForFunction(() => window.aef?.views[0]?.text);
  const fixture = await page.evaluate(() => {
    const app = window.aef, p = app.book.pages.find((x) => String(x.n) === '25');
    return { book: app.book.slug, bookId: app.book.id, bookType: app.book.type, page: '25', path: p.path };
  });
  const rid = 'r20261130-101500-0a1b';
  const folder = path.join(server.data, 'library', 'book-voice', fixture.book);
  const rec = { ...fixture, id: rid, created: '2026-11-30T10:15:00', title: 'Ana English + Xiaoxiao Chinese · p.25 offline',
    voice: 'en-US-AnaNeural', voiceName: 'Ana', zhVoice: 'zh-CN-XiaoxiaoNeural', zhVoiceName: 'Xiaoxiao', languageMode: 'both',
    offlineVoiceOnly: true, rate: 0, gap: 0, duration: 2, file: `/web/recordings/${rid}.mp3`, sentences: [] };
  // (its sentences: those of page 25, read when it is shown)
  await page.evaluate(async () => { await window.aef.go('1705', '25'); await window.aef.pageReady; });
  rec.sentences = await page.evaluate(() => {
    const v = window.aef.views[0];
    return v.text.sent.slice(0, 2).map(([a, b], i) => ({ path: v.page.path, a, b, text: v.text.text(a, b), start: i, end: i + 1,
      words: v.text.words.slice(a, b).map(() => [i, i + 1]) }));
  });
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, rid + '.json'), JSON.stringify(rec));
  writeFileSync(path.join(folder, rid + '.mp3'), Buffer.from('ID3 the book audio'));
  await page.evaluate(async () => { window.aef.recordings.bookVoice.clear(); // (the list is asked again after a minute)
    await window.aef.go('1705', '24'); await window.aef.pageReady; await window.aef.go('1705', '25'); await window.aef.pageReady; });
  await page.waitForFunction((id) => window.aef.recordings.offlineItems.get(id)?.bookVoice, { timeout: 10000 }, rid);
  assert.equal(await page.evaluate((id) => window.aef.recordings.offlineItems.get(id).blob.size, rid), 'ID3 the book audio'.length);
  await page.waitForFunction((id) => document.querySelector(`.page-offline-item[data-id="${id}"] .page-offline-status`)?.textContent === 'Part of the book', {}, rid);
  const played = await page.evaluate(async () => {
    const r = window.aef.recordings, view = window.aef.views[0], [a, b] = view.text.sent[0];
    const original = r.playFrom; let id = null;
    r.playFrom = (found) => { id = found.rec.id; };
    try { await r.playOfflineForUnit(view, { a, b, mode: 'sentence' }, false); } finally { r.playFrom = original; }
    return id;
  });
  assert.equal(played, rid, 'a sentence clicked plays from the book audio, with no voice on the device');
  console.log('PASS: a reader with no voice gets the book audio of the page and plays it');

  // ---- Taken out of the book: it goes away here too.
  rmSync(folder, { recursive: true, force: true });
  await page.evaluate(async () => { window.aef.recordings.bookVoice.clear(); await window.aef.go('1705', '24'); await window.aef.pageReady;
    await window.aef.go('1705', '25'); await window.aef.pageReady; });
  await page.waitForFunction((id) => !window.aef.recordings.offlineItems.has(id), { timeout: 10000 }, rid);
  console.log('PASS: audio taken out of the book goes away for the reader');

  // ---- The owner generates English and Chinese, part of the book.
  await page.exposeFunction('makeMp3', (body) => { // (the server's making of the MP3, in the owner's own folder)
    const id = 'r20261130-101600-0c2d', own = path.join(server.data, 'recordings');
    mkdirSync(own, { recursive: true });
    const made = { ...body, id, created: '2026-11-30T10:16:00', duration: 2, file: `/web/recordings/${id}.mp3`,
      sentences: body.sentences.map((s, i) => ({ ...s, start: i, end: i + 1 })) };
    writeFileSync(path.join(own, id + '.json'), JSON.stringify(made));
    writeFileSync(path.join(own, id + '.mp3'), Buffer.from('ID3 made'));
    return made;
  });
  const made = await page.evaluate(async () => {
    const r = window.aef.recordings, view = window.aef.views[0];
    const { settings } = await import('/web/js/speech.js');
    settings.languageMode = 'both';
    document.querySelector('#offline-share').checked = true;
    let body = null;
    r.create = async (b) => { body = b; const m = await window.makeMp3(b); return { ...m, count: m.sentences.length }; };
    r.collectOfflineSentences = async () => [
      { view, path: view.page.path, a: 0, b: 2, text: 'Hello there.', words: ['Hello', 'there.'] },
      { view, path: view.page.path, a: 2, b: 4, text: '你好。', words: ['你好。'] }];
    await r.generateOfflineVoice({ name: 'Ana', voiceURI: 'x', lang: 'en-US', localService: false }, 'page');
    // (the voice of the device does not matter here: the matching voice is given)
    return { body, status: document.querySelector('#offline-status').textContent };
  }).catch((e) => ({ error: e.message }));
  assert.ok(made.body, `generated (${JSON.stringify(made)})`);
  assert.equal(made.body.languageMode, 'both', 'English and Chinese in one MP3');
  assert.equal(made.body.zhVoice, 'zh-CN-XiaoxiaoNeural', 'a Chinese voice is chosen');
  assert.equal(made.body.sentences.length, 2);
  assert.match(made.status, /Part of the book/);
  const kept = readdirSync(folder);
  assert.ok(kept.includes('r20261130-101600-0c2d.mp3') && kept.includes('r20261130-101600-0c2d.json'), `the book keeps it (${kept})`);
  assert.equal(existsSync(path.join(server.data, 'recordings', 'r20261130-101600-0c2d.mp3')), false, 'the owner’s own copy is not kept');
  assert.equal(await page.evaluate(() => window.aef.recordings.offlineItems.get('r20261130-101600-0c2d')?.bookVoice), true);
  assert.deepEqual(errors, [], errors.join(' ; '));
  console.log('PASS: the owner generates English and Chinese audio that the book keeps');
} finally {
  await browser?.close();
  await stopServer(server);
}
