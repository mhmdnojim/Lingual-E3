// Phones (web/js/main.js, web/js/speech.js), at iPhone size with a stand-in for the phone's voices:
//  - the panel at the bottom has a fold button: it folds the panel (only its tabs stay) and opens it again;
//  - the first touch lets the page speak (a silent, empty sentence: an iPhone and Android need it);
//  - a sentence asked for while another is being read is still read (a moment later, not dropped).
// Run: node web/tests/phone-sheet-speech-test.mjs
import assert from 'node:assert/strict';
import { KnownDevices } from 'puppeteer-core';

process.env.PORT ||= '18972';
const { startServer, stopServer, openBrowser, gotoPage, sleep } = await import('./harness.mjs');

let server, browser;
try {
  server = await startServer();
  ({ browser } = await openBrowser());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.emulate(KnownDevices['iPhone 13']);
  // (the phone's voices: each sentence "spoken" for 300 ms; what was said is kept)
  await page.evaluateOnNewDocument(() => {
    window.__said = [];
    const voice = { name: 'Samantha', lang: 'en-US', voiceURI: 'samantha', localService: true, default: true };
    const synth = {
      speaking: false, pending: false, paused: false, current: null,
      getVoices: () => [voice], addEventListener() {}, resume() {},
      cancel() { this.current = null; this.speaking = false; },
      speak(u) {
        window.__said.push({ text: u.text, volume: u.volume ?? 1 });
        this.current = u; this.speaking = true;
        setTimeout(() => { if (this.current !== u) return; u.onstart?.({}); }, 10);
        setTimeout(() => { if (this.current !== u) return; this.speaking = false; this.current = null; u.onend?.({}); }, 300);
      },
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.volume = 1; } };
  });
  await gotoPage(page, '#/1705/25');

  // ---- The fold button.
  assert.ok(await page.$eval('#sheet-fold', (b) => !!b.offsetParent), 'the fold button is shown on a phone');
  await page.tap('#sheet-fold');
  await sleep(150);
  assert.equal(await page.evaluate(() => document.body.classList.contains('panel-closed')), true, 'it folds the panel');
  assert.equal(await page.$eval('#sheet-fold', (b) => b.getAttribute('aria-label')), 'Open the panel');
  assert.ok(await page.$eval('.panel .tabs', (t) => !!t.offsetParent), 'the tabs stay');
  await page.tap('#sheet-fold');
  await sleep(150);
  assert.equal(await page.evaluate(() => document.body.classList.contains('panel-closed')), false, 'and opens it again');
  assert.equal(await page.$eval('#sheet-fold', (b) => b.getAttribute('aria-label')), 'Fold the panel');

  // ---- The first touch lets the page speak: a silent, empty sentence.
  const first = await page.evaluate(() => window.__said[0]);
  assert.deepEqual(first, { text: ' ', volume: 0 }, `the first touch says a silent, empty sentence (${JSON.stringify(first)})`);

  // ---- A sentence asked for while another is being read is still read.
  const said = await page.evaluate(async () => {
    const { speech } = await import('./js/speech.js');
    window.__said.length = 0;
    const ends = [];
    speech.speak('The first sentence.', { onEnd: () => ends.push(1) });
    await new Promise((r) => setTimeout(r, 50));
    speech.speak('The second sentence.', { onEnd: () => ends.push(2) }); // (the first one is still being read)
    await new Promise((r) => setTimeout(r, 700));
    return { texts: window.__said.map((s) => s.text), ends };
  });
  assert.deepEqual(said.texts, ['The first sentence.', 'The second sentence.'], JSON.stringify(said));
  assert.deepEqual(said.ends, [2], 'the second one is read to its end');
  assert.deepEqual(errors, [], errors.join(' ; '));
  console.log('PASS: phone: fold button folds and opens the panel; the first touch lets the page speak; a sentence asked for during another is read');
} finally {
  await browser?.close();
  stopServer(server);
}
