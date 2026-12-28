// Making a book, step by step, in ONE panel (web/js/wizard.js, library.js; designs.js onApplyPage):
//  - the steps are shown above (add the file … finish), the one now marked; each step is a page of the panel;
//  - a page opened in the page layouts that had no saved boxes is read and saved by itself;
//  - building the book slides to its own page; Next / Previous slide the pages (nothing is closed: the page
//    layouts stay in the panel and open again from the steps above); Finish closes the panel and opens the book.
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

  // ---- The page layouts, in the panel: the steps above, a page opened is saved by itself.
  const stepsOf = () => page.$$eval('.wizard > .wizard-steps .wizard-step', (items) => items.map((li) => ({ t: li.textContent.replace(/^[✓\d]+/, ''), cls: li.className.replace('wizard-step ', '').split(' ')[0] })));
  const slideAt = () => page.$eval('.wizard-track', (t) => t.style.transform);
  const shown = () => page.$$eval('.wizard-slide', (slides) => slides.filter((s) => !s.inert).map((s) => s.dataset.step));
  await page.click(`.book-card[data-id="${book.id}"] .bc-cover`);
  await page.waitForSelector('.wizard .wizard-slide[data-step="layout"] .design-editor', { timeout: 20000 });
  assert.equal(await page.$$eval('.wizard-steps', (n) => n.length), 1, 'one list of steps');
  assert.equal(await page.$('.design-editor .wizard-steps'), null, '(not inside the editor)');
  const steps = await stepsOf();
  assert.deepEqual(steps.map((s) => s.t), ['Add the file', 'Check the pages', 'Build the book', 'Audio & video', 'Voice & sharing', 'Translations & voices', 'Finish'], '(an admin: Translations & voices too)');
  assert.deepEqual(steps.map((s) => s.cls), ['done', 'now', 'next', 'next', 'next', 'next', 'next']);
  assert.deepEqual(await shown(), ['layout']);
  assert.equal(await slideAt(), 'translateX(-100%)');
  const saved = async () => Object.keys((await api('GET', `/api/books/${book.id}/designs`)).pageAreas || {});
  for (let i = 0; i < 100 && !(await saved()).includes('1'); i++) await sleep(200);
  assert.ok((await saved()).includes('1'), `page 1 is read and its boxes saved by itself (${await saved()})`);
  await page.evaluate(() => [...document.querySelectorAll('.design-editor button')].find((b) => /Next/.test(b.textContent) && /→|Next/.test(b.textContent))?.click());
  for (let i = 0; i < 100 && !(await saved()).includes('2'); i++) await sleep(200);
  assert.ok((await saved()).includes('2'), `page 2 too, when opened (${await saved()})`);
  console.log('PASS: one panel with the steps above; a page opened is read and saved by itself');

  // ---- Step 2 says what it is for and what to do; a click outside the panel does not close it.
  const guide = await page.$eval('.wizard-slide[data-step="layout"] .layout-guide', (g) => g.textContent);
  assert.match(guide, /Check the pages \(optional\)/);
  assert.match(guide, /Apply changes & build the book: step 3 reads every page and goes on by itself/);
  await page.mouse.click(4, 4); // (the page behind the panel)
  await sleep(300);
  assert.ok(await page.$('.wizard .wizard-slide[data-step="layout"] .design-editor'), 'a click outside does not close the panel');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/wizard-0-layout.png` });
  const stageHigh = () => page.$eval('.wizard-slide[data-step="layout"] .design-stage', (st) => st.getBoundingClientRect().height);
  await page.evaluate(() => [...document.querySelectorAll('.layout-guide button')].find((b) => b.textContent === 'Hide').click());
  assert.equal(await page.$('.layout-guide'), null, 'Hide takes the note away');
  assert.ok(await stageHigh() > 200, `the page has its room again (${await stageHigh()} px high)`);
  console.log('PASS: step 2 says what to do; a click outside keeps the panel; the note hides');

  // ---- Build the book: its own page slides in; then Next goes on.
  await page.evaluate(() => [...document.querySelectorAll('.layout-apply-buttons .btn')].find((b) => /build the book/i.test(b.textContent))?.click());
  await page.waitForFunction(() => /The book is ready/.test(document.querySelector('.wizard-slide[data-step="build"]')?.textContent || ''), { timeout: 120000 });
  assert.deepEqual(await shown(), ['build']);
  assert.equal(await slideAt(), 'translateX(-200%)', 'the build page slid in');
  assert.deepEqual((await stepsOf()).map((x) => x.cls), ['done', 'done', 'now', 'next', 'next', 'next', 'next'], 'the build step is the one now');
  const tap = (sel) => page.evaluate((q) => document.querySelector(q).click(), sel);
  const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null); // (SHOTS=folder: pictures to look at)
  await shot('wizard-1-build');
  assert.ok(await page.$('.wizard-slide[data-step="build"] [data-act="next"]'), 'a Next button too');
  // (built: the next step opens by itself)
  await page.waitForFunction(() => document.querySelector('.wizard-track').style.transform === 'translateX(-300%)', { timeout: 10000 });
  assert.match(await page.$eval('#toast', (t) => t.textContent), /The book is built\. Step 4/);
  assert.deepEqual(await shown(), ['media']);
  assert.match(await page.$eval('.wizard-slide[data-step="media"]', (n) => n.textContent), /Audio and video/);
  await sleep(600); await shot('wizard-2-media');
  assert.ok(await page.$('.wizard-slide[data-step="layout"] .design-editor'), 'nothing was closed: the page layouts are still in the panel');
  await tap('.wizard-slide[data-step="media"] [data-act="next"]');
  assert.deepEqual(await shown(), ['voice']);
  assert.equal((await stepsOf())[4].cls, 'now');
  await tap('.wizard-slide[data-step="voice"] [data-act="next"]');
  assert.deepEqual(await shown(), ['prepare'], 'an admin: Translations & voices after Voice & sharing');
  assert.equal(await slideAt(), 'translateX(-500%)');
  await page.waitForSelector('.wizard-slide[data-step="prepare"] .prep-langs', { timeout: 20000 });
  await tap('.wizard-slide[data-step="prepare"] [data-act="next"]');
  assert.deepEqual(await shown(), ['done']);
  assert.equal(await slideAt(), 'translateX(-600%)');
  assert.deepEqual((await stepsOf()).slice(0, 6).map((s) => s.cls), ['done', 'done', 'done', 'done', 'done', 'done']);
  console.log('PASS: build, audio & video, voice & sharing, translations & voices, finish: each a page that slides in');

  // ---- Previous slides back; the steps above open any step; the page layouts open again.
  await tap('.wizard-slide[data-step="done"] [data-act="back"]');
  assert.deepEqual(await shown(), ['prepare']);
  assert.equal(await slideAt(), 'translateX(-500%)', 'back: the other way');
  await page.evaluate(() => document.querySelector('.wizard-step[data-step="layout"] .wizard-link').click());
  assert.deepEqual(await shown(), ['layout']);
  assert.equal((await stepsOf())[1].cls, 'now');
  assert.ok(await page.$eval('.wizard-slide[data-step="layout"] .design-editor', (n) => !!n.offsetParent), 'the page layouts are shown again');
  await page.evaluate(() => document.querySelector('.wizard-step[data-step="done"] .wizard-link').click());
  assert.deepEqual(await shown(), ['done']);
  console.log('PASS: Previous slides back; the steps above open the page layouts again');

  // ---- Finish: the panel closes and the book opens.
  await tap('.wizard-slide[data-step="done"] [data-act="next"]');
  await page.waitForFunction((id) => !document.querySelector('.wizard') && window.aef.book?.id === id, { timeout: 15000 }, book.id);
  assert.match(await page.evaluate(() => location.hash), new RegExp(`^#/${book.id}/`));
  assert.deepEqual(errors, [], errors.join(' ; '));
  console.log('PASS: Finish closes the panel and shows the book');
} finally {
  await browser?.close();
  await stopServer(server);
}
