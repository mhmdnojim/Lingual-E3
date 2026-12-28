// The page-layout editor's tools (web/js/designs.js), as the owner uses them:
//  - the open tab is clearly marked;
//  - "Draw an area in reading order": the boxes inside a rectangle drawn are numbered one after the other, the others keep their order;
//  - "Merge in chosen order": the areas chosen are numbered 1, 2 on the page; "Finish merge" joins them;
//  - sentences: numbered on the page (every sentence on the Merge tab), chosen by a click in the order
//    chosen, merged into the first one chosen, the result shown first;
//  - "Draw boxes to read": boxes read again with OCR, checked (numbered sentences), used to replace or add;
//  - Apply shows the pages changed and its progress by the button;
//  - "Play this page aloud" highlights each sentence; "Dictate" writes into the selected area's text.
// Run: node web/tests/layout-tools-test.mjs
import assert from 'node:assert/strict';

process.env.PORT ||= '18940';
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
  // (stand-ins: the browser's dictation, and speech that takes a moment per sentence)
  // (the note of step 2 hidden: this test measures the page's place to the pixel; the note is tested in wizard-test)
  await page.evaluateOnNewDocument(() => { localStorage.setItem('aef3.layoutGuideHidden', 'true'); });
  await page.evaluateOnNewDocument(() => {
    const Fake = class { constructor() { window.__rec = this; } start() { this.started = true; } stop() { this.started = false; this.onend?.(); } };
    window.webkitSpeechRecognition = Fake; window.SpeechRecognition = Fake; // (a browser has one of the two names, or both)
  });
  const api = (method, url, body) => page.evaluate(async (m, u, b) => {
    const r = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const data = await r.json(); if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`); return data;
  }, method, url, body);
  await page.goto(BASE);
  const book = await api('POST', '/api/books', { kind: 'pdf', title: 'Layout tools fixture', importOptions: { language: 'en' } });
  await page.evaluate(async (id, bytes) => { await fetch(`/api/books/${id}/source/pdf`, { method: 'PUT', body: new Uint8Array(bytes) }); }, book.id, [...fixturePdf()]);
  await api('POST', `/api/books/${book.id}/layouts`, { options: { language: 'en' } });
  for (let i = 0; i < 150; i++) { if ((await api('GET', `/api/books/${book.id}/preview`)).state === 'ready') break; await sleep(200); }
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !!window.aef);
  await page.evaluate(() => window.aef.goHome());
  await page.waitForFunction(() => document.body.classList.contains('lib-open'));
  await page.click('#library [role="tab"][data-scope="mine"]');
  await page.waitForSelector(`.book-card[data-id="${book.id}"] .bc-cover`);
  await page.click(`.book-card[data-id="${book.id}"] .bc-cover`);
  await page.waitForSelector('.design-editor', { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll('.design-area').length >= 5, { timeout: 20000 });

  const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null); // (SHOTS=folder: pictures to look at)
  const ui = {
    status: () => page.$eval('.design-controls > .hint[aria-live="polite"]', (e) => e.textContent),
    areas: () => page.$$eval('.design-area', (rows) => rows.map((r) => ({ n: r.querySelector('.n').textContent, text: r.querySelector('.design-area-content').textContent, faded: r.classList.contains('unordered') }))),
    frameLabels: () => page.$$eval('.frames .frame', (gs) => gs.map((g) => g.querySelector('text').textContent)),
    tab: async (name) => { await page.click(`#layout-tab-${name}`); await sleep(150); },
    action: async (label) => {
      const ok = await page.evaluate((l) => { const b = [...document.querySelectorAll('.layout-tool-action')].find((x) => x.textContent.trim().startsWith(l)); if (!b || b.disabled) return false; b.click(); return true; }, label);
      if (!ok) await shot('shot-fail');
      assert.ok(ok, `the button "${label}" is there and enabled; the buttons are: ${await page.$$eval('.layout-tool-action', (b) => b.map((x) => `${x.textContent.trim()}${x.disabled ? ' (off)' : ''}`).join(' | '))}; errors: ${errors.join(' ; ')}`);
      await sleep(150);
    },
    drag: async (x0, y0, x1, y1) => {
      const r = await page.$eval('.design-stage svg.framed', (s) => { const b = s.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
      await page.mouse.move(r.x + r.w * x0, r.y + r.h * y0);
      await page.mouse.down();
      await page.mouse.move(r.x + r.w * x1, r.y + r.h * y1, { steps: 5 });
      await page.mouse.up();
      await sleep(120);
    },
  };
  for (let i = 0; i < 5; i++) await page.click('.design-editor [aria-label="Zoom out"]'); // (the whole page in view: boxes can be drawn anywhere on it)
  await sleep(300);
  const first = await ui.areas();
  assert.ok(first.length >= 5, `areas found: ${first.length}`);

  // ---- The open tab is clearly marked.
  const looks = await page.$$eval('.layout-tool-tab', (tabs) => tabs.map((t) => [t.textContent, t.getAttribute('aria-selected'), getComputedStyle(t).backgroundColor]));
  const marked = looks.filter(([, selected]) => selected === 'true');
  assert.equal(marked.length, 1);
  assert.notEqual(marked[0][2], 'rgba(0, 0, 0, 0)', 'the open tab is filled');
  assert.ok(looks.filter(([, selected]) => selected !== 'true').every(([, , bg]) => bg === 'rgba(0, 0, 0, 0)'), 'the other tabs are not');
  // ---- Ctrl + wheel: the page zooms around the pointer (the point under it stays under it).
  {
    // (a small stage, so the zoomed page is bigger than it and can scroll both ways)
    await page.$eval('.design-stage', (st) => { st.style.width = '110px'; st.style.maxWidth = '110px'; st.style.maxHeight = '110px'; st.style.flex = 'none'; });
    await sleep(150);
    const at = await page.evaluate(() => { // (a point of the page that is in view)
      const st = document.querySelector('.design-stage').getBoundingClientRect(), r = document.querySelector('.design-stage').firstElementChild.getBoundingClientRect();
      const x0 = Math.max(st.left, r.left), x1 = Math.min(st.right, r.right), y0 = Math.max(st.top, r.top), y1 = Math.min(st.bottom, r.bottom);
      return { x: x0 + (x1 - x0) * 0.4, y: y0 + (y1 - y0) * 0.4 };
    });
    // Where the point of the page that was under the pointer is now, from the middle of the stage (px), and the page's width.
    const anchor = await page.evaluate((p) => { const r = document.querySelector('.design-stage').firstElementChild.getBoundingClientRect(); return { fx: (p.x - r.left) / r.width, fy: (p.y - r.top) / r.height, w: r.width }; }, at);
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down('Control');
    for (let k = 0; k < 12; k++) { await page.mouse.wheel({ deltaY: -100 }); await sleep(60); }
    await page.keyboard.up('Control');
    const now = await page.evaluate((f) => {
      const st = document.querySelector('.design-stage'), v = st.getBoundingClientRect(), r = st.firstElementChild.getBoundingClientRect();
      return { dx: r.left + f.fx * r.width - (v.left + st.clientWidth / 2), dy: r.top + f.fy * r.height - (v.top + st.clientHeight / 2), w: r.width };
    }, anchor);
    assert.ok(now.w > anchor.w * 1.5, 'Ctrl + wheel zooms the page in');
    assert.ok(Math.abs(now.dx) < 3 && Math.abs(now.dy) < 3, `the point that was under the pointer is in the middle of the view (${JSON.stringify(now)})`);
    await page.keyboard.down('Control');
    for (let k = 0; k < 12; k++) { await page.mouse.wheel({ deltaY: 100 }); await sleep(60); }
    await page.keyboard.up('Control');
    await page.$eval('.design-stage', (st) => { st.style.width = ''; st.style.maxWidth = ''; st.style.maxHeight = ''; st.style.flex = ''; });
    await sleep(150);
  }
  await ui.tab('order');
  assert.equal(await page.$eval('#layout-tab-order', (t) => t.getAttribute('aria-selected')), 'true');
  assert.notEqual(await page.$eval('#layout-tab-order', (t) => getComputedStyle(t).backgroundColor), 'rgba(0, 0, 0, 0)');

  // ---- A real double-click (two mouse clicks) on a row's text in the list opens it for editing, in place.
  for (const row of [2, 2]) { // (a row not selected yet, then the same row, selected)
    const spot = await page.$eval(`.design-area:nth-child(${row}) .design-area-content`, (e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; });
    await page.mouse.click(spot.x, spot.y, { clickCount: 2, delay: 40 });
    await sleep(200);
    assert.ok(await page.$(`.design-area:nth-child(${row}) textarea.design-area-inline-editor`), 'a double-click on the text makes it editable in the list');
    assert.equal(await page.evaluate(() => document.activeElement?.className.includes('design-area-inline-editor')), true, 'and the typing goes into it');
    await page.keyboard.press('Escape');
    await sleep(150);
    assert.equal(await page.$('textarea.design-area-inline-editor'), null, 'Esc closes it');
  }

  // ---- Sentences: every sentence of the page is shown with its number, as in the reader.
  await page.$eval('button[title^="Show every sentence"]', (b) => b.click());
  await sleep(300);
  assert.ok(await page.$$eval('.layout-sentence-line', (r) => r.length) > 0, 'Sentences shows the sentence boxes');
  assert.ok(await page.$$eval('.layout-sentence-number', (r) => r.length) > 0, 'and their numbers');
  await page.$eval('button[title^="Show every sentence"]', (b) => b.click());
  await sleep(150);
  assert.equal(await page.$$eval('.layout-sentence-line', (r) => r.length), 0, 'and hides them again');

  // ---- Draw an area in reading order: the boxes inside the rectangle are numbered top to bottom, from the smallest number among them.
  const before = first.length;
  await ui.action('Draw an area in reading order');
  await ui.drag(0.0, 0.97, 0.05, 0.995);   // (a rectangle with no box in it: told so, nothing changes)
  assert.match(await ui.status(), /No box has its middle inside/);
  assert.equal((await ui.areas()).length, before);
  // The lower part of the page: its boxes are renumbered among themselves, the number of boxes does not change, the heading stays number 1.
  const topText = (await ui.areas())[0].text;
  await ui.drag(0.0, 0.3, 1.0, 1.0);
  assert.match(await ui.status(), /boxes? numbered \d/);
  let rows = await ui.areas();
  assert.equal(rows.length, before, 'no box was added or lost');
  assert.equal(rows[0].text, topText, 'a box outside the rectangle keeps its number');
  assert.ok(!rows.some((r) => r.faded), 'no box is faded');
  // The whole page: the higher a box, the smaller its number; the heading is number 1.
  await ui.drag(0.0, 0.0, 1.0, 1.0);
  rows = await ui.areas();
  assert.equal(rows.length, before);
  assert.match(rows[0].text, /Our reading page/, 'the heading is number 1');
  const tops = await page.$$eval('.frames .frame', (gs) => gs.map((g) => +g.querySelector('rect').getAttribute('y')));
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b), 'the boxes are in order from the top of the page down');
  await shot('shot-1-order');
  await ui.action('Finish ordering');
  for (let k = 0; k < 4; k++) await page.click('[aria-label="Undo the last layout edit"]').catch(() => {});
  await sleep(150);

  // The rule itself (orderInside), with a page written from the right too.
  const rule = await page.evaluate(async () => {
    const { orderInside } = await import('./js/designs.js');
    const box = (id, x, y, w = 0.2, h = 0.05) => ({ id, x, y, w, h, kind: 'text' });
    const ids = (r) => r.areas.map((a) => a.id).join('');
    const list = [box('A', 0.1, 0.05), box('B', 0.1, 0.2), box('E', 0.1, 0.8), box('C', 0.1, 0.5), box('F', 0.1, 0.95), box('D', 0.6, 0.5)];
    const low = orderInside(list, { x: 0, y: 0.45, w: 1, h: 0.45 }); // (E, C and D are inside: they take the places from the third on; A and B stay; F is outside)
    const row = [box('X', 0.7, 0.1), box('Y', 0.4, 0.1), box('Z', 0.1, 0.1)];
    return { low: ids(low), inside: low.inside, first: low.first, ltr: ids(orderInside(row, { x: 0, y: 0, w: 1, h: 1 })), rtl: ids(orderInside(row, { x: 0, y: 0, w: 1, h: 1 }, true)) };
  });
  assert.deepEqual([rule.low, rule.inside, rule.first], ['ABCDEF', 3, 3], 'the boxes inside take the places from the smallest number; those outside keep their order');
  assert.equal(rule.ltr, 'ZYX', 'left to right'); assert.equal(rule.rtl, 'XYZ', 'right to left (Arabic and the like)');

  // A new area (read again from the page) is numbered where it is on the page: after the area just before it in
  // reading order, whatever order the list was in; the others keep their order.
  const byPosition = await page.evaluate(async () => {
    const { insertByPosition } = await import('./js/designs.js');
    const box = (id, x, y, w = 0.3, h = 0.04) => ({ id, x, y, w, h, kind: 'text' });
    const ids = (l) => l.map((a) => a.id).join('');
    const out = {};
    const lines = [box('T', 0.1, 0.05), box('A', 0.1, 0.2), box('B', 0.1, 0.3), box('C', 0.1, 0.5)]; // (a column)
    insertByPosition(lines, box('N', 0.1, 0.35)); out.between = ids(lines); // under B, above C
    const first = [box('A', 0.1, 0.2), box('B', 0.1, 0.5)];
    insertByPosition(first, box('N', 0.1, 0.05)); out.first = ids(first);
    const last = [box('A', 0.1, 0.2), box('B', 0.1, 0.5)];
    insertByPosition(last, box('N', 0.1, 0.9)); out.last = ids(last);
    const cols = [box('L1', 0.05, 0.2, 0.4), box('L2', 0.05, 0.5, 0.4), box('R1', 0.55, 0.2, 0.4, 0.4)]; // (two columns, the right one tall: the left one first)
    insertByPosition(cols, box('N', 0.05, 0.3, 0.4)); out.column = ids(cols);
    const jumbled = [box('C', 0.1, 0.5), box('A', 0.1, 0.1), box('B', 0.1, 0.3)]; // (a list not in page order: the others keep theirs)
    insertByPosition(jumbled, box('N', 0.1, 0.35)); out.jumbled = ids(jumbled);
    return out;
  });
  assert.deepEqual(byPosition, { between: 'TABNC', first: 'NAB', last: 'ABN', column: 'L1NL2R1', jumbled: 'CABN' }, JSON.stringify(byPosition));

  // ---- Merge in chosen order: the areas chosen are numbered on the page; Finish merge joins them.
  await ui.tab('merge');
  await ui.action('Merge in chosen order');
  const clickFrame = async (k) => {
    const c = await page.$eval(`.frames .frame[data-k="${k}"] > rect:first-child`, (r) => { const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await page.mouse.click(c.x, c.y); await sleep(120);
  };
  await clickFrame(3); await clickFrame(1);
  const picks = await page.$$eval('.frames .frame.merge-picked', (gs) => gs.map((g) => [g.dataset.k, g.querySelector('.merge-pick text').textContent]));
  assert.deepEqual(picks.sort(), [['1', '2'], ['3', '1']], 'area 4 was chosen first (1), area 2 second (2)');
  assert.match(await ui.status(), /4 → 2/);
  await shot('shot-2-merge-areas');
  const finish = await page.$eval('.layout-tool-action.primary', (b) => b.textContent);
  assert.match(finish, /Finish merge: join 2 areas/);
  await ui.action('Finish merge');
  assert.equal((await ui.areas()).length, before - 1, 'the two areas became one');
  assert.match(await ui.status(), /draft: press Apply changes/);
  await page.click('[aria-label="Undo the last layout edit"]');
  await sleep(150);

  // ---- Sentences: every sentence numbered on the page; a click chooses it; numbers follow the order chosen.
  await page.waitForFunction(() => document.querySelectorAll('.layout-sentence-hit').length >= 8, { timeout: 15000 });
  const numbers = await page.$$eval('.frames .layout-sentence-number text', (t) => t.map((x) => x.textContent));
  assert.ok(numbers.length >= 8, `sentence numbers on the page: ${numbers.join(',')}`);
  const hit = (n) => `.layout-sentence-hit[data-sentence="${n}"]`;
  const ids = await page.$$eval('.layout-sentence-hit', (h) => [...new Set(h.map((x) => x.dataset.sentence))]);
  const rowsText = await page.$$eval('.layout-sentence-merge-row', (r) => r.map((x) => x.textContent));
  const nth = (word) => rowsText.findIndex((t) => t.includes(word));
  const fourth = ids[nth('And a fourth one follows.')], second = ids[nth('First paragraph has one sentence.')];
  await page.click(hit(fourth)); await sleep(120);
  await page.click(hit(second)); await sleep(120);
  const pickedNumbers = await page.$$eval('.frames .layout-sentence-number.picked text', (t) => t.map((x) => x.textContent));
  assert.deepEqual(pickedNumbers.sort(), ['1', '2'], 'the sentences chosen are numbered 1, 2 on the page');
  await shot('shot-3-sentences');
  assert.match(await page.$eval('.layout-merge-preview', (e) => e.textContent), /And a fourth one follows\. First paragraph has one sentence\./, 'the result is shown first, in the order chosen');
  await ui.action('Merge selected sentences (2)');
  assert.match(await ui.status(), /Merged 2 sentences in the order you chose them/);
  rows = await ui.areas();
  assert.ok(rows.some((r) => r.text.includes('And a fourth one follows. First paragraph has one sentence.')), 'the first chosen sentence now holds the second');
  await page.click('[aria-label="Undo the last layout edit"]');
  await sleep(150);

  // ---- Draw boxes to read: two boxes, read with OCR, checked, used.
  await ui.tab('read');
  await ui.action('Draw boxes to read');
  await ui.drag(0.04, 0.27, 0.9, 0.33);
  await ui.drag(0.04, 0.4, 0.9, 0.45);
  assert.equal(await page.$$eval('.layout-reread-box', (g) => g.length), 2, 'two boxes drawn on the page (A and B)');
  assert.deepEqual(await page.$$eval('.layout-reread-box text', (t) => t.map((x) => x.textContent)), ['A', 'B']);
  await ui.action('Read 2 boxes');
  await page.waitForSelector('.layout-ocr-review-box', { timeout: 60000 });
  const reviewBoxes = await page.$$eval('.layout-ocr-review-box', (b) => b.map((x) => x.textContent));
  assert.equal(reviewBoxes.length, 2, 'each box is checked on its own');
  await shot('shot-4-reread');
  const reviewNumbers = await page.$$eval('.layout-ocr-review-row .layout-merge-order', (t) => t.map((x) => x.textContent));
  assert.deepEqual(reviewNumbers, reviewNumbers.map((_, i) => String(i + 1)), 'its sentences are numbered one after the other');
  assert.ok((await page.$$('.frames .layout-sentence-number')).length >= 2, 'the sentences found are numbered on the page');
  const areasBefore = (await ui.areas()).length;
  await page.evaluate(() => [...document.querySelectorAll('.layout-ocr-review .btn.primary')].find((b) => /Use selected sentences/.test(b.textContent)).click());
  await sleep(200);
  assert.match(await ui.status(), /2 boxes used in the layout draft/);
  assert.ok((await ui.areas()).length >= areasBefore, 'boxes replaced an area or were added');

  // ---- Apply: the pages changed are listed; the progress is by the button.
  const changed = await page.$$eval('.layout-changed-page', (b) => b.map((x) => x.textContent));
  assert.deepEqual(changed, ['1'], 'page 1 has changes not applied yet');
  assert.match(await page.$eval('.layout-tool-apply .btn.primary', (b) => b.textContent), /Apply changes & build the book \(1 page changed\)/);
  await page.click('.layout-tool-apply .btn.primary');
  await page.waitForFunction(() => /Book rebuilt/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 120000 });
  assert.equal(await page.$$eval('.layout-changed-page', (b) => b.length), 0, 'applied: nothing is waiting any more');
  assert.equal(await page.$eval('.layout-tool-apply .rec-progress', (b) => b.hidden), true);

  // ---- The book is made now: Apply makes again only the page with changes.
  const status = () => page.$eval('.design-controls > .hint[aria-live="polite"]', (e) => e.textContent);
  await page.waitForFunction(() => /Book rebuilt/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || '') && document.querySelectorAll('.design-area').length > 1, { timeout: 30000 });
  await sleep(800);
  // (the panel slid to its Build page: back to the page layouts by the steps above)
  await page.evaluate(() => document.querySelector('.wizard-step[data-step="layout"] .wizard-link')?.click());
  await sleep(700);
  const madeBefore = (await api('GET', `/api/books/${book.id}`)).updated;
  await ui.tab('merge');
  const before2 = (await ui.areas()).length;
  await page.$eval('.design-area:first-child .n', (e) => e.click());
  await ui.action('Merge with next area');
  assert.equal((await ui.areas()).length, before2 - 1, 'merged in the draft');
  assert.match(await page.$eval('.layout-tool-apply .btn.primary', (b) => b.textContent), /Apply changes to page 1$/);
  await sleep(1100); // (the book's time stamp counts seconds)
  await page.click('.layout-tool-apply .btn.primary');
  await page.waitForFunction(() => /Page 1 made again/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 120000 });
  const job = await api('GET', `/api/books/${book.id}/job`);
  assert.deepEqual(job.job.pages, [1], 'only page 1 was made again');
  assert.equal(job.status, 'ready');
  assert.ok(job.book.updated > madeBefore, 'the book knows it changed');
  assert.equal(await page.$$eval('.layout-changed-page', (b) => b.length), 0);
  await sleep(800);
  assert.equal((await ui.areas()).length, before2 - 1, 'the merged layout is kept after applying');
  { // The strip of pages under the page: a made book's small thumbnails, not its big page pictures (a slow connection).
    const strip = await page.$$eval('.design-thumb img', (imgs) => imgs.map((i) => i.getAttribute('src')));
    assert.ok(strip.length && strip.every((s) => /\/thumbs\/\d+\.webp/.test(s)), `the strip shows thumbnails: ${strip.join(' ')}`);
    assert.equal(await page.evaluate(async (u) => (await fetch(u)).status, strip[0]), 200, 'the thumbnail is there');
    // Made once: other clicks do not make its pictures again (on a slow connection they stayed black).
    await page.evaluate(() => { window.__thumb = document.querySelector('.design-thumb img'); });
    await ui.tab('order'); await ui.tab('merge');
    await page.click('.design-page-tools button[title="Show or hide boxes"]'); await page.click('.design-page-tools button[title="Show or hide boxes"]');
    assert.ok(await page.evaluate(() => document.querySelector('.design-thumb img') === window.__thumb), 'the strip is not made again');
    assert.equal(await page.$eval('.design-thumb[aria-current="page"] span', (s) => s.textContent), '1', 'the page open is marked');
  }
  { // A page being read (slowed down here): the label above the page says so and its boxes are faded; then its boxes
    // are saved by themselves, and the page is not made again (no OCR: its boxes come from the book's own text).
    const jobBefore = (await api('GET', `/api/books/${book.id}/job`)).job;
    const slow = (req) => {
      if (req.method() === 'POST' && /\/layout\/2$/.test(new URL(req.url()).pathname)) setTimeout(() => req.continue(), 2000);
      else req.continue();
    };
    await page.setRequestInterception(true);
    page.on('request', slow);
    await page.select('select[aria-label="Go to source page"]', '2');
    await page.waitForSelector('.design-work:not([hidden])', { timeout: 1500 });
    assert.match(await page.$eval('.design-work', (e) => e.textContent), /Reading this page/);
    assert.ok(await page.$('.design-stage.reading'), 'the boxes are faded while the page is read');
    assert.match(await ui.status(), /Reading page 2/);
    assert.equal(await page.$eval('.design-thumb[aria-current="page"] span', (s) => s.textContent), '2', 'page 2 is marked in the strip');
    assert.ok(await page.evaluate(() => document.querySelector('.design-thumb img') === window.__thumb), 'still the same strip');
    await shot('shot-9-reading');
    if (process.env.SHOTS) { // (a copy of the strip on top of everything: the steps above the editor push it out of sight here)
      await page.evaluate(() => {
        const copy = document.querySelector('.design-strip').cloneNode(true);
        Object.assign(copy.style, { position: 'fixed', left: '0', top: '0', width: '600px', zIndex: 99999, background: 'var(--surface)' });
        copy.id = 'strip-copy'; (document.querySelector('dialog[open]') || document.body).append(copy);
      });
      await (await page.$('#strip-copy')).screenshot({ path: `${process.env.SHOTS}/shot-9b-strip.png` });
      await page.evaluate(() => document.getElementById('strip-copy').remove());
    }
    await page.waitForFunction(() => document.querySelector('.design-work').hidden, { timeout: 15000 });
    assert.equal(await page.$('.design-stage.reading'), null, 'read: the boxes are not faded');
    page.off('request', slow);
    await page.setRequestInterception(false);
    const saved2 = async () => (await api('GET', `/api/books/${book.id}/designs`)).pageAreas?.['2'];
    for (let i = 0; i < 50 && !(await saved2()); i++) await sleep(200);
    assert.ok(await saved2(), 'page 2: its boxes are saved by themselves');
    assert.deepEqual((await api('GET', `/api/books/${book.id}/job`)).job, jobBefore, 'page 2 was not made again');
    // Apply with no change: nothing is made again.
    await page.click('.layout-tool-apply .btn.primary');
    await page.waitForFunction(() => /Page 2 has no changes: there is nothing to apply/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 3000 });
    await sleep(700);
    assert.deepEqual((await api('GET', `/api/books/${book.id}/job`)).job, jobBefore, 'Apply with no change made nothing again');
    await page.select('select[aria-label="Go to source page"]', '1');
    await sleep(300);
  }

  // ---- One Read button, named after the Scope: all / next / previous pages get boxes round the paragraphs of their
  // text at once (no OCR, nothing made again), saved. "Draw to delete" is in the Read tab too.
  await ui.tab('read');
  const scope = async (value) => { await page.select('select[aria-label="Apply page layout changes to"]', value); await sleep(150); };
  const readLabels = () => page.$$eval('.layout-tool-action', (b) => b.map((x) => `${x.textContent.trim()}${x.disabled ? ' (off)' : ''}`));
  {
    const jobBefore = (await api('GET', `/api/books/${book.id}/job`)).job;
    assert.deepEqual(await page.$$eval('select[aria-label="Apply page layout changes to"] option', (o) => o.map((x) => x.textContent)),
      ['This page only', 'All pages', 'Next pages', 'Previous pages', 'Selected area', 'Page range', 'Specific pages'], 'the scopes, in this order');
    const labels = await readLabels();
    assert.equal(labels[0], 'Read this page only', 'the Read button is named after the Scope');
    assert.ok(labels.includes('Draw to delete'), `Draw to delete in the Read tab: ${labels.join(' | ')}`);
    for (const old of ['Read this page again', 'Read the selected area again', 'Read next pages']) assert.ok(!labels.includes(old), `no "${old}" button any more`);
    for (const [value, name] of [['all', 'Read all pages'], ['next', 'Read next pages'], ['previous', 'Read previous pages (off)'], ['area', 'Read selected area (off)'],
      ['range', 'Read page range'], ['specific', 'Read specific pages']]) {
      await scope(value);
      assert.equal((await readLabels())[0], name, `the Scope "${value}"`);
    }
    await scope('all');
    assert.match(await page.$eval('.layout-tool-apply .btn.primary', (b) => b.textContent), /Apply changes to page 1$/, 'the Scope chosen to read does not make all pages again');
    await scope('next');
    await shot('shot-10-read-pages');
    await ui.action('Read next pages');
    await page.waitForFunction(() => /Boxes put on 1 page from the book’s text, and saved/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 10000 });
    let saved = await api('GET', `/api/books/${book.id}/designs`);
    assert.ok(saved.pageAreas['2']?.length >= 4, 'page 2 has its paragraph boxes');
    assert.ok(saved.auto.includes(2), 'marked as put by the app');
    await scope('all');
    await ui.action('Read all pages');
    await page.waitForFunction(() => /Boxes put on 2 pages/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 10000 });
    saved = await api('GET', `/api/books/${book.id}/designs`);
    assert.deepEqual(saved.auto, [1, 2]);
    assert.equal((await ui.areas()).length, saved.pageAreas['1'].length, 'the page open shows its new boxes');
    assert.equal(await page.$$eval('.layout-changed-page', (b) => b.length), 0, 'nothing left to apply');
    assert.deepEqual((await api('GET', `/api/books/${book.id}/job`)).job, jobBefore, 'no page was made again');
    await scope('page');
  }

  // ---- Deleting: the red × of the box chosen; "Draw to delete" takes out what is under the box drawn (whole boxes, or
  // the lines of a box: it is cut in two; a part with words beside it is not read).
  {
    const cut = await page.evaluate(async () => {
      const { cutAreas } = await import('/web/js/designs.js');
      const box = { x: 0.1, y: 0.1, w: 0.8, h: 0.3, kind: 'paragraph' };
      const words = [0.12, 0.22, 0.32].flatMap((y) => [{ x: 0.12, y, w: 0.3, h: 0.03 }, { x: 0.5, y, w: 0.3, h: 0.03 }]);
      return {
        line: cutAreas([box], { x: 0.05, y: 0.2, w: 0.9, h: 0.06 }, words),
        part: cutAreas([box], { x: 0.48, y: 0.2, w: 0.4, h: 0.06 }, words),
        all: cutAreas([box], { x: 0, y: 0, w: 1, h: 1 }, words),
        shapes: cutAreas([box], { x: 0.05, y: 0.2, w: 0.9, h: 0.06 }, null),
        kept: cutAreas([{ ...box, kind: 'skip' }, { ...box, text: 'Typed.' }], { x: 0.05, y: 0.2, w: 0.9, h: 0.06 }, words),
      };
    });
    const round = (a) => a.map((x) => [x.y, x.h].map((v) => Math.round(v * 1000) / 1000));
    assert.equal(cut.line.cut, 1);
    assert.deepEqual(round(cut.line.areas), [[0.1, 0.054], [0.316, 0.084]], 'the middle line is out: the box is in two, fitted to the lines kept');
    assert.equal(cut.part.hidden, 1);
    assert.deepEqual(cut.part.areas.map((a) => a.kind), ['paragraph', 'skip'], 'a word with words beside it: not read');
    assert.equal(cut.all.deleted, 1); assert.equal(cut.all.areas.length, 0);
    assert.deepEqual(round(cut.shapes.areas), [[0.1, 0.1], [0.26, 0.14]], 'a page not read yet: cut by the shapes');
    assert.equal(cut.kept.typed, 1); assert.equal(cut.kept.areas.length, 2, 'a box not read, and one with typed text, stay');

    const n0 = (await ui.areas()).length;
    await page.$eval('.design-area:nth-child(1) .n', (e) => e.click());
    await page.waitForSelector('.layout-area-delete', { timeout: 3000 });
    await shot('shot-11-delete-box');
    const x = await page.$eval('.layout-area-delete circle', (c) => { const b = c.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await page.mouse.click(x.x, x.y);
    await sleep(200);
    assert.equal((await ui.areas()).length, n0 - 1, 'the red × deleted the box');
    assert.match(await ui.status(), /Box 1 deleted/);
    await page.click('button[aria-label="Undo the last layout edit"]');
    await sleep(200);
    assert.equal((await ui.areas()).length, n0, 'Undo brought it back');

    await page.click('.design-erase');
    assert.equal(await page.$eval('.design-erase', (b) => [b.getAttribute('aria-pressed'), b.textContent].join(' ')), 'true Stop deleting');
    const f = await page.$eval('.frames .frame[data-k="0"] rect', (r) => {
      const vb = r.ownerSVGElement.viewBox.baseVal;
      return { x: +r.getAttribute('x') / vb.width, y: +r.getAttribute('y') / vb.height, w: +r.getAttribute('width') / vb.width, h: +r.getAttribute('height') / vb.height };
    });
    await ui.drag(Math.max(0, f.x - 0.01), Math.max(0, f.y - 0.005), Math.min(1, f.x + f.w + 0.01), f.y + f.h + 0.005);
    assert.equal((await ui.areas()).length, n0 - 1, 'the box drawn over is deleted');
    assert.match(await ui.status(), /1 box deleted\. Undo takes it back/);
    assert.equal(await page.$eval('.design-erase', (b) => b.getAttribute('aria-pressed')), 'true', 'the tool stays on');
    await page.click('.design-erase');
    await page.click('button[aria-label="Undo the last layout edit"]');
    await sleep(200);
    assert.equal((await ui.areas()).length, n0);
  }

  // ---- Read this page only: a real new reading of the page (not the book's saved text).
  await ui.action('Read this page only');
  await page.waitForFunction(() => /read using PDF text/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 60000 });
  assert.equal((await ui.areas()).length, before2, 'the areas were found again');

  // ---- Read selected area (the Scope "Selected area"): its text is replaced at once.
  await page.$eval('.design-area:nth-child(2) .n', (e) => e.click()); // (not by its place on the screen: the pinned tools can be over it)
  await scope('area');
  await ui.action('Read selected area');
  await page.waitForFunction(() => /Area 2 read again: \d+ sentence/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 60000 });
  assert.equal(await page.$('.layout-ocr-review'), null, 'no extra step');
  assert.match(await page.$eval('.layout-tool-apply .btn.primary', (b) => b.textContent), /Apply changes to page 1$/);
  await scope('page');
  void status;


  // ---- Audio: the book's recordings are added here; a play button is put, dragged, listened to.
  await ui.tab('audio');
  await page.waitForSelector('.layout-panel-host .media-box', { timeout: 5000 });
  assert.match(await page.$eval('.layout-panel-host .media-box', (e) => e.textContent), /Add a folder….*Add files…/s);
  {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const wav = Buffer.alloc(44 + 800); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 800, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
    wav.write('data', 36); wav.writeUInt32LE(800, 40);
    const file = path.join(os.tmpdir(), 'Fixture_1.01.wav'); fs.writeFileSync(file, wav);
    const input = await page.$('.layout-panel-host .media-box input[type=file]:not([webkitdirectory])');
    await input.uploadFile(file);
  }
  await page.waitForFunction(() => /1 recording/.test(document.querySelector('.layout-panel-host .media-box')?.textContent || ''), { timeout: 30000 });
  // Scripts: every recording with its state; some or all can be written; pause and cancel are there.
  await page.waitForSelector('.layout-audio-step .media-scripts:not([hidden]) .media-script-row', { timeout: 10000 });
  assert.match(await page.$eval('.media-script-sum', (e) => e.textContent), /0 of 1 written/);
  assert.match(await page.$eval('.media-script-row .media-script-state', (e) => e.textContent), /Not written yet/);
  assert.equal(await page.$eval('.media-script-buttons .btn.primary', (b) => b.disabled), true, 'nothing chosen: nothing to write');
  await page.click('.media-script-all input');
  assert.equal(await page.$eval('.media-script-buttons .btn.primary', (b) => b.disabled), false, 'one chosen');
  assert.ok(await page.$eval('.media-script-buttons', (e) => /Pause/.test(e.textContent) && /Cancel/.test(e.textContent)), 'pause and cancel');
  await page.click('.media-script-all input');
  await shot('shot-8-scripts');
  // In the Audio tab a click or a drag on the page draws no box (the ▶ are dragged; files are added from the list).
  const areasBeforeAudio = (await ui.areas()).length;
  await ui.drag(0.05, 0.9, 0.3, 0.97);
  assert.equal((await ui.areas()).length, areasBeforeAudio, 'no box is drawn in the Audio tab');
  assert.match(await ui.status(), /Drag a ▶ to move it/);
  // Add play buttons…: the tool at the top of the tab (in sight): the book's files listed; a tap on one puts its ▶ on
  // this page at once, where the page is seen; it is dragged where it belongs. The list stays open.
  assert.ok(await page.$eval('.layout-tool-panel', (e) => !!e.querySelector('.layout-place-tool')), 'the tool is at the top, in the pinned part');
  await ui.action('Add play buttons…');
  await page.waitForSelector('.layout-place-file.current', { timeout: 10000 });
  assert.match(await page.$eval('.layout-place-now', (e) => e.textContent), /Tap a file: its ▶ is put on page 1 at once/);
  const tapped = Date.now();
  await page.click('.layout-place-file.current');
  await page.waitForSelector('.layout-play-marker', { timeout: 1500 });
  assert.ok(Date.now() - tapped < 1500, 'the ▶ is shown at once');
  await page.waitForSelector('.layout-play-marker:not(.pending)', { timeout: 10000 });
  assert.match(await ui.status(), /Track 1\.01 is on page 1: drag it where it belongs/);
  assert.match(await page.$eval('.layout-play-marker .layout-play-name', (e) => e.textContent), /^1\.01$/, 'the ▶ has its number beside it');
  assert.ok(await page.$('.layout-place-tool.placing'), 'the files stay listed after the last one');
  const placed = (await api('GET', `/api/books/${book.id}`)).pages[0].a;
  assert.equal(placed.length, 1, 'the play button is on page 1');
  const pageBox = await page.$eval('.design-editor svg.framed', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const markerCenter = (k = 0) => page.$$eval('.layout-play-marker circle', (cs, i) => { const r = cs[i].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, k);
  { // dragged, with the list open
    const m = await markerCenter();
    await page.mouse.move(m.x, m.y); await page.mouse.down();
    await page.mouse.move(pageBox.x + pageBox.w * 0.3, pageBox.y + pageBox.h * 0.8, { steps: 6 }); await page.mouse.up();
  }
  await page.waitForFunction(() => /Play button saved/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 10000 });
  const moved = (await api('GET', `/api/books/${book.id}`)).pages[0].a;
  assert.ok(moved.length === 1 && moved[0].x < placed[0].x - 50 && moved[0].y > placed[0].y + 20, `dragging the button moved it: ${JSON.stringify([placed[0], moved[0]])}`);
  assert.equal((await ui.areas()).length, areasBeforeAudio, 'dragging a ▶ draws no box');
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.layout-button-row .btn')].some((b) => b.textContent.trim() === 'Listen')), 'it can be listened to from the list');
  // Three more files: the first of them is marked; its + or a tap puts one; Add puts the one marked; on another page too.
  {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const wav = fs.readFileSync(path.join(os.tmpdir(), 'Fixture_1.01.wav'));
    const more = ['Fixture_1.02.wav', 'Fixture_1.03.wav', 'Fixture_1.04.wav'].map((n, k) => { const f = path.join(os.tmpdir(), n); fs.writeFileSync(f, Buffer.concat([wav, Buffer.from([k])])); return f; });
    await (await page.$('.layout-panel-host .media-box input[type=file]:not([webkitdirectory])')).uploadFile(...more);
    await page.waitForFunction(() => /4 recordings/.test(document.querySelector('.layout-panel-host .media-box')?.textContent || ''), { timeout: 30000 });
  }
  assert.equal(await page.$eval('.layout-audio-step[data-step="files"]', (d) => d.open), true, 'the files part stays open when files are added');
  await page.waitForFunction(() => /Track 1\.02/.test(document.querySelector('.layout-place-file.current')?.textContent || ''), { timeout: 10000 });
  assert.ok(await page.$('.layout-place-tool.placing'), 'the list is still open');
  assert.equal(await page.$$eval('.layout-place-add', (b) => b.length), 4, 'a + by every file');
  await page.evaluate(() => [...document.querySelectorAll('.layout-place-files li')].find((li) => /Track 1\.03/.test(li.textContent)).querySelector('.layout-place-add').click());
  await ui.action('Add Track 1.02'); // (at once, while the one before is saved)
  await page.waitForFunction(() => document.querySelectorAll('.layout-play-marker:not(.pending)').length === 3, { timeout: 10000 });
  assert.match(await page.$eval('.layout-place-file.current', (e) => e.textContent), /Track 1\.04/, 'the next file without a ▶ is marked');
  {
    const [a, b2] = await Promise.all([markerCenter(1), markerCenter(2)]);
    assert.ok(Math.hypot(a.x - b2.x, a.y - b2.y) > 20, 'two ▶ added one after the other are not on top of each other');
  }
  // Another page: the list stays open; Track 1.04 is put there.
  await page.select('select[aria-label="Go to source page"]', '2');
  await page.waitForFunction(() => document.querySelector('.layout-place-tool.placing') && /Track 1\.04/.test(document.querySelector('.layout-place-file.current')?.textContent || '')
    && !document.querySelector('.layout-play-marker'), { timeout: 10000 });
  await page.click('.layout-place-file.current');
  await page.waitForFunction(() => document.querySelectorAll('.layout-play-marker:not(.pending)').length === 1, { timeout: 10000 });
  assert.match(await page.$eval('.layout-place-files', (e) => e.textContent), /Track 1\.01✓ p\. 1/, 'each file says its pages');
  await shot('shot-6b-placing');
  {
    const pages = (await api('GET', `/api/books/${book.id}`)).pages;
    const on = (n) => pages.find((p) => String(p.n) === n).a.map((a) => a.title).sort();
    assert.deepEqual(on('1'), ['Track 1.01', 'Track 1.02', 'Track 1.03']);
    assert.deepEqual(on('2'), ['Track 1.04']);
  }
  await page.select('select[aria-label="Go to source page"]', '1');
  await page.waitForFunction(() => document.querySelectorAll('.layout-play-marker').length === 3, { timeout: 10000 });
  await ui.action('Finish');
  assert.equal(await page.$('.layout-place-tool.placing'), null, 'Finish closes the list');
  // A ▶ tapped is chosen (a ring, a red ×): Delete (or Backspace) removes it at once; its red × too (a phone has no
  // Delete key). No area box is removed.
  {
    const onPage1 = async (count) => {
      for (let i = 0; i < 50 && (await api('GET', `/api/books/${book.id}`)).pages[0].a.length !== count; i++) await sleep(200);
      return (await api('GET', `/api/books/${book.id}`)).pages[0].a.length;
    };
    const m = await markerCenter(2);
    await page.mouse.click(m.x, m.y);
    await page.waitForSelector('.layout-play-marker.chosen .layout-play-ring', { timeout: 1500 });
    assert.ok(await page.$('.layout-play-delete'), 'the ▶ chosen has a red ×');
    assert.match(await ui.status(), /chosen: drag it to move it, or press Delete/);
    await shot('shot-6c-chosen');
    const pressed = Date.now();
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => document.querySelectorAll('.layout-play-marker').length === 2, { timeout: 1500 });
    assert.ok(Date.now() - pressed < 1500, 'the ▶ is gone at once');
    assert.equal(await page.$('.layout-play-delete'), null, 'no red × when none is chosen');
    assert.equal(await onPage1(2), 2, 'Delete removed it from the page');
    assert.equal((await ui.areas()).length, areasBeforeAudio, 'Delete in the Audio tab removes no box');
    await page.keyboard.press('Backspace'); // (none chosen: nothing removed, the user is told what to do)
    assert.match(await ui.status(), /Tap a ▶ on the page first/);
    const m2 = await markerCenter(1);
    await page.mouse.click(m2.x, m2.y);
    await page.waitForSelector('.layout-play-delete', { timeout: 1500 });
    const x = await page.$eval('.layout-play-delete circle', (c) => { const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await page.mouse.click(x.x, x.y);
    await page.waitForFunction(() => document.querySelectorAll('.layout-play-marker').length === 1, { timeout: 1500 });
    assert.equal(await onPage1(1), 1, 'its red × removed it from the page');
    assert.equal((await ui.areas()).length, areasBeforeAudio, 'no box is removed or drawn');
  }
  // The parts of the tab open and close.
  // (clicked as the element: the pinned tool at the top of the panel can be over it)
  await page.$eval('.layout-audio-step[data-step="files"] > summary', (s) => s.click());
  assert.equal(await page.$eval('.layout-audio-step[data-step="files"]', (d) => d.open), false, 'a part closes');
  await page.$eval('.layout-audio-step[data-step="files"] > summary', (s) => s.click());
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.layout-tool-action')].some((b) => /Make new audio/.test(b.textContent) && !b.disabled)), 'new audio can be made for a finished book');
  await shot('shot-6-audio');

  // ---- Play this page aloud: each sentence highlighted as it is read.
  await page.evaluate(() => {
    window.__said = [];
    window.speechSynthesis.speak = (u) => { window.__said.push(u.text); setTimeout(() => u.onend?.(), 700); };
  });
  await ui.tab('read');
  await ui.action('Play this page aloud');
  await page.waitForSelector('.layout-active-sentence', { timeout: 5000 });
  assert.match(await ui.status(), /each one highlighted as it is read/);
  assert.ok(await page.$('.layout-sentence-number.active'), 'the sentence being read has its number marked');
  await shot('shot-5-play');
  await ui.action('Stop reading');

  // ---- Audio tab: play mode (a click on a sentence reads from it); new audio made inside the window.
  const centerOf = async (n) => page.$$eval('.layout-sentence-hit', (els, k) => { const r = els[k].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, n);
  await page.click('.layout-tool-apply .btn.primary'); // (new audio is made from the sentences of the book: apply what was read again)
  await page.waitForFunction(() => /Page 1 made again/.test(document.querySelector('.design-controls > .hint[aria-live="polite"]')?.textContent || ''), { timeout: 120000 });
  await ui.tab('audio');
  await ui.action('Play mode');
  await page.waitForSelector('.layout-sentence-hit', { timeout: 10000 });
  await page.evaluate(() => { window.__said = []; });
  const hitCount = await page.$$eval('.layout-sentence-hit', (els) => els.length);
  assert.ok(hitCount >= 2, 'every sentence of the page can be clicked');
  {
    const c = await centerOf(1);
    await page.mouse.click(c.x, c.y);
  }
  await page.waitForFunction(() => window.__said.length > 0, { timeout: 5000 });
  assert.ok(await page.$('.layout-active-sentence'), 'the sentence clicked is being read');
  await ui.action('Stop reading');
  await ui.action('Play mode: on');
  await ui.action('Make new audio (natural voice)…');
  await page.waitForSelector('.layout-sentence-hit', { timeout: 10000 });
  {
    const c = await centerOf(0);
    await page.mouse.click(c.x, c.y);
  }
  await page.waitForFunction(() => [...document.querySelectorAll('.layout-tool-panel .layout-tool-action, .layout-panel-host .btn')].some((b) => /Create audio… \(1\)/.test(b.textContent) && !b.disabled), { timeout: 10000 }).catch(async () => {
    assert.fail(`no Create audio button: ${await page.$eval('.design-controls', (e) => e.textContent.slice(0, 600))}`);
  });
  await page.evaluate(() => [...document.querySelectorAll('.layout-panel-host .btn, .layout-tool-panel .btn')].find((b) => /Create audio… \(1\)/.test(b.textContent)).click());
  await page.waitForSelector('.layout-panel-host .rec-form', { timeout: 10000 }).catch(async (e) => { assert.fail(`no form: ${await page.$eval('.design-controls', (x) => x.textContent.slice(0, 500))} | errors ${JSON.stringify(errors)}`); });
  assert.ok(await page.$('.layout-panel-host .rec-form [data-role="audio-voice"]'), 'the voice choices are in the layout window itself');
  assert.ok(await page.$('.design-editor'), 'the layout window is still open');
  await shot('shot-7-new-audio');
  await page.evaluate(() => [...document.querySelectorAll('.layout-panel-host .rec-form .btn')].find((b) => b.textContent.trim() === 'Cancel').click());
  await page.waitForFunction(() => !document.querySelector('.layout-panel-host .rec-form'), { timeout: 5000 });
  assert.ok(await page.$('.design-editor'), 'cancel keeps the layout window open');
  {
    // the title and the close button of the window are in view
    const box = await page.$eval('#md-close', (b) => { const r = b.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, right: r.right }; });
    assert.ok(box.top >= 0 && box.bottom <= (await page.evaluate(() => innerHeight)), 'the window’s close button is visible');
  }

  // ---- Dictate: the microphone writes into the text of the selected area.
  await ui.tab('text');
  await page.click('.design-area:nth-child(2) .n');
  await ui.action('Dictate');
  assert.equal(await page.evaluate(() => window.__rec.started), true, 'listening');
  assert.ok(await page.$('.design-area-text-editor'), 'the text of the box is open for writing');
  await page.evaluate(() => window.__rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'Dictated words go here.' }], { isFinal: true })] }));
  assert.match(await page.$eval('.design-area-text-editor', (t) => t.value), /Dictated words go here\./);
  await ui.action('Stop dictation');
  assert.equal(await page.evaluate(() => window.__rec.started), false, 'the microphone is off');

  // ---- The sentences of the selected box (Text tab): cut in two, joined, the change taken back; saved at once.
  {
    const rowsOf = () => page.$$eval('.layout-sentences-row', (r) => r.length);
    const press = (label, nth = 0) => page.evaluate((l, k) => { const b = [...document.querySelectorAll('.layout-sentences button')].filter((x) => x.textContent.trim() === l && !x.disabled)[k]; b?.click(); return !!b; }, label, nth);
    const settle = (count) => page.waitForFunction((c) => document.querySelectorAll('.layout-sentences-row').length === c && ![...document.querySelectorAll('.layout-sentences-tools button')].every((b) => b.disabled), { timeout: 15000 }, count).catch(async (e) => { assert.fail(`sentences: wanted ${count}, have ${await rowsOf()}; status: ${await ui.status()}; errors ${JSON.stringify(errors)}`); });
    let had = 0;
    for (let k = 1; k <= 6 && !had; k++) { // (a box that has a sentence of two words at least)
      await page.$eval(`.design-area:nth-child(${k}) .n`, (e) => e.click());
      await sleep(250);
      if (await page.evaluate(() => [...document.querySelectorAll('.layout-sentences button')].some((b) => b.textContent.trim() === 'Split' && !b.disabled))) had = await rowsOf();
    }
    assert.ok(had > 0, `a box shows its sentences with their tools (${await page.$eval('.layout-panel-host', (e) => e.textContent.slice(0, 300))})`);
    const textBefore = await page.evaluate(async () => (await (await fetch(location.hash.replace(/^#\/([^/]+)\/.*/, '/api/text/$1/p1'))).json()).sent?.length).catch(() => null);
    assert.ok(await press('Split'), 'Split');
    await page.waitForSelector('.layout-word:not(:disabled)');
    await page.$eval('.layout-word:not(:disabled)', (b) => b.click());
    await settle(had + 1);
    assert.match(await ui.status(), /cut in two.*Saved in the book at once/i);
    assert.ok(await press('Join next'), 'Join next');
    await settle(had);
    assert.ok(await press('Undo sentence change'), 'Undo');
    await settle(had + 1);
    assert.ok(await press('Undo sentence change'), 'Undo again');
    await settle(had);
    void textBefore;
  }

  assert.deepEqual(errors, []);
  // ---- Order tab: Done stops the way of ordering and applies the changes, with no question asked.
  await ui.tab('order');
  await ui.action('Draw an area in reading order');
  await ui.drag(0.0, 0.0, 1.0, 1.0);
  let asked = 0; const count = () => { asked += 1; };
  page.on('dialog', count);
  await ui.action('Done: apply and stop ordering');
  await page.waitForFunction(() => [...document.querySelectorAll('.layout-tool-action')].some((b) => b.textContent.startsWith('Draw an area in reading order')), { timeout: 60000 });
  await sleep(1500);
  page.off('dialog', count);
  assert.equal(asked, 0, 'Done applies the changes without asking');
  console.log('PASS: open tab marked, reading order from 1, numbered merge picks, sentence merge, boxes read again, apply progress, play aloud, dictation');
} finally {
  await browser?.close();
  await stopServer(server);
}
