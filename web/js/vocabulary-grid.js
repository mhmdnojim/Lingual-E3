import { el } from './util.js';

// Both editors use the same cell indices for the picture, the review and the final reading order.
export function gridBounds(rect, grid, indices) {
  const w = rect.w / grid.cols, h = rect.h / grid.rows;
  const col = grid.rtl ? grid.cols - 1 - indices.at(-1) % grid.cols : indices[0] % grid.cols;
  return { x: rect.x + col * w, y: rect.y + Math.floor(indices[0] / grid.cols) * h,
    w: w * (indices.at(-1) - indices[0] + 1), h };
}

function firstNumber(cells) {
  const counts = new Map();
  cells.forEach(({ number }, i) => {
    if (Number.isInteger(number) && number > i) counts.set(number - i, (counts.get(number - i) || 0) + 1);
  });
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || 1;
}

export function vocabularyGrid({ src, crop, language, read, apply, label }) {
  const dialog = el('dialog', { class: 'dialog vocabulary-grid', 'aria-label': 'Vocabulary grid' });
  const number = (value, max) => el('input', { class: 'input', type: 'number', value, required: true, min: 1, max });
  const rows = number(4, 40), cols = number(5, 12), first = number(1, 99999);
  const lang = el('select', { class: 'select' }, ...[['zh-Hans', 'Simplified Chinese'], ['zh-Hant', 'Traditional Chinese'],
    ['en', 'English'], ['ar', 'Arabic']].map(([value, name]) => el('option', { value }, name)));
  lang.value = language;
  if (!lang.value) lang.value = 'en';
  const rtl = el('input', { type: 'checkbox', checked: lang.value === 'ar' });
  const numbered = el('input', { type: 'checkbox' });
  const lineMode = el('input', { type: 'checkbox' });
  const field = (name, control) => el('label', { class: 'field' }, name, control);
  const check = (control, name) => el('label', { class: 'check' }, control, name);
  const button = (name, onclick, cls = '') => el('button', { type: 'button', class: 'btn small ' + cls, onclick }, name);
  const source = el('div', { class: 'vg-source' });
  const img = el('img', { src, alt: 'Selected vocabulary' });
  // crop is in fractions of the original page, regardless of preview zoom.
  Object.assign(img.style, { width: 100 / crop.w + '%', left: -100 * crop.x / crop.w + '%', top: -100 * crop.y / crop.h + '%' });
  img.onload = () => {
    const ratio = img.naturalWidth * crop.w / (img.naturalHeight * crop.h);
    source.style.aspectRatio = String(ratio);
    source.style.maxWidth = 32 * ratio + 'vh';
  };
  const guides = el('div', { class: 'vg-guides' });
  source.append(img, guides);
  const message = el('div', { class: 'hint', role: 'status' });
  const list = el('div', { class: 'vg-cells' });
  const start = button('Read grid with OCR', recognize);
  const copy = button('Copy list', async () => {
    try {
      await navigator.clipboard.writeText(collect().map(entry => entry.text).join('\n'));
      message.textContent = 'Copied the list in reading order.';
    } catch { message.textContent = 'Allow clipboard access to copy the list.'; }
  });
  const save = button(label, () => {
    const entries = collect();
    if (!entries.length || save.disabled) return;
    try {
      apply(entries, grid);
      dialog.close();
    } catch (err) { message.textContent = err.message; }
  }, 'primary');
  const controls = [rows, cols, lang, rtl];
  let grid, inputs = [], modified = false, firstEdited = false;
  const collect = () => {
    const results = [];
    inputs.forEach(({ input }, index) => {
      const value = input.value.trim();
      if (!value) return;
      const text = (numbered.checked ? (Number(first.value) + index) + ') ' : '') + value;
      const row = Math.floor(index / grid.cols);
      const last = results.at(-1);
      if (lineMode.checked && last?.row === row) {
        last.text += (grid.language.startsWith('zh') ? '，' : grid.language === 'ar' ? '، ' : ', ') + text;
        last.indices.push(index);
      } else results.push({ row, indices: [index], text });
    });
    return results;
  };
  function refresh() {
    const valid = first.checkValidity();
    const have = inputs.filter(x => x.input.value.trim()).length;
    for (const [index, { input, badge }] of inputs.entries()) {
      const n = Number(first.value) + index;
      badge.textContent = valid ? n : '–';
      input.setAttribute('aria-label', 'Word ' + n);
      input.classList.toggle('vg-empty', !input.value.trim());
    }
    const incompleteRow = lineMode.checked && have < inputs.length;
    copy.disabled = save.disabled = !have || !valid || start.disabled || incompleteRow;
    if (inputs.length) message.textContent = have + ' of ' + inputs.length + ' filled. '
      + (incompleteRow ? 'Fill every cell or turn off row grouping. ' :
        have < inputs.length ? 'Type missing words in the marked cells. Blank cells are skipped. ' : '')
      + (numbered.checked ? 'Numbers will be read aloud.' : 'Numbers are for review only.');
  }
  function show(cells) {
    inputs = cells.map(({ text }) => {
      const input = el('input', { class: 'input', value: text, placeholder: 'Missing', dir: 'auto', maxlength: 300 });
      input.oninput = () => { modified = true; refresh(); };
      const badge = el('span');
      return { input, badge, node: el('label', {}, badge, input) };
    });
    list.style.gridTemplateColumns = 'repeat(' + grid.cols + ', minmax(105px, 1fr))';
    list.dir = grid.rtl ? 'rtl' : 'ltr';
    list.replaceChildren(...inputs.map(x => x.node));
    refresh();
  }
  function configure() {
    grid = { rows: Number(rows.value), cols: Number(cols.value), language: lang.value, rtl: rtl.checked };
    const valid = rows.checkValidity() && cols.checkValidity() && grid.rows * grid.cols <= 100;
    start.disabled = !valid;
    guides.style.backgroundSize = (100 / grid.cols) + '% ' + (100 / grid.rows) + '%';
    message.textContent = valid ? 'Check the grid lines, then read. Use 1 row and 1 column for one missed word.' : 'Choose up to 40 rows, 12 columns and 100 cells.';
    show([]);
  }
  async function recognize() {
    if (start.disabled || (modified && !confirm('Replace your corrections with a new reading?'))) return;
    modified = false;
    controls.forEach(c => { c.disabled = true; });
    start.disabled = true;
    show([]);
    message.textContent = 'Reading each cell in row order…';
    let result, error;
    try {
      result = await read(grid);
      if (result?.cells?.length !== grid.rows * grid.cols) throw new Error('The server needs the vocabulary grid update.');
    } catch (err) { error = err.message; }
    if (!dialog.open) return;
    controls.forEach(c => { c.disabled = false; });
    start.disabled = false;
    if (error) {
      show(Array.from({ length: grid.rows * grid.cols }, () => ({ text: '' })));
      message.textContent = error + ' You can fill in the cells manually.';
    } else {
      if (!firstEdited) first.value = firstNumber(result.cells);
      show(result.cells);
    }
  }
  for (const c of controls) c.onchange = () => {
    if (modified && !confirm('Change the grid and clear your corrections?')) {
      rows.value = grid.rows; cols.value = grid.cols; lang.value = grid.language; rtl.checked = grid.rtl; return;
    }
    if (c === lang) rtl.checked = lang.value === 'ar';
    modified = false;
    configure();
  };
  first.oninput = () => { firstEdited = true; refresh(); };
  numbered.onchange = lineMode.onchange = refresh;
  dialog.append(el('div', { class: 'dialog-head' }, el('h2', {}, 'Vocabulary grid'),
    button('Cancel', () => dialog.close())),
  el('div', { class: 'vg-body' },
    el('div', { class: 'vg-controls' }, field('Language', lang), field('Rows', rows), field('Columns', cols),
      check(rtl, 'Right to left'), start),
    source,
    el('div', { class: 'vg-controls' }, field('First number', first), check(numbered, 'Include numbers'),
      check(lineMode, 'Read each row as one sentence')),
    message, list),
  el('div', { class: 'vg-controls vg-footer' }, el('small', {}, 'Replaces text in the selected cells. Undo is available.'), copy, save));
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  configure();
  dialog.showModal();
}
