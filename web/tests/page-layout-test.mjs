// End-to-end import review: every source page, independent edits, exclusion and persistence.
import assert from 'node:assert/strict';
process.env.PORT ||= '18938';
const { startServer, stopServer, openBrowser, sleep, BASE } = await import('./harness.mjs');

function fixturePdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let i = 1; i <= 3; i++) {
    const lines = i === 3 ? ['Title', 'Introduction', 'Lesson', 'Numbers', 'Rules', 'Vocabulary', 'Notes']
      .map((text, j) => [50, 740 - j * 60, 15, text]) : [[50, 740, 24, 'Our reading page'], [50, 660, 15, 'First paragraph stays.'],
      [50, 300, 15, 'Delete this paragraph.'], [380, 660, 15, 'Right column stays.']];
    const content = lines.map(([x, y, size, text]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`).join('\n');
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${objs.length} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count 3 >>`;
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
  page.on('dialog', (d) => d.accept()); // ("Page 1 will be made again… Continue?")
  const api = (method, url, body) => page.evaluate(async (m, u, b) => {
    const r = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const data = await r.json(); if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`); return data;
  }, method, url, body);
  // (a click is tried again when the editor redraws under it)
  const tap = async (sel) => { for (let i = 0; i < 6; i++) { try { await page.click(sel); return; } catch (e) { if (!/detached|not clickable/.test(e.message)) throw e; await sleep(250); } } throw new Error('could not click ' + sel); };
  const waitSample = async (id) => {
    for (let i = 0; i < 150; i++) {
      const data = await api('GET', `/api/books/${id}/preview`);
      if (data.state === 'error') throw new Error(data.error);
      if (data.state === 'ready') return data;
      await sleep(200);
    }
    throw new Error('Sample timed out');
  };
  await page.goto(BASE);
  const book = await api('POST', '/api/books', { kind: 'pdf', title: 'Paragraph review fixture', importOptions: { language: 'en' } });
  await page.evaluate(async (id, bytes) => {
    const r = await fetch(`/api/books/${id}/source/pdf`, { method: 'PUT', body: new Uint8Array(bytes) });
    if (!r.ok) throw new Error('Fixture upload failed');
  }, book.id, [...fixturePdf()]);
  await api('POST', `/api/books/${book.id}/preview`, { options: { language: 'en' } });
  await waitSample(book.id);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !!window.aef);
  await page.evaluate(() => window.aef.goHome());
  await page.waitForFunction(() => document.body.classList.contains('lib-open'));
  const visibleScope = await Promise.all(['mine', 'public', 'local'].map(async (scope) => [scope,
    await api('GET', `/api/books?scope=${scope}&q=`)]));
  const bookScope = visibleScope.find(([, data]) => JSON.stringify(data).includes(book.id))?.[0];
  if (!bookScope) throw new Error(`Fixture book was not listed: ${JSON.stringify({ book, visibleScope })}`);
  await tap(`#library [role="tab"][data-scope="${bookScope}"]`);
  await page.waitForSelector(`.book-card[data-id="${book.id}"] .bc-cover`);
  await tap(`.book-card[data-id="${book.id}"] .bc-cover`);
  await page.waitForSelector('.design-editor');
  assert.equal(await page.$eval('.design-side h4', (e) => e.textContent), 'Page 1');
  assert.equal(await page.$$eval('.design-thumb', (items) => items.length), 3, 'All pages are available for navigation');
  assert.equal(await page.$eval('[aria-label="Apply page layout changes to"]', (e) => e.value), 'page');
  assert.ok(await page.$('.layout-tool-apply .btn.primary'), 'Apply and rebuild is directly below the page tool actions');
  const count = await page.$$eval('.design-area', (items) => items.length);
  assert.ok(count >= 2, 'Fixture has at least two areas to merge');
  await page.waitForFunction(() => /read using|Showing this page/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 30000 });
  await sleep(600);
  await tap('[title="Draw around a vocabulary table to read each entry in row order"]');
  const picture = await page.$eval('.design-stage svg.framed', e => {
    const { x, y, width, height } = e.getBoundingClientRect();
    return { x, y, width, height };
  });
  await page.mouse.move(picture.x + picture.width * .1, picture.y + picture.height * .23);
  await page.mouse.down();
  await page.mouse.move(picture.x + picture.width * .8, picture.y + picture.height * .33, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('.vocabulary-grid[open]', { timeout: 3000 });
  // Read at once, with no button pressed; Save beside Read grid again, at the top.
  assert.ok(await page.$('.vg-controls .vg-actions .vg-read + .vg-save'), 'Save beside Read grid again, at the top');
  assert.equal(await page.$('.vg-footer .vg-save'), null, 'no Save at the bottom');
  await page.waitForSelector('.vg-cells input', { timeout: 30000 });
  await page.$$eval('.vg-cells input', nodes => nodes.forEach((e, i) => {
    e.value = ['One', 'Two', 'Three'][i] || '';
    e.dispatchEvent(new Event('input'));
  }));
  await page.click('.vocabulary-grid .vg-save');
  assert.equal(await page.$$eval('.design-area', items => items.length), count + 3);
  await tap('[aria-label="Undo the last layout edit"]');
  assert.equal(await page.$$eval('.design-area', items => items.length), count);
  await tap('.design-editor .frame[data-k="0"] > rect:first-child');
  await tap('#layout-tab-merge');
  const mergeNext = '[title="Combine the selected area box with the one after it"]';
  assert.equal(await page.$eval(mergeNext, (e) => e.disabled), false, 'Selecting an area enables merge with next');
  await tap(mergeNext);
  assert.equal(await page.$$eval('.design-area', (items) => items.length), count - 1, 'Merge with next combines the adjacent areas in the current layout');
  assert.match(await page.$eval('.design-controls > .hint[aria-live="polite"]', (e) => e.textContent), /Merged 2 areas/);
  await tap('[aria-label="Undo the last layout edit"]');
  assert.equal(await page.$$eval('.design-area', (items) => items.length), count, 'Undo restores merged areas');
  await tap('.design-area:nth-child(2) .n');
  const mergePrevious = '[title="Combine the selected area box with the one before it"]';
  assert.equal(await page.$eval(mergePrevious, (e) => e.disabled), false, 'Selecting an area enables merge with previous');
  await tap(mergePrevious);
  assert.equal(await page.$$eval('.design-area', (items) => items.length), count - 1, 'Merge with previous combines the adjacent areas in the current layout');
  await tap('[aria-label="Undo the last layout edit"]');
  assert.equal(await page.$$eval('.design-area', (items) => items.length), count, 'Undo restores the previous-area merge');
  await tap('.design-area:first-child .n');
  await tap('#layout-tab-merge');
  await tap(mergeNext);
  assert.equal(await page.$$eval('.design-area', (items) => items.length), count - 1, 'The selected merge is ready to apply');
  await tap('.layout-tool-apply .btn.primary');
  await page.waitForFunction(() => document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent.match(/Book rebuilt\. Your page layout is still open\.|made again\. Your page layout is still open\./));
  const saved = await api('GET', `/api/books/${book.id}/designs`);
  assert.equal(saved.pageAreas['1'].length, count - 1, 'Apply saves the merged boxes before rebuilding the book');
  assert.ok(await page.$('.design-editor'), 'Applying the merge keeps the editor open');
  // (the first making of the book slid the panel to its Build page: back to the page layouts by the steps above)
  await page.evaluate(() => document.querySelector('.wizard-step[data-step="layout"] .wizard-link')?.click());
  await sleep(700);
  // ---- Apply keeps the corrections made in the reader: a word corrected and two sentences joined there
  // are still so after a box is moved in the reading order and the page is made again.
  const before = await api('GET', `/api/text/${book.id}/p1`);
  const original = await api('GET', '/api/books/' + book.id + '/texts?source=printed&from=0&count=1');
  assert.deepEqual(Object.keys(original), ['p1']);
  assert.match(original.p1.join(' '), /Our reading page/);
  assert.ok(before.sent.length >= 2, 'the fixture page has two sentences at least');
  const mine = structuredClone(before);
  mine.words[0][4] = 'CORRECTED';
  mine.sent = [[mine.sent[0][0], mine.sent[1][1]], ...mine.sent.slice(2)];
  mine.blocks = mine.sent.map((_, i) => [i, i + 1]);
  await api('PUT', `/api/text/${book.id}/p1`, { words: mine.words, sent: mine.sent, clause: mine.clause, blocks: mine.blocks });
  await tap('#layout-tab-order');
  await page.$eval('.design-area:last-child [aria-label="Read it earlier"]', (b) => b.click());
  await sleep(200);
  await tap('.layout-tool-apply .btn.primary');
  await page.waitForFunction(() => /Page 1 made again/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 60000 });
  const after = await api('GET', `/api/text/${book.id}/p1`);
  assert.ok(after.words.some((w) => w[4] === 'CORRECTED'), 'the word corrected in the reader is kept by Apply');
  assert.equal(after.sent.length, mine.sent.length, 'and the two sentences joined there stay joined');

  // ---- From the reader: the window opens on the page open there; closed, the reader goes to the window's page.
  await page.click('#md-close');
  // One heading groups the last five lines as a single sentence until explicitly split.
  const areas = [[0, .1], [.1, .18], [.18, .6]].map(([y, end]) => ({ kind: 'heading', x: .04, w: .5, y, h: end - y }));
  await api('PUT', `/api/books/${book.id}/designs`, { designs: saved.designs, pageAreasChanged: { 3: areas } });
  await page.evaluate(id => window.aef.library.makePages({ id }, [3]), book.id);
  await page.evaluate((id) => window.aef.go(id, '2'), book.id);
  await page.waitForFunction(() => location.hash.endsWith('/2') && !document.body.classList.contains('lib-open'));
  await sleep(800);
  await page.$eval('#btn-layout', (b) => b.click());
  await page.waitForSelector('.design-editor');
  assert.equal(await page.$eval('.layout-tool-tab[aria-selected="true"]', (e) => e.id), 'layout-tab-order', 'opened again on the tab used last (Order)');
  // (an admin: the book's steps above, to reach "Translations & voices"; others: the layouts alone, see prepare-step-test)
  assert.ok(await page.$eval('.wizard-steps', (e) => /Translations & voices/.test(e.textContent)).catch(() => false),
    'an admin: a finished book’s page layouts have the book’s steps above them (Translations & voices)');
  assert.equal(await page.$eval('.design-side h4', (e) => e.textContent), 'Page 2', 'the layout window opens on the reader’s page');
  await page.$$eval('.design-editor button', (bs) => bs.find((b) => /^Next/.test(b.textContent)).click());
  await page.waitForFunction(() => document.querySelector('.design-side h4')?.textContent === 'Page 3');
  await page.click('#md-close');
  await page.waitForFunction(() => location.hash.endsWith('/3'), { timeout: 10000 });

  // Simulate a stale open reader with several saved sentences grouped as one.
  const savedPage = await api('GET', `/api/text/${book.id}/p3`);
  assert.ok(savedPage.sent.length > 1);
  await page.waitForFunction(() => window.aef.views.some(v => Number(v.page.n) === 3 && v.doc));
  await page.evaluate(() => {
    const view = window.aef.views.find(v => Number(v.page.n) === 3);
    view.applyDoc({ ...view.doc, sent: [[0, view.doc.words.length]], blocks: [[0, 1]] });
  });
  const openThird = async () => {
    await page.$eval('#btn-layout', b => b.click());
    await page.waitForFunction(() => document.querySelector('.design-side h4')?.textContent === 'Page 3' &&
      /saved text/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''));
  };
  const matchesReader = doc => page.waitForFunction(expected => {
    const view = window.aef.views.find(v => Number(v.page.n) === 3);
    return JSON.stringify(view?.text?.sent) === JSON.stringify(expected.sent) &&
      JSON.stringify(view?.doc?.words) === JSON.stringify(expected.words);
  }, { timeout: 10000 }, doc);
  await openThird();
  await page.click('#md-close');
  await matchesReader(savedPage);

  // Applying box order must update the same page even without a direct sentence edit.
  await openThird();
  await tap('#layout-tab-order');
  await page.$eval('.design-area:nth-child(2) [aria-label="Read it earlier"]', b => b.click());
  await tap('.layout-tool-apply .btn.primary');
  await page.waitForFunction(() => /Page 3 made again/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 60000 });
  const rebuilt = await api('GET', `/api/text/${book.id}/p3`);
  assert.notEqual(rebuilt.words[0][4], savedPage.words[0][4]);
  await page.click('#md-close');
  await matchesReader(rebuilt);
  assert.equal(rebuilt.sent.length, 3);
  await openThird();
  await tap('.design-area:nth-child(3) .n');
  await tap('#layout-tab-merge');
  await page.$$eval('.design-editor button', bs => bs.find(b => /Split box into lines/.test(b.textContent)).click());
  await tap('.layout-tool-apply .btn.primary');
  await page.waitForFunction(() => /Page 3 made again/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 60000 });
  const split = await api('GET', `/api/text/${book.id}/p3`);
  assert.deepEqual(split.sent.slice(2).map(([a,b]) => split.words.slice(a,b).map(w => w[4]).join(' ')),
    ['Lesson', 'Numbers', 'Rules', 'Vocabulary', 'Notes']);
  await page.$$eval('.layout-tool-apply button', bs => bs.find(b => /Finished/.test(b.textContent)).click());
  await matchesReader(split);

  assert.deepEqual(errors, []);
  console.log('PASS: merge with next, merge with previous, undo, apply/rebuild, and stay in layout editor');
} finally {
  await browser?.close();
  await stopServer(server);
}
