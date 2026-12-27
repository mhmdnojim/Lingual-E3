// Reading a sentence aloud on phones and in browsers that cannot speak: the website's voice
// (js/website-voice.js, POST /api/say) reads instead. Simulated: a browser without speech, a phone
// whose speech says nothing at all, an iPhone (sound only from a touch), a phone that works, the
// website not reached, a computer without a Chinese voice. The server's sound is a stand-in (a WAV).
//
// Run: npm run test:phone-voice   (or: node tests/phone-voice-test.mjs)
import assert from 'node:assert/strict';
import { KnownDevices } from 'puppeteer-core';
process.env.PORT ||= '18971';
const { startServer, stopServer, openBrowser, gotoPage, sleep } = await import('./harness.mjs');

let failed = 0, passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
};

/** What /api/say answers: `ms` of a quiet tone, and its words spread over it. */
function spoken(parts, ms = 900) {
  const rate = 8000, n = Math.round(rate * ms / 1000), wav = Buffer.alloc(44 + n, 128);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) wav[44 + i] = 128 + Math.round(20 * Math.sin(i / 4));
  const words = parts.flatMap((p, k) => [...p.text.matchAll(/[\p{L}\p{N}']+/gu)].map((m) => [k, m.index, m[0].length]));
  const head = Buffer.from(JSON.stringify({ seconds: ms / 1000, words: words.map((w, i) => [Math.round(i * ms / words.length) / 1000, ...w]) }));
  const size = Buffer.alloc(4); size.writeUInt32BE(head.length);
  return Buffer.concat([size, head, wav]);
}

const KINDS = {
  none: () => { Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true }); delete window.SpeechSynthesisUtterance; },
  silent: () => { window.fakeSpeech([], () => {}); },
  // (says it speaks, as a phone with its sound switched off would; a computer with one English voice)
  works: () => {
    window.fakeSpeech([{ name: 'Samantha', lang: 'en-US', voiceURI: 'samantha', localService: true }], (u, s) => {
      setTimeout(() => { if (s.cur === u) u.onstart?.({}); }, 20);
      setTimeout(() => { if (s.cur === u) u.onboundary?.({ name: 'word', charIndex: 0 }); }, 40);
      setTimeout(() => { if (s.cur === u) { s.cur = null; s.speaking = false; u.onend?.({}); } }, 1500);
    });
  },
};
const common = () => {
  window.said = []; window.played = [];
  window.fakeSpeech = (voices, speak) => {
    const s = { speaking: false, pending: false, paused: false, cur: null, getVoices: () => voices, addEventListener() {}, resume() {},
      cancel() { this.cur = null; this.speaking = this.pending = false; },
      speak(u) { if (u.text.trim()) window.said.push(u.text); this.cur = u; this.speaking = true; speak(u, this); } };
    Object.defineProperty(window, 'speechSynthesis', { value: s, configurable: true });
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; this.volume = 1; } };
  };
};
/** An iPhone's rule: an <audio> plays only in a touch, or when it played in one before. */
const iphoneRule = () => {
  let touch = false;
  for (const t of ['touchend', 'click']) window.addEventListener(t, () => { touch = true; setTimeout(() => { touch = false; }, 0); }, true);
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (touch) this.allowed = true;
    window.played.push([this.src.slice(0, 5), !!this.allowed]);
    return this.allowed ? play.call(this) : Promise.reject(new DOMException('no touch', 'NotAllowedError'));
  };
};

const server = await startServer();
const { browser } = await openBrowser();

async function open(kind, { device = 'iPhone 13', rule = device === 'iPhone 13', answer = spoken, before = null, route = '#/1705/25' } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const p = { page, asked: [], errors: [], down: false, context };
  page.on('pageerror', (e) => p.errors.push(e.message));
  if (device) await page.emulate(KnownDevices[device]);
  await page.evaluateOnNewDocument(common);
  if (rule) await page.evaluateOnNewDocument(iphoneRule);
  await page.evaluateOnNewDocument(KINDS[kind]);
  if (before) await page.evaluateOnNewDocument(before);
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    if (new URL(r.url()).pathname !== '/api/say') { r.continue(); return; }
    const body = JSON.parse(r.postData());
    p.asked.push(body);
    if (p.down) r.respond({ status: 502, contentType: 'application/json', body: '{"error":"The website’s voice cannot be reached now."}' });
    else setTimeout(() => r.respond({ status: 200, contentType: 'application/octet-stream', body: answer(body.parts) }), 250);
  });
  await gotoPage(page, route);
  p.spot = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.hits rect[data-w]')].map((x) => x.getBoundingClientRect())
      .filter((b) => b.width > 8 && b.top > 120 && b.bottom < innerHeight * 0.45 && b.left > 0 && b.right < innerWidth);
    const b = all[3] || all[0];
    return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
  p.tap = () => (device ? page.touchscreen.tap(p.spot.x, p.spot.y) : page.mouse.click(p.spot.x, p.spot.y));
  p.state = () => page.evaluate(() => ({ state: window.aef.reader.state, pos: window.aef.reader.pos, bar: document.querySelector('#reading-label').textContent,
    toast: document.querySelector('#toast')?.textContent || '', said: window.said, played: window.played, word: document.querySelectorAll('.page .word-now, .hits .word').length,
    nosound: !document.querySelector('#reading-nosound').hidden }));
  p.until = (fn, arg, ms = 8000) => page.waitForFunction(fn, { timeout: ms }, arg);
  return p;
}

try {
  await check('a browser without speech: one tap reads by the website, sentence after sentence', async () => {
    const p = await open('none');
    await p.tap();
    await p.until(() => window.aef.reader.state === 'playing' && window.played.some(([src, ok]) => src === 'blob:' && ok));
    const first = p.asked[0];
    assert.equal(first.parts.length, 1);
    assert.equal(first.parts[0].lang, 'en');
    assert.ok(first.parts[0].text.length > 3 && first.parts[0].text.length < 400, 'one sentence at a time');
    await p.until(() => window.aef.reader.pos >= 2);
    assert.ok(p.asked.length >= 4, `the next ones are fetched ahead (${p.asked.length})`);
    assert.equal(new Set(p.asked.map((a) => a.parts[0].text)).size, p.asked.length, 'each sentence asked for once');
    assert.deepEqual(p.errors, []);
    if (process.env.SHOTS) await p.page.screenshot({ path: `${process.env.SHOTS}/phone-voice-none.png` });
    // Pause holds the sound where it is; Continue goes on, nothing is fetched again.
    await p.page.evaluate(() => window.aef.reader.pause());
    const held = await p.state(), n = p.asked.length;
    await sleep(1300);
    assert.equal((await p.state()).pos, held.pos);
    assert.match(held.bar, /^Paused/);
    await p.page.evaluate(() => window.aef.reader.resume());
    await p.until((pos) => window.aef.reader.pos > pos, held.pos);
    assert.ok(p.asked.length <= n + 2);
    // The same page again: from this device.
    await p.page.evaluate(() => window.aef.reader.stop());
    assert.equal((await p.state()).state, 'idle');
    await p.context.close();
  });

  await check('a phone whose speech says nothing: the website reads after a moment, then at once', async () => {
    const p = await open('silent', { device: 'Pixel 5' });
    await p.tap();
    await p.until(() => window.aef.reader.pos >= 1 && window.aef.reader.state === 'playing', null, 12000);
    assert.ok(p.asked.length >= 2);
    assert.deepEqual(p.errors, []);
    await p.context.close();
  });

  await check('voices, but no sound and no error: told, and the website reads', async () => {
    const p = await open('silent', { device: 'Pixel 5', before: () => window.fakeSpeech([{ name: 'English', lang: 'en_US', voiceURI: 'en', localService: true }], () => {}) });
    await p.tap();
    await sleep(1500);
    assert.equal((await p.state()).said.length, 1);
    assert.equal(p.asked.length, 0);
    await p.until(() => window.aef.reader.state === 'playing' && /website/.test(document.querySelector('#toast')?.textContent || ''), null, 8000);
    await p.until(() => window.aef.reader.pos >= 1);
    assert.equal((await p.state()).said.length, 1, 'the device is not asked again');
    await p.context.close();
  });

  await check('an iPhone that speaks: its own voice, nothing from the website; "No sound?" changes to the website', async () => {
    const p = await open('works');
    await p.tap();
    await p.until(() => window.said.length === 1);
    await sleep(400);
    const s = await p.state();
    assert.equal(p.asked.length, 0);
    assert.equal(s.played.length, 0);
    assert.equal(s.nosound, true);
    if (process.env.SHOTS) await p.page.screenshot({ path: `${process.env.SHOTS}/phone-voice-nosound.png` });
    await p.page.tap('#reading-nosound');
    await p.until(() => window.played.some(([src, ok]) => src === 'blob:' && ok) && window.aef.reader.pos >= 1);
    assert.equal((await p.state()).nosound, false);
    // In the settings: the website's voices are in the list, the one that reads is chosen; a device voice goes back.
    const list = await p.page.evaluate(async () => {
      window.aef.reader.stop();
      document.querySelector('#btn-voice').click();
      await new Promise((r) => setTimeout(r, 200));
      const s = document.querySelector('#voice-select');
      return { value: s.value, groups: [...s.querySelectorAll('optgroup')].map((g) => g.label) };
    });
    assert.match(list.value, /^web:en-US-/);
    assert.ok(list.groups.some((g) => /Website/.test(g)) && list.groups.some((g) => /Device/.test(g)), list.groups.join());
    const back = await p.page.evaluate(() => {
      const s = document.querySelector('#voice-select');
      s.value = 'samantha';
      s.dispatchEvent(new Event('change'));
      return [JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /voiceFrom$/.test(k)))), document.querySelector('#voice-select').value];
    });
    assert.deepEqual(back, ['auto', 'samantha']);
    assert.deepEqual(p.errors, []);
    await p.context.close();
  });

  await check('the website not reached and no voice here: said plainly, not "Reading" for ever', async () => {
    const p = await open('none');
    p.down = true;
    await p.tap();
    await p.until(() => window.aef.reader.state === 'idle' && /cannot be reached/.test(document.querySelector('#toast')?.textContent || ''));
    p.down = false; // (reached again: the next tap works)
    await p.tap();
    await p.until(() => window.aef.reader.pos >= 1);
    await p.context.close();
  });

  await check('the website not reached, the device can speak: the device reads', async () => {
    const p = await open('works', { before: () => localStorage.setItem('aef.voiceFrom', '"website"') });
    const key = await p.page.evaluate(async () => { const { settings } = await import('/web/js/speech.js'); settings.voiceFrom = 'website'; return settings.voiceFrom; });
    assert.equal(key, 'website');
    p.down = true;
    await p.tap();
    await p.until(() => window.said.length >= 1);
    await p.context.close();
  });

  await check('a computer with an English voice: it reads English; Chinese and a translation are read by the website', async () => {
    const p = await open('works', { device: null });
    const r = await p.page.evaluate(async () => {
      const { speech } = await import('/web/js/speech.js');
      const read = (go) => new Promise((ok) => { const words = []; const t = setTimeout(() => ok('nothing'), 6000); go({ onWord: (i) => words.push(i), onEnd: () => { clearTimeout(t); ok(words); }, onError: (e) => { clearTimeout(t); ok(e); } }); });
      const out = { en: await read((cb) => speech.speak('Hello there.', cb)), byWebsite: [speech.byWebsite('Hello'), speech.byWebsite('你好'), speech.byWebsite('', 'ar')] };
      out.zh = await read((cb) => speech.speak('你好 hello', cb));
      out.ar = await read((cb) => speech.speakTranslation('مرحبا بك', 'ar', cb));
      return out;
    });
    assert.deepEqual(r.byWebsite, [false, true, true]);
    assert.deepEqual(r.en, [0]);
    assert.deepEqual(r.zh, [0, 3]);
    assert.deepEqual(r.ar, [0, 6]);
    assert.deepEqual(p.asked.map((a) => a.parts.map((x) => x.lang)), [['zh', 'en'], ['ar']]);
    await p.context.close();
  });
} finally {
  await browser.close();
  await stopServer(server);
}
console.log(`${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
