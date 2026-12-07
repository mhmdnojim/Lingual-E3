// Making a book, step by step (web/js/library.js stepper, wizard…; web/js/designs.js onApplyPage):
//  - every window of a new book shows its steps (add the file … finish), the one now marked;
//  - a page opened in the page layouts that had no saved boxes is read and saved by itself;
//  - once the book is made, "Next: audio & video" leads through audio and video, voice and sharing, to
//    "Your book is ready"; from there the page layouts open again.
// Run: node web/tests/wizard-test.mjs
import assert from 'node:assert/strict';

process.env.PORT ||= '18973';
const { startServer, stopServer, openBrowser, sleep, BASE } = await import('./harness.mjs');

function fixturePdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let i = 1; i <= 2; i++) {
    const lines = [[50, 740, 24, 'Our reading page'],
      [50, 690, 14, 'First paragraph has one sentence. It also has a second sentence.'],
      [50, 660, 14, 'Third sentence is here. And a fourth one follows.'],
      [50, 560, 14, 'Second paragraph starts here. It has two sentences.'],
      [50, 460, 14, 'A lonely third paragraph. With another sentence.'],
      [50, 300, 14, 'Fourth paragraph at the bottom. The last sentence.']];
    const content = lines.map(([x, y, size, text]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`).join('\n');
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${objs.length} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count 2 >>`;
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const n = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(pdf + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}


let server, browser;
try {
  server = await startServer();
  const opened = await openBrowser({ width: 1500, height: 1000 });
  browser = opened.browser;
  const { page } = opened;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  const api = (method, url, body) => page.evaluate(async (m, u, b) => {
    const r = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const data = await r.json(); if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`); return data;
  }, method, url, body);
  await page.goto(BASE);
  const book = await api('POST', '/api/books', { kind: 'pdf', title: 'Wizard fixture', importOptions: { language: 'en' } });
  await page.evaluate(async (id, bytes) => { await fetch(`/api/books/${id}/source/pdf`, { method: 'PUT', body: new Uint8Array(bytes) }); }, book.id, [...fixturePdf()]);
  await api('POST', `/api/books/${book.id}/layouts`, { options: { language: 'en' } });
  for (let i = 0; i < 150; i++) { if ((await api('GET', `/api/books/${book.id}/preview`)).state === 'ready') break; await sleep(200); }
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !!window.aef);
  await page.evaluate(() => window.aef.goHome());
  await page.waitForFunction(() => document.body.classList.contains('lib-open'));
  await page.click('#library [role="tab"][data-scope="mine"]');
  await page.waitForSelector(`.book-card[data-id="${book.id}"] .bc-cover`);

  // ---- The Add a book window shows the steps.
  await page.click('#btn-add-book, [data-act="add-book"], .lib-add').catch(() => {});
  const stepsOf = () => page.$$eval('.wizard-steps .wizard-step', (items) => items.map((li) => ({ t: li.textContent.replace(/^[✓\d]+/, ''), cls: li.className.replace('wizard-step ', '') })));

  // ---- The page layouts: steps above, a page opened is saved by itself.
  await page.click(`.book-card[data-id="${book.id}"] .bc-cover`);
  await page.waitForSelector('.design-editor.has-steps .wizard-steps', { timeout: 20000 });
  const steps = await stepsOf();
  assert.deepEqual(steps.map((s) => s.t), ['Add the file', 'Check the pages', 'Build the book', 'Audio & video', 'Voice & sharing', 'Finish']);
  assert.deepEqual(steps.map((s) => s.cls), ['done', 'now', 'next', 'next', 'next', 'next']);
  const saved = async () => Object.keys((await api('GET', `/api/books/${book.id}/designs`)).pageAreas || {});
  for (let i = 0; i < 100 && !(await saved()).includes('1'); i++) await sleep(200);
  assert.ok((await saved()).includes('1'), `page 1 is read and its boxes saved by itself (${await saved()})`);
  await page.evaluate(() => [...document.querySelectorAll('.design-editor button')].find((b) => /Next/.test(b.textContent) && /→|Next/.test(b.textContent))?.click());
  for (let i = 0; i < 100 && !(await saved()).includes('2'); i++) await sleep(200);
  assert.ok((await saved()).includes('2'), `page 2 too, when opened (${await saved()})`);
  console.log('PASS: steps above the layouts; a page opened is read and saved by itself');

  // ---- Build the book; then the steps go on.
  await page.evaluate(() => [...document.querySelectorAll('.layout-apply-buttons .btn')].find((b) => /build the book/i.test(b.textContent))?.click());
  await page.waitForFunction(() => /Next: audio & video/.test(document.querySelector('.layout-finish')?.textContent || ''), { timeout: 120000 });
  assert.equal((await stepsOf())[2].cls, 'done', 'the build step is done');
  await page.click('.layout-finish');
  const title = () => page.$eval('#md-title', (n) => n.textContent);
  await page.waitForSelector('.wizard-page');
  assert.match(await title(), /^Audio and video/);
  assert.equal((await stepsOf())[3].cls, 'now');
  const next = () => page.evaluate(() => [...document.querySelectorAll('.wizard-page .form-buttons .btn.primary')].map((b) => b.click()).length);
  await next();
  await page.waitForFunction(() => /^Voice and sharing/.test(document.querySelector('#md-title')?.textContent || ''));
  assert.equal((await stepsOf())[4].cls, 'now');
  await next();
  await page.waitForFunction(() => /^Your book is ready/.test(document.querySelector('#md-title')?.textContent || ''));
  assert.equal((await stepsOf())[5].cls, 'now');
  assert.deepEqual((await stepsOf()).slice(0, 5).map((s) => s.cls), ['done', 'done', 'done', 'done', 'done']);
  console.log('PASS: after the build: audio & video, voice & sharing, finish');

  // ---- Another change: the page layouts open again from there.
  await page.evaluate(() => [...document.querySelectorAll('.wizard-actions .btn')].find((b) => /page layouts again/.test(b.textContent))?.click());
  await page.waitForSelector('.design-editor.has-steps', { timeout: 20000 });
  assert.equal((await stepsOf())[1].cls, 'now');
  assert.deepEqual(errors, [], errors.join(' ; '));
  console.log('PASS: the page layouts open again from the last step');
} finally {
  await browser?.close();
  await stopServer(server);
}
