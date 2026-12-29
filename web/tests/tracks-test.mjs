// A book's audio and video (web/tracks.py, Settings → Audio and video): recordings added (only audio
// and video of the files chosen), each with a play button where its number is printed on the pages
// ("1.26 Watch or listen…" → …_1.26.mp3), served to the reader; the ones on no page told; in correction
// mode (Play buttons) one moved off its number, one taken away, one put by hand where the page is
// clicked (a recording on no page); all taken out.
// Run: node web/tests/tracks-test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PORT ||= '8834';
const { startServer, stopServer, openBrowser, sleep } = await import('./harness.mjs');
const BASE = `http://127.0.0.1:${process.env.PORT}/web/`;

function makePdf(lines) {
  const content = `BT /F1 22 Tf 30 TL 72 700 Td ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'lb-tracks-'));
const files = ['AEF_SB_1.26.mp3', 'AEF_SB_1.27.mp3', 'AEF_SB_9.99.mp3', 'readme.txt'].map((n) => {
  const p = path.join(tmp, n);
  writeFileSync(p, Buffer.from(`ID3 ${n}`));
  return p;
});
const server = await startServer();
const { browser, page } = await openBrowser();
const errors = [];
const api = (method, url) => page.evaluate(async (m, u) => { const r = await fetch(u, { method: m }); return { status: r.status, data: await r.json().catch(() => null) }; }, method, url);
const state = () => page.$eval('.media-box p[aria-live]', (p) => p.textContent);
try {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  const book = await page.evaluate(async (pdf) => {
    const b = await (await fetch('/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pdf', title: 'With audio', importOptions: { language: 'en' } }) })).json();
    await fetch(`/api/books/${b.id}/source/pdf`, { method: 'PUT', body: new Uint8Array(pdf) });
    await fetch(`/api/books/${b.id}/make`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'en' }) });
    return b;
  }, [...makePdf(['1.26 Watch or listen to Jenny.', 'Then listen again, 1.27, and check.'])]);
  for (let i = 0; i < 100 && (await api('GET', `/api/books/${book.id}/job`)).data.status !== 'ready'; i++) await sleep(300);

  // Settings → Audio and video: the files (only the audio).
  await page.goto(`${BASE}#/${book.id}/1`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('.page-img')?.complete, { timeout: 15000 });
  await page.evaluate(async (id) => window.aef.library.settings(await (await fetch(`/api/books/${id}`)).json()), book.id);
  await page.waitForFunction(() => /None yet/.test(document.querySelector('.media-box p[aria-live]')?.textContent), { timeout: 5000 });
  await (await page.$('.media-box input[accept]')).uploadFile(...files);
  await page.waitForFunction(() => /with a play button/.test(document.querySelector('.media-box p[aria-live]').textContent), { timeout: 20000 });
  assert.match(await state(), /^3 recordings \(0 MB\): 2 with a play button on their page\. Not found on a page: AEF_SB_9\.99\.mp3\.$/);
  const full = (await api('GET', `/api/books/${book.id}`)).data;
  const spots = full.pages[0].a;
  assert.deepEqual(spots.map((a) => [a.t, a.title]), [['audio', 'Track 1.26'], ['audio', 'Track 1.27']]);
  const played = await page.evaluate(async (src) => { const r = await fetch(src); return [r.status, await r.text()]; }, spots[0].src);
  assert.deepEqual(played, [200, 'ID3 AEF_SB_1.26.mp3'], 'served to the reader');
  await page.click('#md-close');
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio').length === 2, { timeout: 10000 });

  // Correction mode → Audio: the tab is the tool (no button to press); the recordings in place of the sentences.
  const now = async () => (await api('GET', `/api/books/${book.id}`)).data.pages[0].a;
  const middle = (i) => page.$$eval('.page .hs-audio', (b, k) => { const r = b[k].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, i);
  const titles = () => page.$$eval('#pb-bar .pb-item', (b) => b.map((x) => x.querySelector('b').textContent));
  await page.click('.panel [role=tab][data-tab="text"]');
  await page.click('#edit-text');
  await page.click('#edit-tab-audio');
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio .hs-x').length === 2, { timeout: 5000 });
  assert.equal(await page.$eval('#edit-bulk [data-op="buttons"]', (b) => b.hidden), true, 'no Play buttons button to press');
  assert.equal(await page.$eval('#text-view', (e) => getComputedStyle(e).display), 'none', 'no sentences in the Audio tab');
  await page.waitForFunction(() => document.querySelectorAll('#pb-bar .pb-item').length === 3, { timeout: 5000 });
  assert.deepEqual(await titles(), ['Track 9.99', 'Track 1.26', 'Track 1.27'], 'the recordings, those on no page first');
  // A search: the name or number itself first (5: "5. 爸爸", then "50. 北京", then "195. 公园").
  const ranked = await page.evaluate(async () => {
    const { rank } = await import('/web/js/playbuttons.js');
    return ['195. 公园', '205. 广告', '5. 爸爸', '50. 北京', 'Track 1.26'].map((t) => [t, rank({ title: t, name: `${t}.mp3` }, '5')]);
  });
  assert.deepEqual(ranked, [['195. 公园', 2], ['205. 广告', 2], ['5. 爸爸', 0], ['50. 北京', 1], ['Track 1.26', null]]);
  // Each button: the name of its file above it.
  assert.deepEqual(await page.$$eval('.page .hs-audio .hs-name', (n) => n.map((x) => x.textContent).sort()), ['Track 1.26', 'Track 1.27']);
  const add = '#pb-bar [data-role=pb-add]';
  const inSight = () => page.evaluate((sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect(), panel = document.querySelector('.tab-body[data-tab="text"]').getBoundingClientRect();
    return !!r && r.top >= panel.top && r.bottom <= panel.bottom;
  }, add);
  assert.ok(await inSight(), 'Add a play button in sight');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/audio-tab.png' });
  // Upload from this device: the files of the device are asked for.
  const [chooser] = await Promise.all([page.waitForFileChooser({ timeout: 3000 }), page.click('#pb-bar [data-role=pb-upload]')]);
  assert.ok(chooser.isMultiple());
  await chooser.cancel();
  // Moved (dragged off the number it covers): kept there, as put by hand.
  const before = (await now()).find((a) => a.title === 'Track 1.26');
  let m = await middle(0);
  await page.mouse.move(m.x, m.y);
  await page.mouse.down();
  await page.mouse.move(m.x + 40, m.y + 30, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(async (id) => (await (await fetch(`/api/books/${id}`)).json()).pages[0].a.some((a) => a.title === 'Track 1.26' && a.manual), { timeout: 5000 }, book.id);
  const after = (await now()).find((a) => a.title === 'Track 1.26');
  assert.ok(after.x > before.x + 20 && after.y > before.y + 15, `moved: ${JSON.stringify([before.x, before.y, after.x, after.y])}`);
  assert.equal(await page.$$eval('.page .hs-audio', (b) => b.length), 2);
  // Taken away (put in a wrong place): its ×.
  await page.evaluate(() => [...document.querySelectorAll('.page .hs-audio')].find((b) => b.title === 'Track 1.27').querySelector('.hs-x').click());
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio').length === 1, { timeout: 5000 });
  assert.deepEqual((await now()).map((a) => a.title), ['Track 1.26']);
  await page.waitForFunction(() => document.querySelector('#pb-bar .pb-item b')?.textContent === 'Track 1.27', { timeout: 5000 });
  assert.deepEqual(await titles(), ['Track 1.27', 'Track 9.99', 'Track 1.26'], 'taken away: on no page again');
  // Add a play button: a new button (waiting) in the middle of the page in sight; dragged; then its recording from the list.
  await page.click(add);
  await page.waitForSelector('.page .hs-pending');
  const look = await page.evaluate(() => {
    const v = window.aef.views[0], r = v.el.getBoundingClientRect(), b = document.querySelector('.hs-pending').getBoundingClientRect();
    const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
    return { bx: b.x + b.width / 2, by: b.y + b.height / 2, mx: (r.left + Math.min(r.right, innerWidth)) / 2, my: (top + bottom) / 2, W: v.W, H: v.H, r: { x: r.x, y: r.y, w: r.width, h: r.height } };
  });
  assert.ok(Math.abs(look.bx - look.mx) < 30 && Math.abs(look.by - look.my) < 40, `in the middle of the page in sight: ${JSON.stringify(look)}`);
  assert.match(await page.$eval('#pb-bar .pb-status', (e) => e.textContent), /Choose its recording in the list below, or double-click the button/);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/audio-pending.png' });
  const spotAt = { x: look.r.x + look.r.w * 0.5, y: look.r.y + look.r.h * 0.6 };
  await page.mouse.move(look.bx, look.by);
  await page.mouse.down();
  await page.mouse.move(spotAt.x, spotAt.y, { steps: 8 });
  await page.mouse.up();
  await page.type('#pb-bar .pb-chooser input[type=search]', '9.99');
  await page.waitForFunction(() => document.querySelectorAll('#pb-bar .pb-item').length === 1, { timeout: 5000 });
  await page.click('#pb-bar .pb-item');
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio:not(.hs-pending)').length === 2 && !document.querySelector('.hs-pending'), { timeout: 5000 });
  const put = (await now()).find((a) => a.title === 'Track 9.99');
  assert.ok(put.manual && Math.abs(put.x - look.W * 0.5) < 20 && Math.abs(put.y - look.H * 0.6) < 40, `put where it was dragged: ${JSON.stringify(put)}`);
  assert.equal((await api('GET', `/api/books/${book.id}/tracks`)).data.unplaced.join(), 'AEF_SB_1.27.mp3');
  // Placed again (as after adding more files): what was changed by hand stays.
  await api('POST', `/api/books/${book.id}/tracks/place`);
  assert.deepEqual((await now()).map((a) => [a.title, a.x, a.y]).sort(), [['Track 1.26', after.x, after.y], ['Track 9.99', put.x, put.y]]);
  // A click on a button: chosen, its file marked and focused in the list (the search hiding it cleared); Delete takes it away.
  const search = '#pb-bar .pb-chooser input[type=search]';
  await page.$eval(search, (e) => { e.value = '1.26'; e.dispatchEvent(new Event('input')); });
  const at = await page.evaluate(() => { // (a real click with the mouse: pressed and let go, not moved)
    const r = [...document.querySelectorAll('.page .hs-audio')].find((b) => b.title === 'Track 9.99').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction(() => document.querySelector('.page .hs-audio.hs-selected')?.title === 'Track 9.99'
    && document.querySelector('#pb-bar .pb-item.selected b')?.textContent === 'Track 9.99', { timeout: 5000 });
  assert.equal(await page.$eval(search, (e) => e.value), '', 'the search cleared');
  assert.equal(await page.evaluate(() => document.activeElement?.querySelector('b')?.textContent), 'Track 9.99', 'its file focused');
  assert.match(await page.$eval('#pb-bar .pb-status', (e) => e.textContent), /Chosen: “Track 9\.99”/);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/audio-selected.png' });
  await page.keyboard.press('Delete');
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio').length === 1, { timeout: 5000 });
  assert.deepEqual((await now()).map((a) => a.title), ['Track 1.26'], 'Delete: that button, never a sentence');
  // A click on a recording, no new button waiting: its button in the middle of the page at once.
  await page.evaluate(() => [...document.querySelectorAll('#pb-bar .pb-item')].find((b) => b.querySelector('b').textContent === 'Track 9.99').click());
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio').length === 2, { timeout: 5000 });
  const again = (await now()).find((a) => a.title === 'Track 9.99');
  assert.ok(again && Math.abs(again.x - look.W * 0.5) < 60, `in the middle: ${JSON.stringify(again)}`);
  // Backspace typed in the search only takes letters away, never a button.
  await page.focus(search);
  await page.keyboard.type('12');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await sleep(300);
  assert.equal(await page.$$eval('.page .hs-audio', (n) => n.length), 2, 'Backspace in the search: no button taken away');
  // A new button, a double click on it: the panel to choose its recording (or a file from this device).
  await page.evaluate(() => { document.querySelector('#pb-bar .pb-chooser input[type=search]').value = ''; document.querySelector('#pb-bar .pb-chooser input[type=search]').dispatchEvent(new Event('input')); });
  await page.click(add);
  await page.waitForSelector('.page .hs-pending');
  const p2 = await page.$eval('.hs-pending', (b) => { const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.mouse.click(p2.x, p2.y);
  await page.mouse.click(p2.x, p2.y); // (a double click)
  await page.waitForSelector('.pb-dialog .pb-item');
  assert.ok(await page.$('.pb-dialog [data-role=pb-upload-one]'), 'or a file from this device');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/audio-choose.png' });
  await page.evaluate(() => [...document.querySelectorAll('.pb-dialog .pb-item')].find((b) => b.querySelector('b').textContent === 'Track 1.27').click());
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio:not(.hs-pending)').length === 3 && !document.querySelector('.hs-pending') && !document.querySelector('#media-dialog[open]'), { timeout: 5000 });
  assert.ok((await now()).some((a) => a.title === 'Track 1.27' && a.manual));
  await page.evaluate(() => [...document.querySelectorAll('.page .hs-audio')].find((b) => b.title === 'Track 1.27').querySelector('.hs-x').click());
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio').length === 2, { timeout: 5000 });
  // Esc: a new button waiting is taken away; the tool stays on.
  await page.click(add);
  await page.waitForSelector('.page .hs-pending');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.hs-pending') && document.querySelectorAll('.page .hs-x').length === 2, { timeout: 5000 });
  // Another tab: the buttons play again (no × any more), the sentences are back.
  await page.click('#edit-tab-text');
  await page.waitForFunction(() => !document.querySelector('.page .hs-x') && document.querySelector('#pb-bar').hidden
    && getComputedStyle(document.querySelector('#text-view')).display !== 'none', { timeout: 5000 });
  await page.click('#edit-done');

  // All taken out: no buttons.
  await page.evaluate(async (id) => window.aef.library.settings(await (await fetch(`/api/books/${id}`)).json()), book.id);
  await page.waitForFunction(() => /3 recordings/.test(document.querySelector('.media-box p[aria-live]')?.textContent), { timeout: 5000 });
  assert.match(await state(), /: 2 with a play button on their page\. Not found on a page: AEF_SB_1\.27\.mp3\.$/);
  await page.evaluate(() => [...document.querySelectorAll('.media-box button')].find((b) => b.textContent === 'Take them all out').click());
  await page.waitForFunction(() => /None yet/.test(document.querySelector('.media-box p[aria-live]').textContent), { timeout: 5000 });
  assert.deepEqual((await api('GET', `/api/books/${book.id}`)).data.pages[0].a, []);
  assert.deepEqual(errors, []);
  console.log('tracks-test: PASS');
} catch (err) {
  console.error('tracks-test: FAIL', err);
  process.exitCode = 1;
} finally {
  await browser.close();
  await stopServer(server);
  rmSync(tmp, { recursive: true, force: true });
}
