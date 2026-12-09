// A recording added to a book (Settings → Audio and video) whose script was written (Transcribe all):
// its play button on the page opens the Script tab with the script's words. One whose number is on no page
// is listed there too (its owner sees it): played from the list, or its button put on the page open now.
// Run: node web/tests/track-script-test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PORT ||= '8851';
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

const tmp = mkdtempSync(path.join(os.tmpdir(), 'lb-trscript-'));
const file = path.join(tmp, 'HJC3-2A-02-1.mp3');
writeFileSync(file, Buffer.from('ID3 HJC3-2A-02-1'));
const loose = path.join(tmp, 'HJC3-2A-02-2.mp3'); // (its number is on no page)
writeFileSync(loose, Buffer.from('ID3 HJC3-2A-02-2'));
const server = await startServer();
const { browser, page } = await openBrowser();
const errors = [];
const api = (method, url) => page.evaluate(async (m, u) => { const r = await fetch(u, { method: m }); return { status: r.status, data: await r.json().catch(() => null) }; }, method, url);
try {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  const book = await page.evaluate(async (pdf) => {
    const b = await (await fetch('/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pdf', title: 'Script', importOptions: { language: 'en' } }) })).json();
    await fetch(`/api/books/${b.id}/source/pdf`, { method: 'PUT', body: new Uint8Array(pdf) });
    await fetch(`/api/books/${b.id}/make`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'en' }) });
    return b;
  }, [...makePdf(['Lesson two', '02-1', 'Doctor: what is wrong?'])]);
  for (let i = 0; i < 100 && (await api('GET', `/api/books/${book.id}/job`)).data.status !== 'ready'; i++) await sleep(300);
  await page.goto(`${BASE}#/${book.id}/1`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('.page-img')?.complete, { timeout: 15000 });
  await page.evaluate(async (id) => window.aef.library.settings(await (await fetch(`/api/books/${id}`)).json()), book.id);
  await page.waitForFunction(() => /None yet/.test(document.querySelector('.media-box p[aria-live]')?.textContent), { timeout: 5000 });
  await (await page.$('.media-box input[accept]')).uploadFile(file, loose);
  await page.waitForFunction(() => /with a play button/.test(document.querySelector('.media-box p[aria-live]').textContent), { timeout: 20000 });
  const spots = (await api('GET', `/api/books/${book.id}`)).data.pages[0].a;
  assert.equal(spots.length, 1, 'its button is on the page');
  // Its script, as Transcribe all writes it.
  const sha = /migration-media\/([0-9a-f]{64})\.mp3$/.exec(spots[0].src)[1];
  mkdirSync(path.join(server.data, 'transcripts'), { recursive: true });
  writeFileSync(path.join(server.data, 'transcripts', `${book.id}-${sha}.json`),
    JSON.stringify({ model: 'test', cues: [{ t: 0, x: 'Doctor: what is wrong with you?' }] }));
  await page.click('#md-close');
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio').length === 1, { timeout: 10000 });
  await page.click('.page .hs-audio');
  await page.waitForFunction(() => /what is wrong with you/.test(document.querySelector('.tab-body[data-tab="listen"]')?.textContent || ''), { timeout: 8000 })
    .catch(async () => { throw new Error(`Script tab: ${await page.$eval('.tab-body[data-tab="listen"]', (b) => b.textContent.slice(0, 400))}`); });
  console.log('PASS: the script written by Transcribe all is shown when its play button is pressed');

  // The Script tab: both listed; the one on no page played from there, then put on this page.
  await page.waitForFunction(() => /All audio and video of this book \(2\)/.test(document.querySelector('.cue-all summary')?.textContent || ''), { timeout: 8000 });
  assert.deepEqual(await page.$$eval('.cue-all li', (li) => li.map((x) => x.textContent)), ['Track 2.01p. 1', 'Track 2.02no pagePut it on this page']);
  await page.$eval('.cue-all-loose > button', (b) => b.click());
  await page.waitForFunction(() => document.querySelector('#pl-title')?.textContent === 'Track 2.02', { timeout: 5000 });
  await page.waitForSelector('.cue-all-put', { timeout: 5000 }); // (the list is drawn again for the track played: those on no page come with the server's answer)
  await page.$eval('.cue-all-put', (b) => b.click());
  await page.waitForFunction(() => document.querySelectorAll('.page .hs-audio').length === 2, { timeout: 10000 });
  const on1 = (await api('GET', `/api/books/${book.id}`)).data.pages[0].a.map((a) => [a.title, !!a.manual]);
  assert.deepEqual(on1, [['Track 2.01', false], ['Track 2.02', true]]);
  console.log('PASS: a recording on no page is listed in the Script tab, played there, and put on the page open now');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  stopServer(server);
  rmSync(tmp, { recursive: true, force: true });
}
