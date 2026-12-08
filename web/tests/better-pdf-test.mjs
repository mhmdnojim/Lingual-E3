// A finished book's PDF replaced by a better copy (Settings → The PDF → Replace the PDF with a better
// copy…): the page's picture is drawn again from it; its text and corrections and its play buttons stay.
// Run: node web/tests/better-pdf-test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PORT ||= '8852';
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

const tmp = mkdtempSync(path.join(os.tmpdir(), 'lb-betterpdf-'));
const better = path.join(tmp, 'better.pdf');
writeFileSync(better, makePdf(['Track 1.26 Listen to Jenny.', 'A CLEARER COPY OF THE PAGE']));
const server = await startServer();
const { browser, page } = await openBrowser();
const errors = [];
const api = (method, url, body) => page.evaluate(async (m, u, b) => {
  const r = await fetch(u, b === undefined ? { method: m } : { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  return r.json().catch(() => null);
}, method, url, body);
try {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  const book = await page.evaluate(async (pdf) => {
    const b = await (await fetch('/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pdf', title: 'Scan', importOptions: { language: 'en' } }) })).json();
    await fetch(`/api/books/${b.id}/source/pdf`, { method: 'PUT', body: new Uint8Array(pdf) });
    await fetch(`/api/books/${b.id}/make`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'en' }) });
    return b;
  }, [...makePdf(['Track 1.26 Listen to Jenny.', 'An old copy'])]);
  for (let i = 0; i < 100 && (await api('GET', `/api/books/${book.id}/job`)).status !== 'ready'; i++) await sleep(300);
  // A correction made in the reader before.
  const text = await api('GET', `/api/text/${book.id}/p1`);
  text.words[0][4] = 'CORRECTED';
  await api('PUT', `/api/text/${book.id}/p1`, { words: text.words, sent: text.sent, clause: text.clause, blocks: text.blocks });
  const before = await api('GET', `/api/books/${book.id}`);
  const picture = () => page.evaluate(async (u) => [...new Uint8Array(await (await fetch(u)).arrayBuffer())].join(','), before.pages[0].img);
  const oldPicture = await picture();

  await page.goto(`${BASE}#/${book.id}/1`, { waitUntil: 'networkidle0' });
  await page.evaluate(async (id) => window.aef.library.settings(await (await fetch(`/api/books/${id}`)).json()), book.id);
  await page.waitForSelector('.better-pdf-box .better-pdf');
  await (await page.$('.better-pdf-box input[type=file]')).uploadFile(better);
  await page.waitForFunction(() => /^Done: the page is drawn from the new PDF/.test(document.querySelector('.better-pdf-box p[aria-live]')?.textContent || ''), { timeout: 30000 })
    .catch(async () => { throw new Error(await page.$eval('.better-pdf-box p[aria-live]', (p) => p.textContent)); });

  const after = await api('GET', `/api/books/${book.id}`);
  assert.notEqual(after.updated, before.updated, 'new addresses for the pictures');
  assert.deepEqual([after.pages[0].w, after.pages[0].h], [before.pages[0].w, before.pages[0].h], 'as big as before');
  const newPicture = await page.evaluate(async (u) => [...new Uint8Array(await (await fetch(u)).arrayBuffer())].join(','), after.pages[0].img);
  assert.notEqual(newPicture, oldPicture, 'the page is drawn from the new PDF');
  const kept = await api('GET', `/api/text/${book.id}/p1`);
  assert.equal(kept.words[0][4], 'CORRECTED', 'the correction is kept');
  assert.ok(!kept.words.some((w) => /CLEARER/.test(w[4])), 'the text is not read again');
  const pdf = await page.evaluate(async (u) => (await (await fetch(u)).text()).includes('A CLEARER COPY'), after.pdf);
  assert.ok(pdf, 'the PDF to download is the new one');
  console.log('PASS: the PDF replaced by a better copy: the page drawn again, its corrections kept');

  // Another book (two pages) is refused.
  await page.evaluate(() => { const i = document.querySelector('.better-pdf-box input[type=file]'); i.value = ''; });
  const two = path.join(tmp, 'two.pdf');
  writeFileSync(two, Buffer.from(makePdf(['One']).toString('latin1').replace('/Kids [3 0 R] /Count 1', '/Kids [3 0 R 3 0 R] /Count 2'), 'latin1'));
  await (await page.$('.better-pdf-box input[type=file]')).uploadFile(two);
  await page.waitForFunction(() => /has 2 pages; the book’s has 1/.test(document.querySelector('.better-pdf-box p[aria-live]')?.textContent || ''), { timeout: 15000 });
  console.log('PASS: a PDF with other pages is refused');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  stopServer(server);
  rmSync(tmp, { recursive: true, force: true });
}
