// Lingua Books: the designs of a book's pages (web/designs.py). A textbook repeats a few designs of
// page (in every unit the same page of dialogues, of grammar …); on the pages of each design the app
// reads the same areas (frames), in their numbered order. They are shown on the pages of the sample,
// and changed here before all the pages are made (js/library.js): what is in each area (text, a
// dialogue, a list of new words, or nothing to read), their order, and new ones. Existing page groups
// provide starting suggestions only; edits made here are saved to the page being edited.
import { el, icon, store, toast } from './util.js';
import { speech } from './speech.js';
import { vocabularyGrid, gridBounds } from './vocabulary-grid.js';

const NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) node.setAttribute(k, v);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

/** What can be in an area: how it is read (web/designs.py KINDS). */
export const KINDS = [['text', 'Text (automatic paragraphs)'], ['paragraph', 'One paragraph'], ['heading', 'Heading (read together)'],
  ['rows', 'Separate exercise lines'], ['dialogue', 'Dialogue (without the speakers’ names)'],
  ['words', 'New words (each word, then its meaning)'], ['skip', 'Don’t read']];
const WIDE = 1000; // (the areas are drawn on a page 1000 wide)
const SMALLEST = 0.01; // (an area smaller than this, drawn by a slip, is not one)

/**
 * The boxes in reading order: split the page by the empty bands between boxes (across first: a
 * heading above two columns comes first; then down: the left column before the right one), and
 * inside a part with no band, the higher box first, then the one further left.
 */
export function readingOrder(areas, rtl = false) { // (rtl: a language written from the right: the right column first)
  const cut = (items) => {
    if (items.length < 2) return items;
    for (const [p, size] of [['y', 'h'], ['x', 'w']]) {
      const sorted = [...items].sort((a, b) => a[p] - b[p]);
      const groups = [[sorted[0]]];
      let end = sorted[0][p] + sorted[0][size];
      for (const item of sorted.slice(1)) {
        if (item[p] >= end) groups.push([item]); else groups[groups.length - 1].push(item);
        end = Math.max(end, item[p] + item[size]);
      }
      if (groups.length > 1) return (rtl && p === 'x' ? groups.reverse() : groups).flatMap(cut);
    }
    return [...items].sort((a, b) => a.y - b.y || (rtl ? (b.x + b.w) - (a.x + a.w) : a.x - b.x));
  };
  return cut(areas);
}

/**
 * A new area put in a list of areas (areas, changed in place) where it is on the page: right after the area that
 * comes just before it in reading order (none: first); the order the others are in stays as it is. Returns its index.
 */
export function insertByPosition(areas, area, rtl = false) {
  const sorted = readingOrder([...areas, area], rtl);
  const before = sorted.slice(0, sorted.indexOf(area)).reverse().find((a) => areas.includes(a));
  const index = before ? areas.indexOf(before) + 1 : 0;
  areas.splice(index, 0, area);
  return index;
}

/**
 * "Draw an area in reading order": the boxes whose middle is inside rect are put in reading order (top to
 * bottom, left to right; right to left when rtl) and take the places in the list that those boxes had,
 * starting at the smallest of them; the other boxes keep their order around them.
 * Returns { areas: the new list, inside: how many boxes were in rect, first: the number (from 1) the first of them has }.
 */
export function orderInside(areas, rect, rtl = false) {
  const inside = areas.filter((a) => {
    const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
    return cx >= rect.x && cx <= rect.x + rect.w && cy >= rect.y && cy <= rect.y + rect.h;
  });
  if (!inside.length) return { areas, inside: 0, first: 0 };
  const at = areas.indexOf(inside[0]); // (the smallest number: the list is in order)
  const others = areas.filter((a) => !inside.includes(a));
  const before = areas.slice(0, at).filter((a) => !inside.includes(a)).length;
  return { areas: [...others.slice(0, before), ...readingOrder(inside, rtl), ...others.slice(before)], inside: inside.length, first: before + 1 };
}
/**
 * "Draw to delete": what is under rect (page fractions) is taken out of the boxes. A box (almost) all under it, or
 * whose words are all under it, goes; a box cut across keeps its parts above and below the rect, fitted to their
 * words; a part inside a box with words beside it (left or right) becomes a box not read ('skip': its words are left
 * out). words: the page's words as fractions ({x, y, w, h}), or null when the page is not read yet (the boxes'
 * shapes only). Boxes not read stay; a box with text typed in it only goes when it is all under rect.
 * Returns { areas, deleted, cut, hidden, typed }: the new boxes and how many boxes were deleted, cut, partly hidden,
 * or kept for their typed text.
 */
export function cutAreas(areas, rect, words = null) {
  const PAD = 0.004, LEAST = 0.005; // (the room round the words kept; a box smaller than this is no box)
  const x1 = rect.x + rect.w, y1 = rect.y + rect.h;
  const within = (w, a) => {
    const cx = w.x + w.w / 2, cy = w.y + w.h / 2;
    return cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h;
  };
  const out = [];
  let deleted = 0, cut = 0, hidden = 0, typed = 0;
  for (const a of areas) {
    const ix0 = Math.max(a.x, rect.x), iy0 = Math.max(a.y, rect.y), ix1 = Math.min(a.x + a.w, x1), iy1 = Math.min(a.y + a.h, y1);
    if (a.kind === 'skip' || ix1 - ix0 < LEAST || iy1 - iy0 < LEAST) { out.push(a); continue; } // (not under it)
    const covered = ((ix1 - ix0) * (iy1 - iy0)) / ((a.w * a.h) || 1);
    const own = (words || []).filter((w) => within(w, a));
    const kept = own.filter((w) => !within(w, rect));
    if (own.length ? !kept.length : covered >= 0.8) { deleted += 1; continue; }
    if (own.length && kept.length === own.length) { out.push(a); continue; } // (only its empty edge: nothing to take out)
    if (typeof a.text === 'string') { typed += 1; out.push(a); continue; }
    const hide = { x: ix0, y: iy0, w: ix1 - ix0, h: iy1 - iy0, kind: 'skip' };
    let pieces = null;
    if (!a.parts && own.length) { // (by its words: the lines above the rect, and those below it)
      const above = kept.filter((w) => w.y + w.h / 2 < rect.y), below = kept.filter((w) => w.y + w.h / 2 > y1);
      if (above.length + below.length === kept.length) {
        pieces = [];
        if (above.length) {
          const bottom = Math.min(rect.y, Math.max(...above.map((w) => w.y + w.h)) + PAD);
          pieces.push({ ...a, h: bottom - a.y });
        }
        if (below.length) {
          const top = Math.max(y1, Math.min(...below.map((w) => w.y)) - PAD);
          pieces.push({ ...a, y: top, h: a.y + a.h - top });
        }
      }
    } else if (!a.parts && rect.x <= a.x + 0.002 && x1 >= a.x + a.w - 0.002) { // (not read yet: cut right across it)
      pieces = [];
      if (iy0 - a.y >= LEAST) pieces.push({ ...a, h: iy0 - a.y });
      if (a.y + a.h - iy1 >= LEAST) pieces.push({ ...a, y: iy1, h: a.y + a.h - iy1 });
    }
    if (pieces) {
      pieces = pieces.filter((p) => p.h >= LEAST);
      if (pieces.length) { cut += 1; out.push(...pieces); } else deleted += 1;
    } else { hidden += 1; out.push(a, hide); }
  }
  return { areas: out, deleted, cut, hidden, typed };
}
const clamp = (v) => Math.min(1, Math.max(0, v));
const splitSentenceText = (text) => String(text || '').split(/\r?\n/).flatMap((line) =>
  (line.match(/[^.!?。！？]+[.!?。！？]*/gu) || []).map((part) => part.trim()).filter(Boolean));
const joinSentenceParts = (parts) => parts.reduce((text, part) => {
  if (!text) return part;
  return `${text}${/[\p{Script=Han}]$/u.test(text) || /^[\p{Script=Han}]/u.test(part) ? '' : ' '}${part}`;
}, '');

/** The areas drawn on a page as tall as h (1000 wide): numbered in the order they are read, those not read dashed. */
function frames(areas, h, selected = -1, reference = -1, mergePicked = [], fade = -1) {
  let n = 0;
  const out = areas.map((a, k) => {
    const read = a.kind !== 'skip';
    if (read) n += 1;
    const x = a.x * WIDE, y = a.y * h;
    const label = read ? String(n) : '×';
    const labelH = 20;
    const labelW = Math.max(22, label.length * 9 + 10);
    const boxW = a.w * WIDE;
    const boxH = a.h * h;
    // Selected boxes have corner resize handles. Keep a normal-width box's label centered
    // along its top edge. For a narrow box, place the label beside it so neither corner handle
    // can cover the number.
    const narrowSelected = k === selected && boxW < labelW + 18;
    const labelX = narrowSelected
      ? (x + boxW + labelW + 10 <= WIDE ? x + boxW + 10 : Math.max(0, x - labelW - 10))
      : k === selected
        ? Math.max(0, Math.min(WIDE - labelW, x + (boxW - labelW) / 2))
        : Math.max(0, Math.min(WIDE - labelW, x + boxW - labelW));
    const labelY = narrowSelected
      ? Math.max(0, Math.min(h - labelH, y + (boxH - labelH) / 2))
      : y;
    // (the areas picked to be merged: numbered 1, 2, 3 … in the order they were picked)
    const pickAt = mergePicked.indexOf(k);
    const pick = pickAt >= 0 ? [svg('g', { class: 'merge-pick', transform: `translate(${Math.min(WIDE - 16, x + 18)} ${Math.min(h - 16, y + 18 + labelH)})` },
      svg('circle', { r: 15 }), svg('text', { dy: '0.35em' }, String(pickAt + 1)))] : [];
    return svg('g', { class: `frame ${a.kind}${k === selected ? ' on' : ''}${k === reference ? ' reference' : ''}${mergePicked.includes(k) ? ' merge-picked' : ''}${fade >= 0 && k >= fade ? ' unordered' : ''}`, 'data-k': k },
      svg('rect', { x, y, width: a.w * WIDE, height: a.h * h }),
      svg('rect', { class: 'frame-label', x: labelX, y: labelY, width: labelW, height: labelH, rx: 6 }),
      svg('text', { x: labelX + labelW / 2, y: labelY + labelH / 2, dy: '0.35em' }, label), ...pick);
  });
  if (selected >= 0 && areas[selected]) { // the corners of the one selected: to change its size
    const a = areas[selected];
    for (const [hx, hy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      out.push(svg('rect', { class: 'handle', 'data-h': `${hx}${hy}`, x: (a.x + hx * a.w) * WIDE - 9, y: (a.y + hy * a.h) * h - 9, width: 18, height: 18 }));
    }
  }
  return out;
}

/**
 * A page's picture in an SVG 1000 wide (as tall as the page), with a group for the frames on it:
 * picture and frames grow and shrink together. ready(h) when the page's height is known.
 */
function pageSvg(cls, label, ready, failed = () => {}) {
  const image = svg('image', { width: WIDE, height: 1414, preserveAspectRatio: 'none' });
  const g = svg('g', { class: 'frames' });
  const pic = svg('svg', { class: cls, viewBox: `0 0 ${WIDE} 1414`, role: 'img', 'aria-label': label }, image, g);
  let wanted = null;
  const load = (src, fallback = null) => {
    wanted = src;
    const attempt = (url, isFallback = false) => {
      const probe = new Image();
      probe.onload = () => {
        if (wanted !== src) return; // (another page was asked for meanwhile)
        const h = (WIDE * probe.naturalHeight) / probe.naturalWidth || 1414;
        image.setAttribute('height', h);
        image.setAttribute('href', url);
        pic.setAttribute('viewBox', `0 0 ${WIDE} ${h}`);
        ready(h);
      };
      probe.onerror = () => {
        if (wanted !== src) return;
        if (!isFallback && fallback && fallback !== src) attempt(fallback, true);
        else failed(url);
      };
      probe.src = url;
    };
    attempt(src);
  };
  return { pic, g, load };
}

/** A page's picture with its areas on it (as frames, not to be changed). */
export function framed(src, areas, label = '') {
  const page = pageSvg('framed', label, (h) => page.g.replaceChildren(...frames(areas, h)));
  page.load(src);
  return page.pic;
}

/**
 * The editor of the designs. info: as GET /api/books/<id>/designs gives it ({designs: [{pages,
 * example, areas}], other, token}); picture(n, small): the address of page n's picture; first: the
 * page to show first. Edits, rereads, ordering, merging and page assets are handled in this stage;
 * onSave(designs, pageAreas) persists and rebuilds without replacing the editor. Returns its node.
 */
export function designEditor({ info, picture, fallbackPicture = null, pageKey = null, first, onSave, onCancel, onPage,
  aiInfo = null, built = () => false, mediaPanel = null, onNewAudio = null, onAnalyze, onReadArea = null, onReplacePicture = null, onLoadButtons = null, onChangeButton = null, onBeforeSave = null,
  dictationLanguage = 'en-US', pageLanguage = 'en', rtlBook = false, onSentences = null,
  // steps: the guide of the steps of a book (a node, shown above the editor); finishLabel(): the text of the last
  // button; onFinished: what that button does (default: onCancel); onApplyPage(n, designs, pageAreas, report): a page
  // opened that had no saved boxes is read, then its boxes are saved by themselves (the page is not made again).
  // onSetBoxes(pages): a finished book: a box round each paragraph of these pages, from the text the book has (no new
  // reading), saved as their boxes: {page: areas}.
  steps = null, finishLabel = null, onFinished = null, onApplyPage = null, onSetBoxes = null }) {
  const designs = structuredClone(info.designs);
  const other = [...info.other];
  const numbers = [...new Set(info.pages || [...designs.flatMap((d) => d.pages), ...other])].sort((a, b) => a - b);
  const records = new Map(Object.entries(info.pageAreas || {}).map(([n, areas]) => [Number(n), { areas: structuredClone(areas), custom: true, edited: true }]));
  const loaded = new Map(), loading = new Set(), history = [];
  const suggestions = new Map(), analyzed = new Set(), aiErrors = new Map();
  let aiBusy = null, aiPhase = -1, aiMessage = '', aiStarted = 0, aiTimer = null;
  const requestedPage = Number(first);
  const rememberedPage = pageKey ? Number(store.get(`layout-page-${pageKey}`, NaN)) : NaN;
  const defaultPage = numbers[0] ?? designs[0]?.example ?? other[0] ?? 1;
  let at = numbers.includes(requestedPage) ? requestedPage
    : numbers.includes(rememberedPage) ? rememberedPage : defaultPage;
  let sel = -1; // (the area selected)
  let tall = 1414; // (the page's height, the width being 1000)
  let eraseDraw = false; // ("Draw to delete": a box drawn takes out what is under it)
  let zoom = 100, showBoxes = true, showSentences = false, areaDrawing = false, areaOrderMode = false,
    mergeAreaMode = false, mergePicked = [], mergeMode = false, pictureMode = false, pictureRect = null,
    pictureFile = null, pictureFit = 'cover', editAreaText = false, newTextArea = false,
    audioButtons = [], audioTracks = [], buttonSize = null, buttonState = 'idle',
    buttonTarget = null, loadingButtons = false, readingAll = null, rereadingArea = false, speaking = false,
    areaReview = null, sentenceMergeOrder = [], activeSentenceId = null, speechRun = 0;
  // Audio tab: the ▶ tapped on the page ({ n: its page, src, x, y }): Delete, Backspace or its red × remove it.
  let chosenButton = null;
  const TOOL_TABS = ['read', 'order', 'merge', 'audio', 'pictures', 'text'];
  let activeToolTab = TOOL_TABS.includes(store.get('layout-tool-tab')) ? store.get('layout-tool-tab') : 'read'; // (the tab used last)
  // Audio tab: playMode: a click on a sentence reads from it; audioPick: sentences chosen for a new audio ({ ids, anchor, host }).
  let playMode = false, audioPick = null;
  // Audio tab: its parts opened or closed by the owner ({ buttons, files, read }: kept while the tab is drawn again);
  // placeList: the files to put play buttons for, in the tool at the top (its scroll kept).
  const audioOpen = {};
  let placeList = null;
  const audioClick = () => activeToolTab === 'audio' && (playMode || audioPick) && !audioPick?.host && !areaReview && !mergeMode && !mergeAreaMode;
  let areaOrderCursor = null, focusSelectionPending = false, focusFromList = false; // (focusFromList: the row was clicked in the list: it stays under the pointer)
  let drag = null;
  // "Draw areas in reading order": the boxes drawn (or clicked) in this run are numbered 1, 2, 3 …
  // and go to the front of the page's areas; those not numbered follow them, faded.
  let orderRun = false, orderCount = 0;
  const ordering = () => orderRun && areaDrawing;
  let autoOrder = store.get('layout-auto-order', true) !== false; // (a box drawn takes its place in the reading order by itself)
  // "Draw boxes to read": boxes drawn on the page to be read again with OCR (then checked and used).
  let rereadDraw = false, rereadBoxes = [];
  const dirty = new Set(); // the pages with changes not applied to the book yet
  // Dictation: the microphone writes into the text of the selected area.
  let dictating = false, recognizer = null, dictationEditor = null;
  let applying = false; // the book is being rebuilt
  const designOf = (n) => designs.findIndex((d) => d.pages.includes(n));
  const template = () => designs[designOf(at)] || null;
  const hasSavedBoxes = (n) => Object.hasOwn(info.pageAreas || {}, String(n))
    || (Array.isArray(designs[designOf(n)]?.areas) && designs[designOf(n)].areas.length > 0);
  const mine = () => {
    if (!records.has(at)) records.set(at, { areas: structuredClone(template()?.areas || []), custom: false });
    return records.get(at);
  };
  const remember = () => {
    const d = mine();
    if (!d) return;
    history.push({ d, areas: structuredClone(d.areas), at, sel, custom: d.custom, edited: d.edited, orderCount });
    if (history.length > 30) history.shift();
    d.custom = true; d.edited = true;
    dirty.add(at);
  };

  const page = pageSvg('framed big', 'The page, with its areas', (h) => { tall = h; drawFrames(); }, () => {
    if (node?.isConnected) status.textContent = `The image for page ${at} could not be loaded. Try changing pages and back, or close and reopen the layout editor.`;
  });
  const pic = page.pic;
  const stage = el('div', { class: 'design-stage', title: 'Hold Ctrl and scroll over the page to zoom around the pointer.' }, pic);
  const side = el('div', { class: 'design-side' });
  const strip = el('div', { class: 'design-strip', 'aria-label': 'Pages in this book' });
  // The page strip: the mouse wheel scrolls it sideways, and it can be dragged with the mouse.
  strip.addEventListener('wheel', (e) => {
    if (strip.scrollWidth <= strip.clientWidth) return;
    e.preventDefault();
    strip.scrollLeft += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  }, { passive: false });
  let stripDrag = null, stripMoved = false;
  strip.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button > 0) return; // (touch scrolls by itself)
    stripDrag = { x: e.clientX, left: strip.scrollLeft }; stripMoved = false;
  });
  strip.addEventListener('pointermove', (e) => {
    if (!stripDrag) return;
    const dx = e.clientX - stripDrag.x;
    if (!stripMoved && Math.abs(dx) > 5) { stripMoved = true; strip.classList.add('dragging'); strip.setPointerCapture?.(e.pointerId); }
    if (stripMoved) strip.scrollLeft = stripDrag.left - dx;
  });
  const stripEnd = () => { stripDrag = null; strip.classList.remove('dragging'); };
  strip.addEventListener('pointerup', stripEnd);
  strip.addEventListener('pointercancel', stripEnd);
  strip.addEventListener('click', (e) => { if (stripMoved) { e.stopPropagation(); e.preventDefault(); stripMoved = false; } }, true);
  const msg = el('p', { class: 'form-msg', role: 'alert' });
  const status = el('p', { class: 'hint', 'aria-live': 'polite' });
  const areaOrderHint = el('p', { class: 'hint area-order-hint', 'aria-live': 'polite' });
  const navigator = el('div', { class: 'design-nav' });
  const reviewBox = el('div', { class: 'layout-review-host' }); // (what OCR read again, to check: under the status, not inside the tools)
  const panelBox = el('div', { class: 'layout-panel-host' });   // (the sentences to merge, the AI suggestion: they scroll; only the buttons stay pinned)
  const aiPanel = el('div', { class: 'layout-ai-panel', 'aria-live': 'polite' });
  // What the owner tells the AI about these pages (how to group, order, leave out): kept for the book.
  const aiAsk = el('textarea', { class: 'input layout-ai-ask', rows: 3, maxlength: 1000,
    placeholder: 'Optional. For example: Read the table row by row. In each row read the Chinese word, then its English meaning. Leave out the row numbers and the 2nd and 3rd columns.' });
  aiAsk.value = pageKey ? String(store.get(`layout-ai-ask-${pageKey}`, '') || '') : '';
  aiAsk.addEventListener('input', () => { if (pageKey) store.set(`layout-ai-ask-${pageKey}`, aiAsk.value); });
  const aiAskBox = el('label', { class: 'field layout-ai-ask-box' }, el('span', {}, 'Tell the AI what to do on the page (in your own words)'), aiAsk);
  let aiAll = null; // the pages of the scope being analyzed one after the other ({cancel})
  let node = null;
  const scopeSelect = el('select', { class: 'select', 'aria-label': 'Apply page layout changes to' },
    el('option', { value: 'page' }, 'This page only'),
    el('option', { value: 'all' }, 'All pages'),
    el('option', { value: 'next' }, 'Next pages'),
    el('option', { value: 'previous' }, 'Previous pages'),
    el('option', { value: 'area' }, 'Selected area'),
    el('option', { value: 'range' }, 'Page range'),
    el('option', { value: 'specific' }, 'Specific pages'));
  // The Read tab's Read button is named after the Scope chosen (and does what it says).
  const READ_NAMES = { page: 'Read this page only', all: 'Read all pages', next: 'Read next pages', previous: 'Read previous pages',
    area: 'Read selected area', range: 'Read page range', specific: 'Read specific pages' };
  const rangeStart = el('input', { class: 'input', type: 'number', min: numbers[0] || 1, max: numbers.at(-1) || 1, value: at, 'aria-label': 'First page in range' });
  const rangeEnd = el('input', { class: 'input', type: 'number', min: numbers[0] || 1, max: numbers.at(-1) || 1, value: at, 'aria-label': 'Last page in range' });
  const specificPages = el('input', { class: 'input', type: 'text', value: String(at), placeholder: '3, 5, 8-10', 'aria-label': 'Page numbers in the selected scope' });
  const copyBoxesToScope = el('input', { type: 'checkbox', 'aria-label': 'Copy this page’s box layout to every selected page' });
  const copyBoxesField = el('label', { class: 'field layout-copy-scope' }, copyBoxesToScope,
    el('span', {}, 'Copy this page’s box layout to every selected page'));
  const scopeHint = el('p', { class: 'hint layout-scope-hint' }, 'The Read button reads the pages of the Scope. Apply saves the pages you changed. Picture and audio edits stay on this page.');
  const scopeFields = el('div', { class: 'layout-scope-fields' },
    el('label', { class: 'field' }, el('span', {}, 'From page'), rangeStart),
    el('label', { class: 'field' }, el('span', {}, 'To page'), rangeEnd),
    el('label', { class: 'field' }, el('span', {}, 'Page numbers or ranges'), specificPages));
  const scopePanel = el('section', { class: 'layout-scope' },
    el('h3', { html: icon('sliders') }, 'Apply to'),
    el('label', { class: 'field' }, el('span', {}, 'Scope'), scopeSelect),
    scopeFields, copyBoxesField, scopeHint);
  const syncScopeFields = () => {
    scopeFields.querySelectorAll('.field').forEach((field, i) => { field.hidden = scopeSelect.value === 'specific' ? i !== 2 : scopeSelect.value === 'range' ? i > 1 : true; });
    updateScopeControls();
  };
  scopeSelect.addEventListener('change', () => { syncScopeFields(); renderToolPanel(); renderApply(); });
  [rangeStart, rangeEnd, specificPages].forEach((field) => field.addEventListener('input', updateScopeControls));
  copyBoxesToScope.addEventListener('change', updateScopeControls);
  syncScopeFields();
  const toolTabs = el('div', { class: 'layout-tool-tabs', role: 'tablist', 'aria-label': 'Page editing tools' });
  const toolActions = el('div', { class: 'layout-tool-actions', role: 'tabpanel', 'aria-label': 'Selected page editing actions' });
  const toolNote = el('p', { class: 'hint layout-tool-note', 'aria-live': 'polite' });
  const save = el('button', { class: 'btn primary', type: 'button', title: 'Save every draft change of this layout and rebuild the book with it', html: icon('check') },
    'Apply changes & rebuild book');
  const applyBar = el('div', { class: 'rec-progress', hidden: true, role: 'progressbar', 'aria-label': 'Rebuilding the book' }, el('div'));
  const applyInfo = el('div', { class: 'layout-apply-info', 'aria-live': 'polite' });
  const finish = el('button', { class: 'btn layout-finish', type: 'button', title: 'Close this window and go to the books app', html: icon('check') }, 'Finished: go to the app');
  finish.addEventListener('click', () => {
    if (applying) return;
    if (dirty.size && !window.confirm(`${dirty.size} page${dirty.size === 1 ? ' has' : 's have'} changes that are not applied yet. Go to the app without applying them?`)) return;
    stopDictation(); stopSpeech(); stopPreview();
    (onFinished || onCancel)?.();
  });
  const applyButtons = el('div', { class: 'layout-apply-buttons' }, save, finish);
  const applyRow = el('div', { class: 'layout-tool-apply' }, applyButtons, applyBar, applyInfo);
  const toolPanel = el('section', { class: 'layout-tool-panel' }, toolTabs, toolActions, applyRow);
  const toolNames = [['read', 'Read'], ['order', 'Order'], ['merge', 'Merge'], ['audio', 'Audio'], ['pictures', 'Pictures'], ['text', 'Text']];
  for (const [key, label] of toolNames) {
    toolTabs.append(el('button', { class: 'layout-tool-tab', type: 'button', role: 'tab', id: `layout-tab-${key}`,
      'aria-controls': 'layout-tool-actions', 'aria-selected': String(activeToolTab === key), tabindex: activeToolTab === key ? '0' : '-1',
      onclick: () => {
        const previousTab = activeToolTab;
        if (previousTab !== key) stopSpeech();
        activeToolTab = key;
        store.set('layout-tool-tab', key);
        if (key !== 'order') {
          if (previousTab === 'order' || areaDrawing || areaOrderMode) status.textContent = '';
          areaDrawing = false; areaOrderMode = false; areaOrderCursor = null; orderRun = false;
        }
        if (key !== 'read') { rereadDraw = false; rereadBoxes = []; }
        if (key === 'audio') eraseDraw = false;
        if (key !== 'text') stopDictation();
        if (key !== 'merge') { mergeAreaMode = false; mergeMode = false; mergePicked = []; }
        if (key !== 'pictures') { pictureMode = false; pictureRect = null; }
        if (key !== 'text') { editAreaText = false; newTextArea = false; }
        if (key !== 'audio') { buttonState = 'idle'; buttonTarget = null; playMode = false; audioPick = null; }
        if (key === 'audio') loadButtons(at);
        if (key === 'merge' && onPage && !loaded.has(at) && !loading.has(at)) readPage(at);
        renderAll();
      } }, label));
  }
  toolActions.id = 'layout-tool-actions';
  toolActions.setAttribute('aria-labelledby', `layout-tab-${activeToolTab}`);
  toolTabs.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...toolTabs.querySelectorAll('[role="tab"]')];
    const current = tabs.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    tabs[next]?.click(); tabs[next]?.focus();
  });
  const zoomLabel = el('span', { class: 'hint', 'aria-live': 'polite' }, '100%');
  // What is being done in the background (pages read, boxes saved): shown above the page until it is done.
  // "Draw to delete", above the page (every tab but Audio): on until pressed again; each box drawn takes out what is
  // under it (Undo takes it back; Apply saves it in the book).
  const eraseButton = el('button', { class: 'btn small design-erase', type: 'button', 'aria-pressed': 'false', html: icon('trash'),
    title: 'Drag over boxes or lines on the page to delete them: whole boxes go, a part of a box is cut out of it' }, 'Draw to delete');
  eraseButton.addEventListener('click', () => setEraseDraw(!eraseDraw));
  function setEraseDraw(on) {
    eraseDraw = on;
    if (on) {
      areaDrawing = false; orderRun = false; areaOrderMode = false; areaOrderCursor = null; mergeAreaMode = false; mergeMode = false;
      mergePicked = []; pictureMode = false; rereadDraw = false; newTextArea = false; sel = -1;
      if (!loaded.has(at) && !loading.has(at) && onPage) readPage(at, false); // (its words: a box is cut by its lines)
    }
    status.textContent = on ? 'Drag over what to delete: boxes all under it go, and a part of a box (some lines) is cut out of it. Draw as many as you need; press Draw to delete again to stop. Undo takes it back.' : '';
    renderAll();
  }
  /** What is under the box drawn, taken out of the boxes of the page open. */
  function eraseRect(rect) {
    const d = mine();
    if (!d?.areas?.length) { status.textContent = 'This page has no boxes to delete.'; return; }
    const data = loaded.get(at);
    const words = data?.width && data?.height ? (data.words || []).filter((w) => w.w > 0 && w.h > 0)
      .map((w) => ({ x: w.x / data.width, y: w.y / data.height, w: w.w / data.width, h: w.h / data.height })) : null;
    const got = cutAreas(d.areas, rect, words);
    if (!got.deleted && !got.cut && !got.hidden) {
      status.textContent = got.typed ? 'That box has text you typed: correct its text in the Text tab, or draw over all of it to delete it.'
        : 'Nothing to delete there: draw over the boxes or lines to take out.';
      return;
    }
    remember();
    d.areas.splice(0, d.areas.length, ...got.areas);
    sel = -1; areaOrderCursor = null; sentenceMergeOrder = [];
    const count = (k, one, many) => (k ? `${k} ${k === 1 ? one : many}` : '');
    status.textContent = `${[count(got.deleted, 'box deleted', 'boxes deleted'), count(got.cut, 'box cut: the lines under it are out', 'boxes cut: the lines under it are out'),
      count(got.hidden, 'part marked “Don’t read” (×)', 'parts marked “Don’t read” (×)')].filter(Boolean).join('; ')}. Undo takes it back; Apply saves it in the book.`;
  }
  const savingPages = new Set();
  let settingBoxes = null; // (the pages that get boxes round their paragraphs now: Read all / next / previous pages)
  const work = el('span', { class: 'design-work', role: 'status', hidden: true });
  function renderWork() {
    const reading = [...loading].sort((x, y) => x - y), saving = [...savingPages].sort((x, y) => x - y);
    const list = (pages) => (pages.length > 3 ? `${pages.slice(0, 3).join(', ')}…` : pages.join(', '));
    const parts = [];
    if (reading.includes(at)) parts.push('Reading this page: its boxes will fit its text in a moment');
    const others = reading.filter((n) => n !== at);
    if (others.length) parts.push(`Reading page${others.length > 1 ? 's' : ''} ${list(others)}`);
    if (saving.length) parts.push(`Saving the boxes of page${saving.length > 1 ? 's' : ''} ${list(saving)}`);
    if (settingBoxes) parts.push(`Putting boxes round the paragraphs of ${settingBoxes.length} page${settingBoxes.length > 1 ? 's' : ''}`);
    work.hidden = !parts.length;
    work.replaceChildren(el('span', { class: 'design-work-spin', 'aria-hidden': 'true' }), `${parts.join(' · ')}…`);
    work.title = parts.length ? 'You can go to other pages meanwhile: each page keeps its own result.' : '';
    stage?.classList.toggle('reading', reading.includes(at));
  }
  const zoomBy = (amount) => { zoom = Math.max(50, Math.min(200, zoom + amount)); renderZoom(); };
  const renderZoom = () => { pic.style.width = `${zoom}%`; zoomLabel.textContent = `${zoom}%`; if (sel >= 0 && node) drawFrames(); }; // (the × of the box chosen: as big at every zoom)
  let zoomAnchor = null; // (the point of the page being zoomed on: { fx, fy } of the page, and where and when the wheel last turned)
  const zoomAtPointer = (event) => {
    if (!event.ctrlKey || !pic.contains(event.target)) return;
    const pageRect = pic.getBoundingClientRect();
    if (event.clientX < pageRect.left || event.clientX > pageRect.right || event.clientY < pageRect.top || event.clientY > pageRect.bottom) return;
    event.preventDefault();
    // The point of the page under the pointer comes to the middle of the view, and the page grows or shrinks
    // around it. While the wheel goes on turning with the pointer still, it is the same point (else the
    // page would slide on at every step).
    const now = Date.now();
    if (!zoomAnchor || now - zoomAnchor.at > 800 || Math.hypot(event.clientX - zoomAnchor.x, event.clientY - zoomAnchor.y) > 4) {
      zoomAnchor = { fx: (event.clientX - pageRect.left) / pageRect.width, fy: (event.clientY - pageRect.top) / pageRect.height };
    }
    Object.assign(zoomAnchor, { at: now, x: event.clientX, y: event.clientY });
    zoom = Math.max(50, Math.min(200, zoom + (event.deltaY < 0 ? 10 : -10)));
    renderZoom();
    const next = pic.getBoundingClientRect(), view = stage.getBoundingClientRect();
    stage.scrollTo({ left: stage.scrollLeft + next.left + zoomAnchor.fx * next.width - (view.left + stage.clientWidth / 2),
      top: stage.scrollTop + next.top + zoomAnchor.fy * next.height - (view.top + stage.clientHeight / 2), behavior: 'instant' }); // (at once: the stage scrolls smoothly otherwise)
  };
  stage.addEventListener('wheel', zoomAtPointer, { passive: false });
  const setAreaDrawing = (on) => {
    areaDrawing = on;
    if (!on) orderRun = false;
    if (on) { areaOrderMode = false; areaOrderCursor = null; mergeAreaMode = false; mergeMode = false; mergePicked = []; pictureMode = false; eraseDraw = false; rereadDraw = false; }
    status.textContent = on ? 'Draw boxes around the page areas in the order they should be read. Each box becomes one area.' : '';
    renderAll();
  };
  const setAreaOrder = (on) => {
    areaOrderMode = on; areaOrderCursor = null;
    if (on) { areaDrawing = false; mergeAreaMode = false; mergeMode = false; mergePicked = []; pictureMode = false; eraseDraw = false; }
    status.textContent = on ? 'Click the reference area, then click the areas in the order they should follow it. Press this icon again to finish.' : '';
    renderAll();
  };
  /** Start (or finish) numbering the boxes: the first one drawn or clicked is number 1, the next 2 … */
  const setOrderRun = (on) => {
    orderRun = on; orderCount = 0;
    setAreaDrawing(on);
    const left = mine().areas.length;
    status.textContent = on
      ? (left ? 'Drag a rectangle over a part of the page. The boxes inside it are numbered one after the other: top to bottom, then left to right (right to left for Arabic and the like). The first of them keeps the smallest number it had.'
        : 'This page has no boxes yet. Draw them with “Draw boxes”, or read the page in the Read tab.')
      : 'Reading order kept in the draft. Press Apply changes to use it in the book.';
    renderAll();
  };
  /** The boxes inside the rectangle drawn are numbered in reading order, from the smallest number among them. */
  function orderRect(rect) {
    const d = mine();
    const out = orderInside(d.areas, rect, rtlBook);
    if (!out.inside) { status.textContent = 'No box has its middle inside that rectangle. Drag over the boxes you want to number.'; return; }
    remember();
    const picked = d.areas[sel];
    d.areas.splice(0, d.areas.length, ...out.areas);
    sel = picked ? d.areas.indexOf(picked) : -1; sentenceMergeOrder = []; areaOrderCursor = null;
    orderCount = out.inside;
    status.textContent = `${out.inside} box${out.inside === 1 ? '' : 'es'} numbered ${out.first}${out.inside > 1 ? `–${out.first + out.inside - 1}` : ''}, ${rtlBook ? 'from the right' : 'from the left'} and from the top. The other boxes keep their order around them. Drag over another part, or press Finish ordering.`;
  }
  const action = (label, fn, symbol, { pressed, disabled = false, title = label, danger = false, primary = false } = {}) =>
    el('button', { class: `btn small layout-tool-action${danger ? ' danger' : ''}${primary ? ' primary' : ''}`, type: 'button', title, disabled,
      ...(pressed == null ? {} : { 'aria-pressed': String(pressed) }), ...(symbol ? { html: icon(symbol) } : {}), onclick: () => fn() }, label); // (fn gets no click event: some take a page list or a sentence)
  const stopSpeech = () => {
    speechRun += 1;
    speech.stop();
    speaking = false;
    activeSentenceId = null;
  };
  function sentenceRecordsForArea(data, area, areaIndex) {
    if (!area || area.kind === 'skip') return [];
    const source = data?.sentences || [];
    const within = (word) => {
      const x = (word.x + word.w / 2) / data.width, y = (word.y + word.h / 2) / data.height;
      return x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h;
    };
    const found = source.map((sentence) => {
      const words = (sentence.words || []).filter(within);
      return words.length * 2 >= (sentence.words || []).length ? { sentence, words } : null;
    }).filter(Boolean);
    if (typeof area.text === 'string') {
      // Keep sentence geometry from the page OCR document when an area has corrected text.
      // After a rebuild this document contains the corrected words; before it, matching by
      // sentence order still gives the playback highlight a useful position in the box.
      return splitSentenceText(area.text).map((text, localIndex) => ({
        id: `${areaIndex}:${localIndex}`, areaIndex, localIndex, text,
        words: found[localIndex]?.sentence.words || [], bounds: found[localIndex]?.sentence.bounds || [],
        ...(found[localIndex]?.sentence.text?.trim() === text.trim() ? placeOf(found[localIndex].sentence) : {}),
      }));
    }
    return found.map(({ sentence }, localIndex) => ({
      id: `${areaIndex}:${localIndex}`, areaIndex, localIndex, text: sentence.text,
      words: sentence.words || [], bounds: sentence.bounds || [], ...placeOf(sentence),
    }));
  }
  /** Where a sentence is in the page's text (its words a to b): new audio is made from them. */
  const placeOf = (sentence) => (Number.isInteger(sentence.a) ? { a: sentence.a, b: sentence.b, speak: sentence.speak || [], docN: sentence.n } : {});
  function pageSentenceRecords(data = loaded.get(at), areas = mine()?.areas || []) {
    const result = [];
    for (let areaIndex = 0; areaIndex < areas.length; areaIndex++) {
      for (const sentence of sentenceRecordsForArea(data, areas[areaIndex], areaIndex)) {
        result.push({ ...sentence, n: result.length + 1 });
      }
    }
    return result;
  }
  function focusPlayingSentence(sentence) {
    if (Number.isInteger(sentence?.areaIndex) && sentence.areaIndex !== sel) {
      sel = sentence.areaIndex;
      renderToolPanel();
      renderSide();
    }
    activeSentenceId = sentence?.id || null;
    drawFrames();
    const row = [...side.querySelectorAll('[data-layout-sentence]')].find((item) => item.dataset.layoutSentence === activeSentenceId);
    if (row) {
      side.querySelectorAll('.layout-sentence-playing').forEach((item) => item.classList.remove('layout-sentence-playing'));
      row.classList.add('layout-sentence-playing');
      row.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }
    const active = pic.querySelector('.layout-active-sentence');
    if (active) {
      const r = active.getBoundingClientRect(), s = stage.getBoundingClientRect(), margin = 48;
      if (r.top < s.top + margin) stage.scrollBy({ top: r.top - s.top - margin, behavior: 'smooth' });
      else if (r.bottom > s.bottom - margin) stage.scrollBy({ top: r.bottom - s.bottom + margin, behavior: 'smooth' });
      if (r.left < s.left + margin) stage.scrollBy({ left: r.left - s.left - margin, behavior: 'smooth' });
      else if (r.right > s.right - margin) stage.scrollBy({ left: r.right - s.right + margin, behavior: 'smooth' });
    }
  }
  /** The sentences OCR found in a box: from the server's sentences, else cut from its lines. */
  const reviewSentences = (read) => {
    const sentences = Array.isArray(read?.sentences) ? read.sentences.map((sentence) => ({ ...sentence, selected: true })) : [];
    if (!sentences.length && read?.words?.length) {
      const lines = new Map();
      for (const word of [...read.words].sort((x, y) => (x.line ?? 0) - (y.line ?? 0) || x.x - y.x)) {
        const key = word.line ?? 0;
        lines.set(key, [...(lines.get(key) || []), word.t]);
      }
      sentences.push(...splitSentenceText([...lines.values()].map((line) => line.join(' ')).join('\n'))
        .map((text) => ({ text, selected: true, words: [], bounds: [] })));
    }
    return sentences;
  };
  /** The areas a box covers (most of each one). */
  const coveredAreas = (areas, box) => areas.filter((a) => {
    if (a.kind === 'skip') return false;
    const w = Math.min(a.x + a.w, box.x + box.w) - Math.max(a.x, box.x);
    const h = Math.min(a.y + a.h, box.y + box.h) - Math.max(a.y, box.y);
    return w > 0 && h > 0 && (w * h) / (a.w * a.h) >= 0.6;
  });
  /** The one area a box was drawn around: its text is then replaced; for none (or several) the box becomes a new area. */
  const bestArea = (areas, box) => { const covered = coveredAreas(areas, box); return covered.length === 1 ? covered[0] : null; };
  /** Use the sentences chosen in the review: each box replaces its area's text, or is added as a new area. */
  function applyReview() {
    const review = areaReview;
    const d = records.get(review?.page);
    if (!d || at !== review.page) { areaReview = null; status.textContent = 'The page changed while the boxes were being checked. Read them again.'; renderAll(); return; }
    remember();
    let changed = 0, lastIndex = -1;
    for (const item of review.items) {
      const corrected = item.sentences.filter((x) => x.selected && x.text.trim()).map((x) => x.text.trim());
      if (!corrected.length) continue;
      const text = corrected.join('\n');
      const target = item.mode === 'replace' && item.target && d.areas.includes(item.target) ? item.target : null;
      const covered = item.mode === 'cover' ? (item.covers || []).filter((a) => d.areas.includes(a)) : [];
      if (target) { target.text = text; lastIndex = d.areas.indexOf(target); }
      else if (covered.length) {
        // The box takes the place of the areas it covers: one area, with the smallest of their numbers.
        const index = Math.min(...covered.map((a) => d.areas.indexOf(a)));
        d.areas = d.areas.filter((a) => !covered.includes(a));
        d.areas.splice(index, 0, { x: item.bounds.x, y: item.bounds.y, w: item.bounds.w, h: item.bounds.h, kind: 'text', text });
        lastIndex = index;
      } else {
        // (a new area is numbered where it is on the page: after the area just before it in reading order)
        lastIndex = insertByPosition(d.areas, { x: item.bounds.x, y: item.bounds.y, w: item.bounds.w, h: item.bounds.h, kind: 'text', text }, rtlBook);
      }
      changed += 1;
    }
    areaReview = null; sentenceMergeOrder = [];
    if (lastIndex >= 0) { sel = lastIndex; focusSelectionPending = true; }
    status.textContent = changed
      ? `${changed} box${changed === 1 ? '' : 'es'} used in the layout draft. Press Apply changes to save ${changed === 1 ? 'it' : 'them'} in the book.`
      : 'No sentence was chosen: nothing changed.';
    renderAll();
  }
  function areaReviewPanel() {
    if (!areaReview) return null;
    const review = areaReview;
    const d = records.get(review.page);
    const useButton = el('button', { class: 'btn small primary', type: 'button', onclick: applyReview }, 'Use selected sentences in layout');
    const refresh = () => { useButton.disabled = !review.items.some((item) => item.sentences.some((x) => x.selected && x.text.trim())); };
    let number = 0;
    const blocks = review.items.map((item, k) => {
      const letter = String.fromCharCode(65 + (item.key % 26));
      const mode = el('select', { class: 'select', 'aria-label': `What to do with box ${letter}` },
        ...(item.target ? [el('option', { value: 'replace' }, `Replace the text of area ${d.areas.indexOf(item.target) + 1}`)] : []),
        ...((item.covers || []).length > 1 ? [el('option', { value: 'cover' },
          `Replace areas ${item.covers.map((a) => d.areas.indexOf(a) + 1).sort((x, y) => x - y).join(', ')} with this one (number ${Math.min(...item.covers.map((a) => d.areas.indexOf(a) + 1))})`)] : []),
        el('option', { value: 'add' }, 'Add as a new area'));
      mode.value = item.mode;
      const warn = el('p', { class: 'hint' }, '');
      const sayWarn = () => {
        const over = (item.covers || []).filter((a) => d.areas.includes(a)).map((a) => d.areas.indexOf(a) + 1);
        warn.textContent = item.mode === 'add' && over.length
          ? `This box covers area${over.length === 1 ? '' : 's'} ${over.join(', ')}: ${over.length === 1 ? 'its' : 'their'} text would be read twice. ${over.length === 1 ? 'Replace that area instead' : 'Delete those areas afterwards'}, or delete ${over.length === 1 ? 'it' : 'them'} later.` : '';
      };
      mode.addEventListener('change', () => { item.mode = mode.value; sayWarn(); });
      sayWarn();
      const rows = item.sentences.map((sentence) => {
        number += 1;
        const check = el('input', { type: 'checkbox', checked: sentence.selected, 'aria-label': `Use sentence ${number}` });
        check.addEventListener('change', () => { sentence.selected = check.checked; refresh(); drawFrames(); });
        const text = el('textarea', { class: 'input', rows: 2, 'aria-label': `Recognized sentence ${number}` }, sentence.text);
        text.addEventListener('input', () => { sentence.text = text.value; refresh(); });
        return el('div', { class: 'layout-ocr-review-row' }, el('label', { class: 'check' }, check, el('span', { class: 'layout-merge-order' }, String(number))), text);
      });
      return el('div', { class: 'layout-ocr-review-box' },
        el('b', {}, review.items.length > 1 ? `Box ${letter}: ${item.sentences.length} sentence${item.sentences.length === 1 ? '' : 's'}` : `${item.sentences.length} sentence${item.sentences.length === 1 ? '' : 's'} found`),
        el('label', { class: 'field' }, el('span', {}, 'Use it to'), mode), warn,
        el('div', { class: 'layout-ocr-review-rows' }, ...rows),
        el('button', { class: 'btn small', type: 'button', onclick: () => {
          item.sentences.push({ text: '', selected: true, words: [], bounds: [] });
          renderToolPanel(); drawFrames();
          reviewBox.querySelectorAll('.layout-ocr-review-box')[k]?.querySelector('.layout-ocr-review-row:last-child textarea')?.focus();
        } }, '+ Add sentence manually'));
    });
    const section = el('section', { class: 'layout-ocr-review', 'aria-label': 'Check the sentences read' },
      el('h4', {}, 'Check what was read'),
      el('p', { class: 'hint' }, 'Each sentence is numbered here and on the page. Untick a wrong sentence, or correct its text. A box that matches an area replaces that area’s text; a box around several areas takes their place, with the smallest of their numbers; any other box becomes a new area.'),
      ...blocks,
      el('div', { class: 'form-buttons' }, useButton,
        el('button', { class: 'btn small', type: 'button', onclick: () => { areaReview = null; status.textContent = 'Reading cancelled. Nothing was changed.'; renderAll(); } }, 'Cancel')));
    refresh();
    return section;
  }
  /** OCR the boxes (fractions of page n) one after the other, then show what was found to be checked. */
  async function readForReview(n, jobs) {
    if (!onReadArea) { status.textContent = 'Reading a box again is not available for this book.'; return; }
    rereadingArea = true; rereadDraw = false;
    areaDrawing = false; orderRun = false; areaOrderMode = false; mergeAreaMode = false; mergeMode = false; pictureMode = false; eraseDraw = false;
    areaReview = null;
    renderAll();
    const items = [];
    let failed = '';
    try {
      for (let i = 0; i < jobs.length; i++) {
        status.textContent = `Reading ${jobs.length > 1 ? `box ${i + 1} of ${jobs.length}` : 'the box'} on page ${n} with OCR…`;
        renderToolPanel();
        try {
          const sentences = reviewSentences(await onReadArea(n, jobs[i].bounds));
          if (at !== n) return;
          if (sentences.length) items.push({ key: i, bounds: jobs[i].bounds, target: jobs[i].target, covers: jobs[i].covers || (jobs[i].target ? [jobs[i].target] : []),
            mode: jobs[i].target ? 'replace' : (jobs[i].covers || []).length > 1 ? 'cover' : 'add', sentences });
        } catch (error) { failed = error.message; }
      }
      if (!items.length) throw new Error(failed || 'No text was recognized in the box. Nothing was changed.');
      rereadBoxes = [];
      areaReview = { page: n, items };
      const total = items.reduce((sum, item) => sum + item.sentences.length, 0);
      status.textContent = `Found ${total} sentence${total === 1 ? '' : 's'} in ${items.length} box${items.length === 1 ? '' : 'es'}. Check them below (they are numbered on the page too). The layout changes only when you press “Use selected sentences in layout”.`;
    } catch (error) {
      if (at === n) status.textContent = error.message;
    } finally {
      rereadingArea = false;
      if (node?.isConnected) renderAll();
    }
  }
  const rereadSelectedArea = async () => {
    const area = mine()?.areas?.[sel];
    if (!area) { status.textContent = 'Select the existing area you want to read again first: click its number in the list, or its box on the page.'; return; }
    if (!onReadArea) { status.textContent = 'Reading an area again is not available for this book.'; return; }
    const n = at, number = sel + 1;
    rereadingArea = true; areaReview = null;
    status.textContent = `Reading area ${number} of page ${n} again with OCR…`;
    renderAll();
    try {
      const sentences = reviewSentences(await onReadArea(n, { x: area.x, y: area.y, w: area.w, h: area.h }))
        .map((x) => x.text.trim()).filter(Boolean);
      if (at !== n || !mine().areas.includes(area)) return;
      if (!sentences.length) throw new Error('No text was recognized in this area. Nothing was changed.');
      remember();
      area.text = sentences.join('\n');
      // The boxes inside it (most of each one) go: it is one area now, with the smallest of their numbers.
      const d = mine();
      const inside = coveredAreas(d.areas, area).filter((x) => x !== area);
      if (inside.length) {
        const index = Math.min(d.areas.indexOf(area), ...inside.map((x) => d.areas.indexOf(x)));
        d.areas = d.areas.filter((x) => x !== area && !inside.includes(x));
        d.areas.splice(index, 0, area);
      }
      sel = d.areas.indexOf(area); sentenceMergeOrder = []; focusSelectionPending = true;
      status.textContent = `Area ${inside.length ? `${sel + 1} read again (the ${inside.length} box${inside.length === 1 ? '' : 'es'} inside it ${inside.length === 1 ? 'is' : 'are'} replaced by it)` : `${number} read again`}: ${sentences.length} sentence${sentences.length === 1 ? '' : 's'}, shown below (Undo takes it back). Press Apply to save it${built() ? `: page ${n} is then renumbered in reading order` : ''}.`;
    } catch (error) {
      if (at === n) status.textContent = error.message;
    } finally {
      rereadingArea = false;
      if (node?.isConnected) renderAll();
    }
  };
  /** The selected box, which holds several lines, becomes one box for each line (in order, with the numbers after it). One click. */
  const splitAreaLines = () => {
    const d = mine(), area = d?.areas?.[sel], data = loaded.get(at);
    if (!area) { status.textContent = 'Select the box first: click its number in the list, or its box on the page.'; return; }
    if (!data?.words?.length || !data.width || !data.height) { status.textContent = 'This page is not loaded yet. Try again in a moment.'; return; }
    const inside = data.words.filter((w) => {
      const cx = (w.x + w.w / 2) / data.width, cy = (w.y + w.h / 2) / data.height;
      return cx >= area.x && cx <= area.x + area.w && cy >= area.y && cy <= area.y + area.h;
    }).sort((p, q) => (p.y + p.h / 2) - (q.y + q.h / 2));
    if (!inside.length) { status.textContent = 'No words of the page are in this box.'; return; }
    const heights = inside.map((w) => w.h).sort((p, q) => p - q), tall = heights[Math.floor(heights.length / 2)] || 10;
    const lines = [];
    for (const w of inside) {
      const last = lines[lines.length - 1], mid = w.y + w.h / 2;
      if (last && mid - last.mid <= tall * 0.6) { last.top = Math.min(last.top, w.y); last.bottom = Math.max(last.bottom, w.y + w.h); last.mid = (last.top + last.bottom) / 2; }
      else lines.push({ top: w.y, bottom: w.y + w.h, mid });
    }
    if (lines.length < 2) { status.textContent = 'This box is one line already.'; return; }
    remember();
    const typed = typeof area.text === 'string' ? area.text.split(/\r?\n/).filter((t) => t.trim()) : null;
    const pieces = lines.map((line, k) => {
      const top = k ? (lines[k - 1].bottom + line.top) / 2 : Math.max(area.y * data.height, line.top - tall * 0.2);
      const bottom = k < lines.length - 1 ? (line.bottom + lines[k + 1].top) / 2 : Math.min((area.y + area.h) * data.height, line.bottom + tall * 0.2);
      const piece = { ...area, y: top / data.height, h: (bottom - top) / data.height };
      if (typed && typed.length === lines.length) piece.text = typed[k]; else delete piece.text;
      return piece;
    });
    const index = d.areas.indexOf(area);
    d.areas.splice(index, 1, ...pieces);
    sel = index; sentenceMergeOrder = [];
    status.textContent = `The box is now ${pieces.length} boxes, one for each line (Undo takes it back). Press Apply to save it${built() ? `: page ${at} is then renumbered in reading order` : ''}.`;
    renderAll();
  };
  /** Boxes round what the page shows and its text has not (a table the scan's text layer missed): to be read with OCR and checked. */
  let findingMissing = false;
  const findMissing = async () => {
    const n = at, data = loaded.get(n);
    if (!data?.words || !data.width || !data.height) { status.textContent = 'This page is not loaded yet. Try again in a moment.'; return; }
    findingMissing = true; status.textContent = 'Looking for parts of the page with no text…'; renderToolPanel();
    try {
      const { missingTextOnPicture } = await import('./missing-text.js');
      const found = await missingTextOnPicture(data.picture || picture(n), data.words, data.width, data.height);
      if (at !== n) return;
      const fresh = found.filter((f) => !rereadBoxes.some((r) => r.x < f.x + f.w && f.x < r.x + r.w && r.y < f.y + f.h && f.y < r.y + r.h));
      rereadBoxes.push(...fresh.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h })));
      status.textContent = fresh.length
        ? `Found ${fresh.length} part${fresh.length === 1 ? '' : 's'} of the page with no text (lettered on the page). Remove what is only a picture (Take back the last box), then press Read ${fresh.length === 1 ? 'box' : 'boxes'} (OCR).`
        : 'Every dark part of this page is read already.';
    } catch (error) {
      if (at === n) status.textContent = error.message;
    } finally {
      findingMissing = false;
      if (node?.isConnected) renderAll();
    }
  };
  const readDrawnBoxes = async () => {
    if (!rereadBoxes.length) return;
    const areas = mine().areas;
    await readForReview(at, rereadBoxes.map((box) => ({ bounds: { ...box }, target: bestArea(areas, box), covers: coveredAreas(areas, box) })));
  };
  const setRereadDraw = (on) => {
    rereadDraw = on;
    if (on) { areaDrawing = false; orderRun = false; areaOrderMode = false; areaOrderCursor = null; mergeAreaMode = false; mergeMode = false; mergePicked = []; pictureMode = false; eraseDraw = false; areaReview = null; }
    status.textContent = on ? 'Drag a box around text to read it again (text that is missing, badly read, or new). Draw as many boxes as you need, then press Read boxes.' : '';
    renderAll();
  };
  function readVocabulary(rect) {
    const n = at, d = mine();
    rereadDraw = false;
    status.textContent = '';
    vocabularyGrid({ src: loaded.get(n)?.picture || picture(n), crop: rect, language: pageLanguage,
      label: 'Use in layout', read: grid => onReadArea(n, { ...rect, grid }),
      apply: (entries, grid) => {
        if (at !== n || mine() !== d || !node.isConnected) throw new Error('The page changed. Draw the grid again.');
        const boxes = entries.map(({ text, indices }) => ({ ...gridBounds(rect, grid, indices), kind: 'paragraph', text, vocabulary: true }));
        if (boxes.some(a => a.w < .004 || a.h < .004)) throw new Error('The cells are too small. Try fewer rows or columns.');
        const covered = coveredAreas(d.areas, rect).filter(a => boxes.some(b =>
          a.x + a.w / 2 >= b.x && a.x + a.w / 2 <= b.x + b.w && a.y + a.h / 2 >= b.y && a.y + a.h / 2 <= b.y + b.h));
        if (d.areas.length - covered.length + boxes.length > 200) throw new Error('This would exceed 200 areas. Try one sentence per row.');
        remember();
        if (covered.length) {
          sel = d.areas.indexOf(covered[0]);
          d.areas = d.areas.filter(a => !covered.includes(a));
          d.areas.splice(sel, 0, ...boxes);
        } else {
          sel = insertByPosition(d.areas, boxes[0], rtlBook);
          d.areas.splice(sel + 1, 0, ...boxes.slice(1));
        }
        sentenceMergeOrder = []; focusSelectionPending = true;
        status.textContent = boxes.length + ' vocabulary boxes in reading order. Press Apply changes to save them.';
        renderAll();
      },
    });
  }
  const recognitionClass = () => window.SpeechRecognition || window.webkitSpeechRecognition;
  function stopDictation() {
    const was = dictating;
    dictating = false;
    try { recognizer?.stop(); } catch { /* it had not started */ }
    recognizer = null; dictationEditor = null;
    if (was && node?.isConnected) renderToolPanel();
  }
  /** The microphone writes what is said into the text of the selected area (the browser's speech recognition). */
  function toggleDictation() {
    if (dictating) {
      stopDictation();
      status.textContent = 'Dictation stopped. Check the text below, then press Save text in layout.';
      return;
    }
    const Recognition = recognitionClass();
    if (!Recognition) { status.textContent = 'This browser cannot take dictation. Use Microsoft Edge or Google Chrome.'; return; }
    if (!mine()?.areas?.[sel]) { status.textContent = 'Select the box to dictate into first: click its number in the list, or the box on the page.'; return; }
    editAreaText = true; newTextArea = false;
    renderAll();
    const editor = side.querySelector('.design-area-text-editor');
    if (!editor) return;
    dictationEditor = editor;
    const before = editor.value.trim();
    let spokenFinal = '';
    const listener = new Recognition();
    recognizer = listener;
    listener.lang = dictationLanguage;
    listener.continuous = true;
    listener.interimResults = true;
    listener.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const heard = event.results[i][0].transcript;
        if (event.results[i].isFinal) spokenFinal += `${heard} `; else interim += heard;
      }
      editor.value = [before, `${spokenFinal}${interim}`.trim()].filter(Boolean).join('\n');
      editor.scrollTop = editor.scrollHeight;
    };
    listener.onerror = (event) => {
      status.textContent = ({ 'not-allowed': 'The microphone is blocked: allow it for this site in the browser.', 'service-not-allowed': 'Dictation is not allowed in this browser.',
        'no-speech': 'Nothing was heard. Speak, or press Dictate again.', 'audio-capture': 'No microphone was found.', network: 'Dictation needs the internet.' })[event.error]
        || `Dictation stopped (${event.error}).`;
    };
    listener.onend = () => { if (recognizer === listener) { dictating = false; recognizer = null; dictationEditor = null; if (node?.isConnected) renderToolPanel(); } };
    try {
      listener.start();
      dictating = true;
      status.textContent = 'Listening… speak the text of this box. Press Stop dictation when you are done, then Save text in layout.';
    } catch (error) { status.textContent = error.message; recognizer = null; }
    renderToolPanel();
  }
  const beginMergeArea = () => {
    const on = !mergeAreaMode;
    mergeAreaMode = on; pictureRect = null;
    if (on) { areaDrawing = false; areaOrderMode = false; areaOrderCursor = null; mergeMode = false; mergePicked = []; pictureMode = false; eraseDraw = false; }
    status.textContent = mergeAreaMode ? 'Drag around the areas to combine. Only overlapping or fully enclosed area boxes will be merged.' : '';
    renderAll();
  };
  const beginPicture = () => {
    if (pictureMode) { pictureMode = false; pictureRect = null; status.textContent = ''; renderAll(); return; }
    areaDrawing = false; areaOrderMode = false; mergeAreaMode = false;
    pictureMode = true; eraseDraw = false; pictureRect = null; pictureFile = null;
    status.textContent = 'Drag around the picture you want to replace.';
    renderAll();
  };
  const mergeAreas = (indices) => {
    const d = mine();
    const order = [...new Set(indices)].filter((i) => i >= 0 && i < d.areas.length);
    const unique = [...order].sort((a, b) => a - b);
    if (unique.length < 2) { status.textContent = 'Choose at least two areas to merge.'; return; }
    remember();
    const picked = order.map((i) => d.areas[i]);
    const merged = { x: Math.min(...picked.map((a) => a.x)), y: Math.min(...picked.map((a) => a.y)),
      w: Math.max(...picked.map((a) => a.x + a.w)) - Math.min(...picked.map((a) => a.x)),
      h: Math.max(...picked.map((a) => a.y + a.h)) - Math.min(...picked.map((a) => a.y)), kind: picked.find((a) => a.kind !== 'skip')?.kind || picked[0].kind,
      parts: picked.map(({ x, y, w, h, kind }) => ({ x, y, w, h, kind })) };
    if (picked.some((a) => typeof a.text === 'string')) {
      merged.text = picked.filter((a) => a.kind !== 'skip').map((a) => textInArea(loaded.get(at), a)).filter(Boolean).join('\n');
    }
    const first = unique[0];
    d.areas = d.areas.filter((_, i) => !unique.includes(i));
    d.areas.splice(first, 0, merged);
    sel = first; focusSelectionPending = true; mergeMode = false; mergeAreaMode = false; mergePicked = [];
    sentenceMergeOrder = [];
    status.textContent = `Merged ${unique.length} areas into one reading area (area ${first + 1}). This is a draft: press Apply changes to save it in the book.`;
    renderAll();
  };
  const mergeWith = (offset) => {
    const d = mine();
    const otherIndex = sel + offset;
    if (sel < 0 || otherIndex < 0 || otherIndex >= d.areas.length) {
      status.textContent = 'Select an area first, then choose the previous or next area to merge with.';
      return;
    }
    mergeMode = false; mergeAreaMode = false; mergePicked = [];
    mergeAreas(offset < 0 ? [otherIndex, sel] : [sel, otherIndex]);
  };
  const beginMergeChosen = () => {
    mergeMode = !mergeMode; mergePicked = [];
    if (mergeMode) { areaDrawing = false; areaOrderMode = false; areaOrderCursor = null; mergeAreaMode = false; pictureMode = false; eraseDraw = false; }
    status.textContent = mergeMode ? 'Click the areas in the order you want to join them: each gets a number 1, 2, 3 … on the page. Then press Finish merge.' : '';
    renderAll();
  };
  const toggleMergeArea = (i) => {
    if (!mergeMode) return false;
    const pickedAt = mergePicked.indexOf(i);
    if (pickedAt >= 0) mergePicked.splice(pickedAt, 1);
    else mergePicked.push(i);
    sel = i; focusSelectionPending = true;
    status.textContent = `${mergePicked.length} area${mergePicked.length === 1 ? '' : 's'} chosen${mergePicked.length ? `: ${mergePicked.map((k) => k + 1).join(' → ')}` : ''}. Click a numbered area again to let it go. Press Finish merge to join them in this order.`;
    renderAll();
    return true;
  };
  function mergeSelectedSentences(pageSentences) {
    const areas = mine()?.areas || [];
    const picked = sentenceMergeOrder.map((id) => pageSentences.find((sentence) => sentence.id === id)).filter(Boolean);
    if (picked.length < 2) { status.textContent = 'Select at least two sentences on this page to merge.'; return; }
    const anchor = picked[0];
    const selected = new Set(picked.map((sentence) => sentence.id));
    const mergedText = joinSentenceParts(picked.map((sentence) => sentence.text.trim()).filter(Boolean));
    if (!mergedText) { status.textContent = 'The selected sentences have no text to merge.'; return; }
    remember();
    const affected = new Set(picked.map((sentence) => sentence.areaIndex));
    for (const areaIndex of affected) {
      const area = areas[areaIndex];
      const ownSentences = pageSentences.filter((sentence) => sentence.areaIndex === areaIndex);
      const replacement = [];
      for (const sentence of ownSentences) {
        if (sentence.id === anchor.id) replacement.push(mergedText);
        else if (!selected.has(sentence.id)) replacement.push(sentence.text.trim());
      }
      area.text = replacement.filter(Boolean).join('\n');
    }
    sel = anchor.areaIndex;
    focusSelectionPending = true;
    sentenceMergeOrder = [];
    areaReview = null;
    status.textContent = `Merged ${picked.length} sentences in the order you chose them. The first one keeps its place; the others were taken out of their boxes. This is a draft: press Apply changes to save it in the book.`;
    renderAll();
  }
  const readAloud = async (fromId = null) => {
    fromId = typeof fromId === 'string' ? fromId : null; // (a click passes its event: then from the first sentence)
    const d = mine();
    if (!d?.areas?.length || !speech.supported) {
      status.textContent = 'This page has no reading areas yet, or this browser does not support speech.';
      return;
    }
    if (speaking) {
      stopSpeech();
      if (!fromId) { status.textContent = 'Reading stopped.'; renderAll(); return; }
    }
    const n = at;
    let data = loaded.get(n);
    while (loading.has(n) && at === n) await new Promise((resolve) => setTimeout(resolve, 80));
    data ||= loaded.get(n);
    if ((!data?.words?.length) && d.areas.some((a) => typeof a.text !== 'string')) data = await readPage(n, false);
    if (at !== n) return;
    const queue = pageSentenceRecords(data, d.areas).filter((sentence) => sentence.text.trim());
    if (!queue.length) { status.textContent = 'No recognized sentences are inside the page areas yet.'; return; }
    speaking = true;
    const run = ++speechRun;
    let cursor = fromId ? Math.max(0, queue.findIndex((sentence) => sentence.id === fromId)) : 0;
    const next = () => {
      if (run !== speechRun || !node?.isConnected) return;
      if (cursor >= queue.length) {
        speaking = false; activeSentenceId = null; drawFrames(); renderAll();
        status.textContent = 'Finished reading the page.';
        return;
      }
      const sentence = queue[cursor++];
      focusPlayingSentence(sentence);
      if (queue[cursor]) speech.prepare(queue[cursor].text); // (the website's voice: the next one is fetched now)
      if (!speech.speak(sentence.text, { onEnd: next, onError: (e) => {
        if (run !== speechRun) return;
        speaking = false; activeSentenceId = null; status.textContent = e?.message || 'Speech playback stopped because the selected voice could not read this sentence.'; renderAll();
      } })) {
        speaking = false; activeSentenceId = null; status.textContent = 'This browser does not support speech playback.'; renderAll();
      }
    };
    const voice = speech.currentVoice('en');
    const hasNatural = speech.voices.some((v) => /natural/i.test(v.name));
    status.textContent = `Reading ${queue.length - cursor} sentence${queue.length - cursor === 1 ? '' : 's'} in the area order, each one highlighted as it is read. `
      + (voice ? `Voice: “${voice.name}”${/natural/i.test(voice.name) ? ' (natural)' : ''}. ` : '')
      + (!hasNatural && !voice?.website && speech.voices.length ? 'No “Natural” voice is installed in this browser: Microsoft Edge has them (choose one in the app’s voice settings). ' : '')
      + 'Press ▶ by a sentence in the list to start from it.';
    renderAll();
    next();
  };
  const buttonCache = new Map();
  // The book's audio and video (Add a folder, Add files …): made once; after a change the buttons are read again.
  let mediaNode = null;
  const media = () => {
    if (!mediaNode && mediaPanel) mediaNode = mediaPanel(async () => {
      buttonCache.clear();
      if (!node?.isConnected) return;
      await loadButtons(at);
      if (buttonState === 'placing') { buttonTarget = audioTracks.find((t) => !t.placed) || buttonTarget; renderAll(); } // (files added: the first of them is marked)
    });
    return mediaNode;
  };
  let preview = null; // (a recording being listened to from the list)
  const stopPreview = () => { try { preview?.el.pause(); } catch { /* not started */ } preview = null; };
  const togglePreview = (button) => {
    const same = preview?.button === button;
    stopPreview();
    if (same) { renderToolPanel(); return; }
    if (button.t === 'video') { window.open(button.src, '_blank', 'noopener'); return; }
    const sound = new Audio(button.src);
    preview = { button, el: sound };
    sound.addEventListener('ended', () => { if (preview?.el === sound) { preview = null; if (node?.isConnected) renderToolPanel(); } });
    sound.play().catch((error) => { status.textContent = `This recording could not be played: ${error.message}`; preview = null; renderToolPanel(); });
    renderToolPanel();
  };
  async function loadButtons(n = at) {
    if (buttonCache.has(n)) {
      ({ buttons: audioButtons = [], tracks: audioTracks = [], size: buttonSize = null } = buttonCache.get(n));
      return;
    }
    if (!onLoadButtons) return;
    loadingButtons = true; renderToolPanel();
    try {
      const result = await onLoadButtons(n);
      buttonCache.set(n, result || { buttons: [], tracks: [] });
      if (at === n) ({ buttons: audioButtons = [], tracks: audioTracks = [], size: buttonSize = null } = result || {});
    } catch (error) {
      if (at === n) status.textContent = error.message;
    } finally { loadingButtons = false; if (node?.isConnected) renderAll(); }
  }
  const fileName = (t) => t?.title || t?.name || 'the recording';
  /** Add play buttons: the book's files listed (they stay listed while the pages are changed, until Finish). A tap on
   *  a file (or its +, or Add) puts its ▶ on the page open now, at once, where the page is seen; it is dragged where
   *  it belongs. The file after it is marked, for the next tap on Add. */
  async function beginPlaceButton() {
    buttonState = 'placing'; buttonTarget = null;
    stopSpeech(); playMode = false; audioPick = null;
    renderAll();
    await loadButtons(at);
    if (buttonState !== 'placing' || !node?.isConnected) return;
    buttonTarget = audioTracks.find((t) => !t.placed) || audioTracks[0] || null;
    status.textContent = audioTracks.length ? `Tap a file: its ▶ is put on page ${at} at once. Then drag the ▶ where it belongs.` : '';
    renderAll();
  }
  function finishPlacing() {
    buttonState = 'idle'; buttonTarget = null;
    status.textContent = 'Done: the play buttons are saved.';
    renderAll();
  }
  /** Mark the file after this one (or the one marked) for the next Add. */
  function nextTarget(after = buttonTarget) {
    const i = audioTracks.findIndex((t) => t.file === after?.file);
    buttonTarget = audioTracks.slice(i + 1).find((t) => !t.placed) || audioTracks[i + 1] || audioTracks[i] || null;
    renderAll();
  }
  /** The size of page n in its pixels (where the buttons are), from the book: never by reading the page. */
  async function pageSize(n) {
    const known = () => buttonCache.get(n)?.size || (n === at && buttonSize) || (loaded.get(n)?.width && loaded.get(n));
    if (!known()) await loadButtons(n);
    return known() || null;
  }
  /** Where a new ▶ goes: on the right of the part of the page that is seen, under the ▶ already there. */
  function freeSpot(size) {
    const r = pic.getBoundingClientRect(), v = stage.getBoundingClientRect();
    let top = 0.06, bottom = 0.94, left = 0, right = 1;
    if (r.width > 0 && r.height > 0) {
      top = Math.max(0.02, (v.top - r.top) / r.height); bottom = Math.min(0.98, (v.bottom - r.top) / r.height);
      left = Math.max(0, (v.left - r.left) / r.width); right = Math.min(1, (v.right - r.left) / r.width);
      if (bottom - top < 0.05) { top = 0.06; bottom = 0.94; }
      if (right - left < 0.05) { left = 0; right = 1; }
    }
    const x = left + (right - left) * 0.88;
    let y = top + (bottom - top) * 0.2;
    const taken = (yy) => audioButtons.some((b) => Math.abs(b.x / size.width - x) < 0.04 && Math.abs(b.y / size.height - yy) < 0.03);
    for (let k = 0; k < 40 && taken(y) && y < bottom - 0.04; k++) y += 0.035;
    return { x: Math.round(x * size.width), y: Math.round(y * size.height) };
  }
  let saving = Promise.resolve(); // (the buttons added are saved one after the other: each answer has all those before it)
  /** The file's ▶ put on the page open now: shown at once, saved behind (its answer: the page's buttons as saved). */
  async function addToPage(t) {
    if (!t || !onChangeButton) return;
    const n = at;
    const size = await pageSize(n);
    if (!size) { status.textContent = `Page ${n} could not be loaded. Try again.`; return; }
    const spot = freeSpot(size);
    const temp = { t: t.kind || 'audio', title: fileName(t), x: spot.x, y: spot.y, pending: true, file: t.file };
    audioButtons = [...audioButtons, temp];
    const was = { placed: t.placed, pages: t.pages };
    t.placed = true; t.pages = [...new Set([...(t.pages || []), String(n)])]; // (at once: the next file is the next one without a ▶)
    if (!buttonTarget || buttonTarget.file === t.file) nextTarget(t); // (another file's + : the one marked stays marked)
    status.textContent = `▶ ${fileName(t)} is on page ${n}: drag it where it belongs.${buttonTarget && buttonTarget.file !== t.file ? ` Next: ${fileName(buttonTarget)}.` : ''}`;
    renderAll();
    const save = saving.then(() => onChangeButton(n, 'POST', t, spot));
    saving = save.catch(() => {});
    try {
      const list = await save;
      const still = (at === n ? audioButtons : []).filter((b) => b.pending && b !== temp); // (added after it, not saved yet)
      buttonCache.set(n, { buttons: list || [], tracks: audioTracks, size });
      if (at === n) audioButtons = [...(list || []), ...still];
    } catch (error) {
      Object.assign(t, was);
      if (at === n) audioButtons = audioButtons.filter((b) => b !== temp);
      status.textContent = `${fileName(t)}: ${error.message}`;
    }
    if (node?.isConnected) renderAll();
  }
  async function changeButton(method, button, pointOnPage = null) {
    if (!onChangeButton || !button) return;
    const n = at;
    const data = await pageSize(n);
    if (!data) return;
    const x = pointOnPage ? pointOnPage.x * data.width : button.x;
    const y = pointOnPage ? pointOnPage.y * data.height : button.y;
    const wasChosen = chosen() === button;
    if (method === 'PUT' && at === n) { audioButtons = audioButtons.map((b) => (b === button ? { ...b, x, y, pending: true } : b)); drawFrames(); }
    if (method === 'DELETE' && at === n) { // (gone at once; back if it could not be removed)
      audioButtons = audioButtons.filter((b) => b !== button);
      if (wasChosen) chosenButton = null;
      status.textContent = 'Play button removed from this page.';
      renderAll();
    }
    try {
      const save = saving.then(() => onChangeButton(n, method, button, { x, y }));
      saving = save.catch(() => {});
      const list = await save;
      if (method === 'DELETE') { // (on no page any more: told so in the list of files)
        const t = audioTracks.find((x2) => button.src?.endsWith(`/${x2.file}`));
        if (t) { t.pages = (t.pages || []).filter((k) => k !== String(n)); if (!t.pages.length && !(list || []).some((b) => b.src === button.src)) t.placed = false; }
      }
      buttonCache.set(n, { buttons: list || [], tracks: audioTracks, size: data });
      if (at === n) audioButtons = list || [];
      if (wasChosen && method === 'PUT') { // (moved: still the one chosen, where it is now)
        const same = (list || []).filter((b) => b.src === button.src).sort((p, q) => Math.hypot(p.x - x, p.y - y) - Math.hypot(q.x - x, q.y - y))[0];
        chosenButton = same ? { n, src: same.src, x: same.x, y: same.y } : null;
      }
      if (buttonState === 'moving') { buttonState = 'idle'; buttonTarget = null; }
      status.textContent = method === 'DELETE' ? 'Play button removed from this page.' : 'Play button saved on this page.';
    } catch (error) {
      if (at === n) audioButtons = buttonCache.get(n)?.buttons || audioButtons.map((b) => (b.pending && b.src === button.src ? button : b));
      status.textContent = error.message;
    }
    renderAll();
  }
  function removeAudioButton(button) { return changeButton('DELETE', button); }
  /** The ▶ chosen on the page open now (saved: not one being saved), or null. */
  function chosen() {
    const c = chosenButton;
    if (!c || c.n !== at) return null;
    return audioButtons.find((b) => !b.pending && b.src === c.src && Math.abs(b.x - c.x) < 1.5 && Math.abs(b.y - c.y) < 1.5) || null;
  }
  /** Where the red × of the chosen ▶ is drawn (in the page's 1000-wide units): at its top right (top left at the
   *  right edge of the page). */
  function deleteSpot(b, size) {
    const x = b.x / size.width * WIDE, y = b.y / size.height * tall;
    return { x: x + (x > WIDE - 34 ? -19 : 19), y: y + (y < 34 ? 19 : -19) };
  }
  /** Choose (or let go) a sentence to merge; the numbers 1, 2, 3 … on the page and in the list follow the order chosen. */
  function toggleSentencePick(id, on = null) {
    const pos = sentenceMergeOrder.indexOf(id);
    if (pos >= 0 && on !== true) sentenceMergeOrder.splice(pos, 1);
    else if (pos < 0 && on !== false) sentenceMergeOrder.push(id);
    const keep = panelBox.querySelector('.layout-sentence-merge-list')?.scrollTop ?? 0;
    const n = sentenceMergeOrder.length;
    status.textContent = n ? `${n} sentence${n === 1 ? '' : 's'} chosen, numbered in the order you chose them. The first one keeps its place; the others join it.` : '';
    renderToolPanel(); drawFrames();
    const list = panelBox.querySelector('.layout-sentence-merge-list');
    if (list) list.scrollTop = keep;
  }
  function sentenceMergePanel() {
    const all = pageSentenceRecords(loaded.get(at), mine().areas);
    const picked = sentenceMergeOrder.map((id) => all.find((x) => x.id === id)).filter(Boolean);
    const joined = joinSentenceParts(picked.map((x) => x.text.trim()).filter(Boolean));
    const list = el('ol', { class: 'layout-sentence-merge-list' }, ...all.map((sentence) => {
      const pos = sentenceMergeOrder.indexOf(sentence.id);
      const check = el('input', { type: 'checkbox', checked: pos >= 0, 'aria-label': `Select sentence ${sentence.n} to merge` });
      check.addEventListener('change', () => toggleSentencePick(sentence.id, check.checked));
      const row = el('li', { class: `layout-sentence-merge-row${pos >= 0 ? ' merge-picked' : ''}`, dataset: { layoutSentence: sentence.id } });
      row.append(el('label', { class: 'check' }, check, el('span', { class: 'layout-merge-order' }, pos >= 0 ? String(pos + 1) : '')),
        el('div', {}, el('small', {}, `Sentence ${sentence.n} · Area ${sentence.areaIndex + 1}`), el('span', {}, sentence.text)));
      return row;
    }));
    const empty = loading.has(at) ? 'Reading this page… its sentences will appear here.'
      : 'No recognized sentence text is available yet for this page.';
    return el('section', { class: 'layout-sentence-merge' },
      el('h4', {}, `Sentences on page ${at}`),
      el('p', { class: 'hint' }, 'Click a sentence on the page, or tick it here. They are numbered 1, 2, 3 in the order you choose; the first one keeps its place and the others join it.'),
      all.length ? list : el('p', { class: 'hint' }, empty),
      !all.length && !loading.has(at) && onPage ? action('Read this page now', () => readPage(at, false), 'transcribe') : null,
      el('p', { class: 'hint layout-merge-preview', 'aria-live': 'polite' }, picked.length >= 2
        ? `They will become one sentence: “${joined}”` : 'Choose two or more sentences to see how they will read when joined.'),
      el('div', { class: 'form-buttons' },
        action(`Merge selected sentences (${picked.length})`, () => mergeSelectedSentences(all), 'check', {
          primary: picked.length >= 2, disabled: picked.length < 2,
          title: 'Join the chosen sentences in the order chosen, including sentences from different areas' }),
        picked.length ? action('Clear my choice', () => { sentenceMergeOrder = []; status.textContent = ''; renderToolPanel(); drawFrames(); }, 'stop') : null));
  }
  /** A click on a sentence of the page (Audio tab): play mode reads from it; choosing sentences for a new audio picks it. */
  function audioSentenceClick(id, e = {}) {
    if (playMode) { readAloud(id); return; }
    if (!audioPick) return;
    const all = pageSentenceRecords(loaded.get(at), mine().areas);
    const s = all.find((x) => x.id === id);
    if (!s) return;
    if (!Number.isInteger(s.a) || !loaded.get(at)?.k) {
      status.textContent = 'This page was read again or changed here, and is not in the book yet. Press Apply (the red button) first, then choose the sentences.';
      return;
    }
    const ids = audioPick.ids, has = ids.includes(id);
    if (e.ctrlKey || e.metaKey) { if (has) ids.splice(ids.indexOf(id), 1); else ids.push(id); audioPick.anchor = null; }
    else if (audioPick.anchor && ids.includes(audioPick.anchor)) {
      const i = all.findIndex((x) => x.id === audioPick.anchor), j = all.indexOf(s);
      for (const x of all.slice(Math.min(i, j), Math.max(i, j) + 1)) if (Number.isInteger(x.a) && !ids.includes(x.id)) ids.push(x.id);
      audioPick.anchor = null;
    } else if (has) { ids.splice(ids.indexOf(id), 1); if (audioPick.anchor === id) audioPick.anchor = null; }
    else { ids.push(id); audioPick.anchor = id; }
    status.textContent = audioPick.anchor ? 'Now click the last sentence.' : `${ids.length} sentence${ids.length === 1 ? '' : 's'} chosen.`;
    renderToolPanel(); drawFrames();
  }
  function audioPickPanel() {
    if (audioPick.host) return audioPick.host.node;
    const all = pageSentenceRecords(loaded.get(at), mine().areas);
    const chosen = all.filter((x) => audioPick.ids.includes(x.id)).sort((x, y) => x.a - y.a);
    const list = el('ol', { class: 'layout-sentence-merge-list' }, ...all.map((sentence) => {
      const on = audioPick.ids.includes(sentence.id);
      const check = el('input', { type: 'checkbox', checked: on, disabled: !Number.isInteger(sentence.a), 'aria-label': `Use sentence ${sentence.n} in the new audio` });
      check.addEventListener('change', () => audioSentenceClick(sentence.id, { ctrlKey: true }));
      const row = el('li', { class: `layout-sentence-merge-row${on ? ' merge-picked' : ''}`, dataset: { layoutSentence: sentence.id } });
      row.append(el('label', { class: 'check' }, check), el('div', {}, el('small', {}, `Sentence ${sentence.n} · Area ${sentence.areaIndex + 1}`), el('span', {}, sentence.text)));
      return row;
    }));
    return el('section', { class: 'layout-sentence-merge' },
      el('h4', {}, `New audio from page ${at}`),
      el('p', { class: 'hint' }, 'Choose the sentences on the page (first and last), or tick them here. Then press Create audio to choose the voices.'),
      all.length ? list : el('p', { class: 'hint' }, loading.has(at) ? 'Reading this page… its sentences will appear here.' : 'No recognized sentence text is available for this page.'),
      el('div', { class: 'form-buttons' },
        action(`Create audio… (${chosen.length})`, () => {
          const data = loaded.get(at);
          if (!chosen.length || !data?.k) { status.textContent = 'Choose at least one sentence of the finished book page first.'; return; }
          const node2 = el('div', { class: 'layout-audio-form' });
          const host = { node: node2, show: (body) => node2.replaceChildren(body),
            close: () => { audioPick.host = null; renderAll(); },
            done: (rec) => { audioPick = null; status.textContent = `Audio “${rec.title}” is ready. Play it in the reader from the icon next to its paragraph (My audio tab).`; toast(`Audio “${rec.title}” is ready.`); renderAll(); } };
          audioPick.host = host;
          onNewAudio({ page: data.k, sentences: chosen.map(({ a, b, text, speak }) => ({ a, b, text, speak })), host });
          renderAll();
        }, 'wave', { primary: chosen.length > 0, disabled: !chosen.length }),
        chosen.length ? action('Clear my choice', () => { audioPick.ids = []; audioPick.anchor = null; status.textContent = ''; renderToolPanel(); drawFrames(); }, 'stop') : null));
  }
  /** The tool at the top of the Audio tab (it stays in sight): Add play buttons…, then the book's files — a tap on one
   *  (or its +) puts its ▶ on this page at once; Add puts the one marked; Next file; Finish. */
  function placeTool() {
    placeList = null;
    if (buttonState !== 'placing') {
      return el('div', { class: 'layout-place-tool' },
        action('Add play buttons…', beginPlaceButton, 'plus', { primary: true, disabled: !onLoadButtons || !onChangeButton,
          title: 'The book’s files: tap one to put its play button on this page, then drag it where it belongs' }));
    }
    const current = audioTracks.find((t) => t.file === buttonTarget?.file);
    const where = (t) => (t.pages?.length ? `✓ p. ${t.pages.slice(0, 3).join(', ')}${t.pages.length > 3 ? '…' : ''}` : t.placed ? '✓ on a page' : 'no page yet');
    if (audioTracks.length) {
      placeList = el('ul', { class: 'layout-place-files', 'aria-label': 'The book’s files: tap one to put its play button on this page' }, ...audioTracks.map((t) => {
        const on = t.file === current?.file, here = t.pages?.includes(String(at));
        const put = () => addToPage(t);
        return el('li', { class: `${on ? 'current' : ''}${here ? ' here' : ''}` },
          el('button', { type: 'button', class: `layout-place-file${on ? ' current' : ''}`, 'aria-current': on ? 'true' : null, title: `Put its ▶ on page ${at}`, onclick: put },
            el('span', {}, fileName(t)), el('small', {}, here ? '✓ on this page' : where(t))),
          el('button', { type: 'button', class: 'layout-place-add', title: `Put the ▶ of ${fileName(t)} on page ${at}`, 'aria-label': `Put the play button of ${fileName(t)} on page ${at}`, html: icon('plus'), onclick: put }));
      }));
    }
    const say = loadingButtons && !audioTracks.length ? 'Loading the files…'
      : audioTracks.length ? `Tap a file: its ▶ is put on page ${at} at once. Drag any ▶ on the page to move it.`
        : 'There is no audio or video in this book yet: add files below (The book’s audio and video).';
    return el('div', { class: 'layout-place-tool placing' },
      el('p', { class: 'layout-place-now' }, say),
      placeList || '',
      el('div', { class: 'form-buttons' },
        action(current ? `Add ${fileName(current)}` : 'Add', () => addToPage(current), 'plus', { primary: true, disabled: !current,
          title: `Put the ▶ of the file marked on page ${at}; the next file is marked` }),
        action('Next file', () => nextTarget(), 'right', { disabled: !current, title: 'Mark the next file without adding this one' }),
        action('Finish', finishPlacing, 'check', { title: 'Close the list of files' })));
  }
  /** The Audio tab below its tool: its parts, each opened or closed (the play buttons of this page, the book's files and
   *  their scripts, reading aloud). */
  function audioPanel() {
    const part = (key, title, open, ...body) => {
      if (audioOpen[key] == null && !loadingButtons) audioOpen[key] = open; // (opened or closed as it was first shown: files added do not close it)
      const d = el('details', { class: 'layout-audio-step', dataset: { step: key }, open: audioOpen[key] ?? open },
        el('summary', {}, title), ...body);
      d.addEventListener('toggle', () => { audioOpen[key] = d.open; });
      return d;
    };
    const rows = audioButtons.map((b) => el('div', { class: 'layout-button-row' },
      el('span', {}, `${b.title || b.name || 'Recording'}${b.t === 'video' ? ' (video)' : ''}`),
      action(preview?.button === b ? 'Stop' : b.t === 'video' ? 'Watch' : 'Listen', () => togglePreview(b), preview?.button === b ? 'stop' : 'play'),
      action('Move', () => { buttonTarget = b; buttonState = 'moving'; status.textContent = 'Click the new position on the page for this play button.'; renderAll(); }, 'grip'),
      action('Remove', () => removeAudioButton(b), 'trash', { danger: true })));
    return el('div', { class: 'layout-audio-steps' },
      part('buttons', `Play buttons on page ${at}${audioButtons.length ? ` (${audioButtons.length})` : ''}`, true,
        loadingButtons ? el('p', { class: 'hint' }, 'Loading…') : '',
        rows.length ? el('div', { class: 'layout-button-list' }, ...rows) : el('p', { class: 'hint' }, loadingButtons ? '' : 'No play button on this page yet.'),
        el('p', { class: 'hint' }, 'Add more with “Add play buttons…” at the top. You can also drag a ▶ on the page to move it.')),
      part('files', `The book’s audio and video${audioTracks.length ? ` (${audioTracks.length} files)` : ''}`, !loadingButtons && !audioTracks.length,
        el('p', { class: 'hint' }, 'Choose files, or a whole folder (for example the Student’s Book CD). A play button goes by itself where each file’s number is printed on the pages. Their scripts are written here too.'),
        media() || ''),
      part('read', 'Read this page aloud', playMode || !!audioPick,
        el('div', { class: 'form-buttons' },
          action(playMode ? 'Play mode: on' : 'Play mode', () => {
            playMode = !playMode; audioPick = null;
            if (playMode) { buttonState = 'idle'; buttonTarget = null; } // (a click on the page reads: no button is put)
            if (!playMode) stopSpeech();
            status.textContent = playMode ? 'Play mode: click a sentence on the page and it is read aloud, then the sentences after it. Click another sentence to jump there.' : '';
            if (playMode && !loaded.has(at) && !loading.has(at) && onPage) readPage(at, false);
            renderAll();
          }, 'play', { pressed: playMode, title: 'Click a sentence on the page to hear it, as in the reader' }),
          playMode ? action(speaking ? 'Stop reading' : 'Play the whole page', readAloud, speaking ? 'stop' : 'play', { pressed: speaking,
            title: 'Read the page from its first sentence in the order of the boxes' }) : null,
          onNewAudio ? action(audioPick ? 'Cancel new audio' : 'Make new audio (natural voice)…', () => {
            if (audioPick) { audioPick = null; status.textContent = ''; renderAll(); return; }
            stopSpeech(); stopPreview(); playMode = false; buttonState = 'idle'; buttonTarget = null;
            audioPick = { ids: [], anchor: null, host: null };
            status.textContent = 'Click the first sentence on the page, then the last one: all between are chosen. Click a chosen sentence to take it out. Ctrl+click chooses just one.';
            if (!loaded.has(at) && !loading.has(at) && onPage) readPage(at, false);
            renderAll();
          }, 'wave', { disabled: !built(), pressed: !!audioPick,
            title: built() ? 'Choose sentences on this page, then the voices, and make the MP3 here'
              : 'Build the book first (Apply): new audio is made from its finished pages' }) : null),
        el('p', { class: 'hint' }, 'Play mode: click a sentence to hear it. New audio: make an MP3 of sentences with a natural voice.')));
  }
  // ---- The sentences of the selected box (Text tab): heard, corrected, cut in two, joined, deleted, as in the
  // reader's text editor. They are the page's own sentences (the book's text): each change is saved at once
  // (no Apply), and Apply keeps them (library.keep_edits).
  let sentenceBusy = false, sentenceEdit = null, sentenceSplit = null; // (the sentence being typed in, or cut: its number in the page)
  const sentenceUndo = []; // the page's text before each change: [{ k, doc }]
  const sentenceToolsReady = () => !!onSentences && built() && Number.isInteger(loaded.get(at)?.k);
  async function sentenceChange(change, said) {
    const data = loaded.get(at);
    if (sentenceBusy || !sentenceToolsReady()) return;
    sentenceBusy = true; stopSpeech();
    const n = at, k = data.k;
    try {
      const doc = await onSentences.load(k);
      const { toModel, toDoc, OPS } = await import('./editor.js');
      const before = { words: doc.words, sent: doc.sent, clause: doc.clause, blocks: doc.blocks };
      const next = await change({ doc, toModel, toDoc, OPS });
      if (!next || JSON.stringify(next) === JSON.stringify(before)) { status.textContent = 'Nothing changed.'; return; }
      await onSentences.save(k, next);
      sentenceUndo.push({ k, n, doc: before });
      if (sentenceUndo.length > 30) sentenceUndo.shift();
      const fresh = await onPage(n, false); // (the page as the book has it now; the boxes of the draft stay)
      loaded.set(n, fresh);
      sentenceEdit = null; sentenceSplit = null; sentenceMergeOrder = [];
      if (at === n) status.textContent = `${said} Saved in the book at once (no Apply needed).`;
    } catch (error) {
      if (at === n) status.textContent = error.message || 'The sentence could not be changed.';
    } finally {
      sentenceBusy = false;
      if (node?.isConnected) renderAll();
    }
  }
  /** One of the reader's corrections (editor.js OPS) on sentence number docN of the page. */
  const sentenceOp = (op, record, arg, said) => sentenceChange(({ doc, toModel, toDoc, OPS }) => {
    const s = record.docN - 1;
    const range = doc.sent[s];
    if (!range || range[0] !== record.a || range[1] !== record.b) throw new Error('The page’s text changed meanwhile. Try again.');
    let bi = -1, si = -1, kept = 0;
    for (const [sa, sb] of doc.blocks) {
      if (sb <= sa) continue;
      if (s >= sa && s < sb) { bi = kept; si = s - sa; break; }
      kept += 1;
    }
    if (bi < 0) throw new Error('This sentence was not found in the page’s text.');
    const model = toModel(doc);
    OPS[op](model, bi, si, arg);
    return toDoc(model);
  }, said);
  const undoSentence = async () => {
    const last = sentenceUndo[sentenceUndo.length - 1];
    if (!last || sentenceBusy) return;
    sentenceBusy = true;
    try {
      await onSentences.save(last.k, last.doc);
      sentenceUndo.pop();
      loaded.set(last.n, await onPage(last.n, false));
      sentenceEdit = null; sentenceSplit = null;
      status.textContent = 'The last sentence change is taken back.';
    } catch (error) { status.textContent = error.message; } finally { sentenceBusy = false; if (node?.isConnected) renderAll(); }
  };
  function sentencePanel() {
    const d = mine();
    const area = d?.areas?.[sel];
    const head = el('h4', {}, area ? `Sentences of box ${sel + 1}` : 'Sentences');
    const wrap = (...body) => el('section', { class: 'layout-sentences', 'aria-label': 'Sentences of the selected box' }, head, ...body);
    if (!onSentences) return null;
    if (!sentenceToolsReady()) return wrap(el('p', { class: 'hint' }, built()
      ? 'Press Apply once for this page: the sentences can then be changed here.'
      : 'Make the book first (Apply): its sentences can then be heard and changed here.'));
    if (!area) return wrap(el('p', { class: 'hint' }, 'Click a box on the page (or in the list below): its sentences are shown here, to hear, correct, cut in two, join or delete.'));
    const records = sentenceRecordsForArea(loaded.get(at), area, sel);
    if (typeof area.text === 'string' && records.some((r) => !Number.isInteger(r.docN))) {
      return wrap(el('p', { class: 'hint' }, 'The text of this box was typed and is not in the book yet. Press Apply first: its sentences can then be changed here.'));
    }
    if (!records.length) return wrap(el('p', { class: 'hint' }, 'No sentence of the book is in this box.'));
    const rows = records.map((r, i) => {
      const key = r.docN;
      const li = el('li', { class: `layout-sentences-row${r.id === activeSentenceId ? ' on' : ''}`, dataset: { layoutSentence: r.id }, onclick: (e) => {
        if (e.target.closest('button, textarea')) return;
        activeSentenceId = r.id; drawFrames();
        panelBox.querySelectorAll('.layout-sentences-row.on').forEach((x) => x.classList.remove('on'));
        li.classList.add('on');
      } });
      const tools = el('div', { class: 'layout-sentences-tools' });
      const tool = (label, symbol, fn, title, extra = {}) => el('button', { class: `btn small${extra.danger ? ' danger-btn' : ''}`, type: 'button', title, disabled: sentenceBusy || extra.disabled, html: icon(symbol), onclick: fn }, label);
      if (sentenceEdit === key) {
        const ta = el('textarea', { class: 'input', rows: 2, 'aria-label': `Text of sentence ${i + 1}` }, r.text);
        const keep = () => { const value = ta.value.trim(); if (value && value !== r.text.trim()) sentenceOp('text', r, value, 'Sentence corrected.'); else { sentenceEdit = null; renderToolPanel(); } };
        ta.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
          if (ev.key === 'Escape') { ev.preventDefault(); sentenceEdit = null; renderToolPanel(); }
          else if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); keep(); }
        });
        li.append(el('span', { class: 'layout-merge-order' }, String(i + 1)), ta, tools);
        tools.append(tool('Keep', 'check', keep, 'Keep the corrected text (Enter)'), tool('Cancel', 'x', () => { sentenceEdit = null; renderToolPanel(); }, 'Leave it as it was (Esc)'));
        setTimeout(() => { if (ta.isConnected) { ta.focus({ preventScroll: true }); ta.select(); } }, 0);
      } else if (sentenceSplit === key) {
        const words = r.speak || [];
        li.append(el('span', { class: 'layout-merge-order' }, String(i + 1)),
          el('div', { class: 'layout-sentences-words' },
            el('p', { class: 'hint' }, 'Click the word that starts the new sentence:'),
            ...words.map((w, k) => el('button', { class: 'layout-word', type: 'button', disabled: k === 0 || sentenceBusy,
              title: k ? `Cut before “${w}”` : 'The first word', onclick: () => sentenceOp('split', r, k, 'Sentence cut in two.') }, w))), tools);
        tools.append(tool('Cancel', 'x', () => { sentenceSplit = null; renderToolPanel(); }, 'Do not cut it'));
      } else {
        li.append(el('span', { class: 'layout-merge-order' }, String(i + 1)), el('span', { class: 'layout-sentences-text', title: 'Double-click to correct the text',
          ondblclick: () => { sentenceEdit = key; sentenceSplit = null; renderToolPanel(); } }, r.text), tools);
        tools.append(
          tool('Play', 'play', () => { stopSpeech(); activeSentenceId = r.id; drawFrames(); speech.speak(r.text, { onEnd: () => {}, onError: () => {} }); }, 'Hear this sentence'),
          tool('Edit', 'pencil', () => { sentenceEdit = key; sentenceSplit = null; renderToolPanel(); }, 'Correct the words of this sentence'),
          tool('Split', 'scissors', () => { sentenceSplit = key; sentenceEdit = null; renderToolPanel(); }, 'Cut this sentence in two', { disabled: (r.speak || []).length < 2 }),
          tool('Join next', 'merge-down', () => sentenceOp('mergeNext', r, undefined, 'Joined with the sentence after it.'), 'Join it with the sentence after it (in the page’s reading order)'),
          tool('Delete', 'trash', () => sentenceOp('delete', r, undefined, 'Sentence deleted.'), 'Take this sentence out of the book’s text', { danger: true }));
      }
      return li;
    });
    return wrap(
      el('p', { class: 'hint' }, 'These are the sentences the reader shows and reads. A change here is saved in the book at once: you do not need Apply for it.'),
      el('ol', { class: 'layout-sentences-list' }, ...rows),
      el('div', { class: 'form-buttons' },
        el('button', { class: 'btn small', type: 'button', disabled: !sentenceUndo.length || sentenceBusy, onclick: undoSentence, html: icon('back') }, 'Undo sentence change')));
  }
  /** The Read button: it reads what the Scope says (its name is the Scope's: "Read all pages" …). */
  function readButton() {
    const scope = scopeSelect.value;
    if (readingAll) return action('Stop reading pages', () => { readingAll.cancel = true; }, 'stop', { pressed: true, title: 'Stop after the page being read now' });
    if (settingBoxes) return action('Putting boxes…', () => {}, 'books', { disabled: true });
    if (rereadingArea) return action('Reading…', () => {}, 'transcribe', { disabled: true });
    const name = READ_NAMES[scope] || 'Read';
    if (scope === 'page') {
      return action(name, () => readScopedPages([at]), 'transcribe', { title: 'Read this page again from the PDF text, or with OCR, and find its boxes again (a scanned page: a minute or two)' });
    }
    if (scope === 'area') {
      return action(name, rereadSelectedArea, 'transcribe', { disabled: sel < 0 || !onReadArea,
        title: sel < 0 ? 'First choose a box: click it on the page, or its number in the list' : 'Read the chosen box again with OCR, then check the sentences found' });
    }
    const pages = scopeTargets(false);
    const span = pages?.length ? (pages.length === 1 ? `page ${pages[0]}` : `pages ${pages[0]}–${pages[pages.length - 1]}`) : 'no page';
    const fast = built() && onSetBoxes; // (a finished book: boxes from the text it has, in seconds)
    return action(name, () => {
      const todo = scopeTargets(true);
      if (!todo?.length) return;
      if (fast) setBoxes(todo, scope === 'all' ? 'all pages' : scope === 'next' ? 'the next pages' : scope === 'previous' ? 'the previous pages' : 'these pages');
      else readScopedPages(todo);
    }, scope === 'all' ? 'books' : scope === 'next' ? 'right' : scope === 'previous' ? 'left' : 'transcribe', { disabled: !pages?.length,
      title: fast ? `${span}: a box round each paragraph, from the text the book has (a few seconds, no new OCR), saved. Boxes you changed there are replaced.`
        : `${span}: read from the PDF text, or with OCR (a scanned page: a minute or two each)` });
  }
  function renderToolPanel() {
    toolActions.setAttribute('aria-labelledby', `layout-tab-${activeToolTab}`);
    toolTabs.querySelectorAll('[role="tab"]').forEach((tab) => {
      const selected = tab.id === `layout-tab-${activeToolTab}`;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    const items = [];
    let itemsMerge = null;
    if (activeToolTab === 'read') {
      items.push(readButton());
      items.push(action(eraseDraw ? 'Stop deleting' : 'Draw to delete', () => setEraseDraw(!eraseDraw), 'trash', { pressed: eraseDraw,
        title: 'Drag over boxes or lines on the page to delete them: whole boxes go, a part of a box is cut out of it' }));
      items.push(action(rereadDraw === 'grid' ? 'Cancel grid' : 'Vocabulary grid', () => {
        setRereadDraw(rereadDraw === 'grid' ? false : 'grid');
        if (rereadDraw) status.textContent = 'Draw around the word list, including numbers. Leave out the title and border.';
      }, 'select-area', { pressed: rereadDraw === 'grid', disabled: rereadingArea || !onReadArea || !!rereadBoxes.length,
        title: 'Draw around a vocabulary table to read each entry in row order' }));
      items.push(action(rereadDraw === true ? `Stop drawing boxes (${rereadBoxes.length})` : 'Draw boxes to read', () => setRereadDraw(rereadDraw !== true), 'select-area', {
        pressed: rereadDraw === true, disabled: rereadingArea || !onReadArea,
        title: 'Drag boxes around text on the page (missing, badly read or new), then read them all with OCR and check what was found' }));
      items.push(action(findingMissing ? 'Looking…' : 'Find text the page is missing', findMissing, 'select-area', {
        disabled: findingMissing || rereadingArea || !onReadArea,
        title: 'Finds parts of the page with writing but no text (a box of words the scan missed) and draws a box round each, to read them with OCR' }));
      if (rereadBoxes.length) {
        items.push(action(`Read ${rereadBoxes.length} box${rereadBoxes.length === 1 ? '' : 'es'} (OCR)`, readDrawnBoxes, 'transcribe', { primary: true, disabled: rereadingArea,
          title: 'Read the text inside the boxes you drew, then check the sentences found' }));
        items.push(action('Take back the last box', () => { rereadBoxes.pop(); renderAll(); }, 'stop'));
      }
      items.push(action(speaking ? 'Stop reading' : 'Play this page aloud', readAloud, speaking ? 'stop' : 'play', { pressed: speaking,
        title: 'Read every sentence in the current area order with the selected app voice and highlight it' }));
      const aiPages = scopeSelect.value === 'page' ? null : scopeTargets(false);
      if (onAnalyze && aiAll) items.push(action('Stop the AI analysis', () => { aiAll.cancel = true; renderToolPanel(); }, 'stop', { pressed: true,
        title: 'Stop after the page being analyzed now' }));
      else if (onAnalyze && aiPages && aiPages.length > 1) items.push(action(`Analyze ${aiPages.length} pages with AI`, analyzeScope, 'sliders', {
        disabled: aiBusy !== null || !aiInfo?.ready || !aiInfo?.can,
        title: 'Ask AI to make the areas of every page in the scope, with what you told it. Each page is a draft: check it, then Apply.' }));
      else if (onAnalyze) items.push(action('Analyze this page with AI', () => analyze(false), 'sliders', {
        disabled: aiBusy !== null || loading.has(at) || !aiInfo?.ready || !aiInfo?.can,
        title: 'Ask AI to suggest page areas, with what you told it. Review the suggestion before applying it.' }));
      if (onAnalyze && analyzed.has(at) && !aiAll) items.push(action('Analyze again', () => analyze(true), 'repeat', {
        disabled: aiBusy !== null || !aiInfo?.ready || !aiInfo?.can, title: 'Run a new AI layout analysis for this page' }));
      if (onAnalyze && (!aiInfo?.ready || !aiInfo?.can)) {
        items.push(el('p', { class: 'layout-ai-off', role: 'note' }, !aiInfo?.ready
          ? 'AI analysis is switched off: the website has no OpenAI key yet. The owner adds it under Admin → API (the Admin tab of the library), then reopens this window.'
          : 'AI analysis is not on for your account: you have no AI pages left, or the admin has not allowed it.'));
      }
      if (onAnalyze) items.push(aiAskBox);
      toolNote.textContent = `${aiInfo?.ready
        ? 'AI layout suggestions use the OpenAI key configured in Admin → API.'
        : 'To enable AI suggestions, configure OpenAI under Admin → API.'} The Read button reads what the Scope (top right) says: “Read this page only” reads the page again from the PDF text, or with OCR; “Read selected area” reads the chosen box again.${built() && onSetBoxes ? ' All, next, previous pages, a page range or specific pages get a box round each paragraph in a few seconds, saved.' : ''} “Draw to delete” takes out boxes or lines. Apply saves the pages you changed.`;
    } else if (activeToolTab === 'order') {
      if (ordering() || areaOrderMode) { // (a way of ordering is on: Done leaves it and applies the changes, with no question)
        items.push(action('Done: apply and stop ordering', () => {
          if (ordering()) setOrderRun(false); else setAreaOrder(false);
          save.click();
        }, 'check', { primary: true, title: 'Stop ordering and apply the changes to the book' }));
      }
      items.push(action(ordering() ? 'Finish ordering' : 'Draw an area in reading order', () => setOrderRun(!ordering()),
        ordering() ? 'check' : 'select-area', { pressed: ordering(), primary: ordering(),
          title: 'Drag a rectangle over some boxes: they are numbered one after the other, from the top down and from the left (right for Arabic)' }));
      items.push(action('Reference, then click areas', () => setAreaOrder(!areaOrderMode), 'grip', { pressed: areaOrderMode,
        title: 'Choose a starting area, then click each area to place it after the previous one' }));
      items.push(action('Order boxes automatically', () => {
        const d = mine();
        if (d.areas.length < 2) return;
        remember();
        d.areas.splice(0, d.areas.length, ...readingOrder(d.areas, rtlBook));
        sentenceMergeOrder = [];
        sel = -1; areaOrderCursor = null;
        status.textContent = 'Boxes ordered the way a page is read: a heading or a band across first, then each column from top to bottom, left column first. Check the numbers: use Reference, then click areas to fix one.';
        renderAll();
      }, 'arrow-down', { disabled: mine().areas.length < 2, title: 'Number all the boxes by their place on the page, columns included' }));
      items.push(action('Number a new box by itself', () => {
        autoOrder = !autoOrder; store.set('layout-auto-order', autoOrder);
        status.textContent = autoOrder ? 'A box you draw now takes its number by itself, by its place on the page (columns included).' : 'A box you draw goes last. Number it with Reference, then click areas.';
        renderAll();
      }, 'check', { pressed: autoOrder, title: 'When you draw a box, put it in the right place in the reading order' }));
      items.push(action('Clear this page’s areas', () => {
        const d = mine();
        if (!d.areas.length || !confirm(`Clear all ${d.areas.length} areas on page ${at}? Undo restores them.`)) return;
        remember(); d.areas = []; sel = -1; areaOrderCursor = null; setAreaDrawing(false);
      }, 'trash', { danger: true, title: 'Remove all paragraph boxes from the current page' }));
      toolNote.textContent = 'These boxes are the page’s reading areas (paragraphs), not the single sentences of the reader. Press “Sentences” above the page to see the sentences with their numbers. Apply makes the page again from these areas and keeps the sentence corrections you made in the reader’s Text editor, in every box whose text is read as before.';
    } else if (activeToolTab === 'merge') {
      if (mergeMode) {
        items.push(action(`Finish merge: join ${mergePicked.length} area${mergePicked.length === 1 ? '' : 's'}`, () => mergeAreas(mergePicked), 'check', {
          primary: true, disabled: mergePicked.length < 2,
          title: 'Join the numbered areas into one reading area, in the order of their numbers' }));
        items.push(action('Cancel merge', () => { mergeMode = false; mergePicked = []; status.textContent = ''; renderAll(); }, 'stop'));
      } else {
        items.push(action('Merge in chosen order', beginMergeChosen, 'merge-down', { disabled: mine().areas.length < 2,
          title: 'Click the area boxes in the order you want: each gets a number 1, 2, 3 … Then press Finish merge' }));
      }
      items.push(action('Merge with previous area', () => mergeWith(-1), 'merge-up', { disabled: sel < 0 || sel === 0 || mergeMode,
        title: 'Combine the selected area box with the one before it' }));
      items.push(action('Merge with next area', () => mergeWith(1), 'merge-down', { disabled: sel < 0 || sel >= mine().areas.length - 1 || mergeMode,
        title: 'Combine the selected area box with the one after it' }));
      items.push(action('Split box into lines', splitAreaLines, 'scissors', { disabled: sel < 0 || mergeMode,
        title: 'Make the selected box into one box for each of its lines: one click' }));
      items.push(action(mergeAreaMode ? 'Cancel merge by area' : 'Merge areas inside a selection', beginMergeArea, 'select-area', { pressed: mergeAreaMode, disabled: mergeMode,
        title: 'Draw around two or more area boxes to combine them in place' }));
      toolNote.textContent = 'A merge is shown at once and Undo takes it back. Apply (the red button) saves it in the book: only the changed page is made again. '
        + 'Sentences: click a sentence on the page, or tick it in the list; they are numbered 1, 2, 3 in the order you choose, and the first one keeps its place.';
    } else if (activeToolTab === 'audio') {
      items.push(placeTool());
      toolNote.textContent = 'Audio and video are saved at once: you do not need to press Apply for them.';
    } else if (activeToolTab === 'pictures') {
      items.push(action(pictureMode ? 'Cancel picture selection' : 'Select a picture area', beginPicture, 'image', { pressed: pictureMode,
        title: 'Drag a rectangle over the picture to replace it, without leaving page layouts' }));
      if (pictureRect) {
        const file = el('input', { class: 'input', type: 'file', accept: 'image/jpeg,image/png,image/webp', 'aria-label': 'Choose replacement picture' });
        file.addEventListener('change', () => { pictureFile = file.files?.[0] || null; });
        const fit = el('select', { class: 'select', 'aria-label': 'Fit picture' }, el('option', { value: 'cover' }, 'Fill the selected area'), el('option', { value: 'contain' }, 'Fit whole picture'));
        fit.value = pictureFit; fit.addEventListener('change', () => { pictureFit = fit.value; });
        items.push(el('label', { class: 'field' }, el('span', {}, 'Replacement picture'), file), fit,
          action('Replace selected picture', async () => {
            if (!pictureFile || !onReplacePicture) { status.textContent = 'Choose a replacement picture first.'; return; }
            const data = loaded.get(at) || await readPage(at, false);
            if (!data) return;
            const rect = { x: pictureRect.x * data.width, y: pictureRect.y * data.height,
              w: pictureRect.w * data.width, h: pictureRect.h * data.height };
            try {
              status.textContent = 'Replacing the picture on this page…'; renderAll();
              await onReplacePicture(at, rect, pictureFile, pictureFit);
              const current = loaded.get(at);
              if (current?.words) current.words = current.words.filter((word) => {
                const cx = word.x + word.w / 2, cy = word.y + word.h / 2;
                return cx < rect.x || cx > rect.x + rect.w || cy < rect.y || cy > rect.y + rect.h;
              });
              pictureRect = null; pictureFile = null; pictureMode = false;
              const source = picture(at);
              page.load(`${source}${source.includes('?') ? '&' : '?'}refresh=${Date.now()}`, fallbackPicture?.(at));
              status.textContent = 'Picture replaced on this page. The layout remains open.';
            } catch (error) { status.textContent = error.message; }
          }, 'check', { disabled: !onReplacePicture }));
      }
      toolNote.textContent = 'Select an area on the page, then choose an image. The page preview updates here after replacement.';
    } else {
      items.push(action('Edit text in selected area', () => {
        if (sel < 0) { status.textContent = 'Select a box on the page or in the area list first.'; return; }
        editAreaText = !editAreaText; renderAll();
      }, 'pencil', { pressed: editAreaText, title: 'Edit the OCR text for the selected box; the correction is saved with this page layout' }));
      items.push(action(dictating ? 'Stop dictation' : 'Dictate', toggleDictation, 'microphone', { pressed: dictating, disabled: !recognitionClass(),
        title: recognitionClass() ? 'Speak: the words are typed into the text of the selected box' : 'This browser cannot take dictation: use Microsoft Edge or Google Chrome' }));
      items.push(action('Add a text area', () => {
        areaDrawing = true; newTextArea = true; editAreaText = true; areaOrderMode = false;
        mergeAreaMode = false; pictureMode = false; eraseDraw = false;
        status.textContent = 'Draw a box around the missing text. Then type the text in the editor below.'; renderAll();
      }, 'plus', { pressed: newTextArea, title: 'Draw a box and enter its text' }));
      items.push(action('Move areas by reference', () => setAreaOrder(!areaOrderMode), 'grip', { pressed: areaOrderMode,
        title: 'Choose a reference area, then click areas to place after it' }));
      toolNote.textContent = 'Edit the selected area’s text here. Use one line per paragraph; after saving, the book is rebuilt from these corrected words.';
    }
    const typing = document.activeElement === aiAsk; // (moved with the buttons: it keeps the cursor)
    const keepFiles = toolActions.querySelector('.layout-place-files')?.scrollTop;
    toolActions.replaceChildren(...items);
    if (placeList) { // (the files' list where it was; the one chosen in sight)
      if (keepFiles != null) placeList.scrollTop = keepFiles;
      const on = placeList.querySelector('.current');
      if (on && (on.offsetTop < placeList.scrollTop || on.offsetTop + on.offsetHeight > placeList.scrollTop + placeList.clientHeight)) {
        placeList.scrollTop = on.offsetTop - placeList.clientHeight / 3;
      }
    }
    if (typing && aiAsk.isConnected) aiAsk.focus({ preventScroll: true });
    reviewBox.replaceChildren(...(areaReview ? [areaReviewPanel()] : []));
    panelBox.replaceChildren(...(activeToolTab === 'merge' ? [sentenceMergePanel()] : activeToolTab === 'read' ? [aiPanel]
      : activeToolTab === 'audio' ? [audioPick ? audioPickPanel() : null, audioPick?.host ? null : audioPanel()].filter(Boolean)
        : activeToolTab === 'text' ? [sentencePanel()].filter(Boolean) : []));
    applyRow.hidden = activeToolTab === 'audio' && !dirty.size && !applying; // (audio is saved at once: no Apply here)
  }
  node = el('div', { class: `design-editor${steps ? ' has-steps' : ''}`, tabindex: '-1' },
    steps,
    navigator,
    el('div', { class: 'design-workspace' },
      el('section', { class: 'design-page-pane' },
        el('div', { class: 'design-page-tools' },
          el('button', { class: 'btn small', type: 'button', title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => zoomBy(-10) }, '−'),
          zoomLabel,
          el('button', { class: 'btn small', type: 'button', title: 'Zoom in', 'aria-label': 'Zoom in', onclick: () => zoomBy(10) }, '+'),
          el('button', { class: 'btn small', type: 'button', title: 'Show or hide boxes', 'aria-pressed': 'true', onclick: (e) => {
            showBoxes = !showBoxes; e.currentTarget.setAttribute('aria-pressed', String(showBoxes)); drawFrames();
          } }, 'Boxes'),
          el('button', { class: 'btn small', type: 'button', title: 'Show every sentence of the page with its number, as in the reader', 'aria-pressed': 'false', onclick: (e) => {
            showSentences = !showSentences; e.currentTarget.setAttribute('aria-pressed', String(showSentences));
            const n = at; if (showSentences && !loaded.has(n) && !loading.has(n) && onPage) readPage(n, false);
            drawFrames();
          } }, 'Sentences'),
          el('button', { class: 'btn small', type: 'button', title: 'Maximize editor', 'aria-pressed': 'false', onclick: (e) => {
            const expanded = node.classList.toggle('expanded'); e.currentTarget.setAttribute('aria-pressed', String(expanded));
            e.currentTarget.title = expanded ? 'Restore editor' : 'Maximize editor';
          } }, 'Maximize'),
          eraseButton,
          work),
        stage, strip),
      el('aside', { class: 'design-controls' },
        toolPanel, status, toolNote, areaOrderHint, reviewBox, panelBox, side,
        msg,
        el('div', { class: 'form-buttons' },
          el('button', { class: 'btn', type: 'button', onclick: () => onCancel() }, 'Cancel'),
          onPage ? el('button', { class: 'btn', type: 'button', title: 'Reread the selected pages and replace their automatic paragraph boxes',
            onclick: () => { if (confirm('Reread the selected pages and replace their page boxes? Unsaved box changes will be lost.')) readScopedPages(numbers); } }, 'Find boxes again') : '',
          el('span', { class: 'push' })))));

  // The status line stays just under the tools (the panel's height is told to the CSS): a message is never out of sight.
  const controls = node.querySelector('.design-controls');
  const tellPanelHeight = () => controls.style.setProperty('--tool-panel-h', `${toolPanel.offsetHeight}px`);
  if (typeof ResizeObserver === 'function') new ResizeObserver(tellPanelHeight).observe(toolPanel);
  tellPanelHeight();

  function show(n) {
    n = Number(n);
    if (!numbers.includes(n)) return;
    at = n;
    if (pageKey) store.set(`layout-page-${pageKey}`, n);
    if (scopeSelect.value === 'page') {
      rangeStart.value = String(n); rangeEnd.value = String(n); specificPages.value = String(n);
    }
    syncScopeFields();
    stopSpeech(); stopPreview();
    playMode = false; audioPick = null;
    drag = null;
    sel = -1;
    areaDrawing = false; areaOrderMode = false; areaOrderCursor = null; orderRun = false; orderCount = 0;
    rereadDraw = false; rereadBoxes = []; stopDictation();
    mergeAreaMode = false; mergeMode = false; mergePicked = []; pictureMode = false; pictureRect = null;
    areaReview = null; sentenceMergeOrder = []; activeSentenceId = null;
    editAreaText = false; newTextArea = false;
    if (buttonState !== 'placing') { buttonState = 'idle'; buttonTarget = null; } // (placing goes on: the next file may be on this page)
    if (activeToolTab === 'audio') {
      ({ buttons: audioButtons = [], tracks: audioTracks = [], size: buttonSize = null } = buttonCache.get(n) || { buttons: [], tracks: audioTracks, size: null });
      loadButtons(n);
    }
    // A finished book: the boxes of the page's design are not its own (they were drawn on another page of the design):
    // a page with no boxes of its own gets one around each of its paragraphs, saved by themselves.
    const own = built() ? Object.hasOwn(info.pageAreas || {}, String(n)) : hasSavedBoxes(n);
    status.textContent = buttonState === 'placing' ? `Page ${n}: tap a file to put its ▶ here.`
      : loading.has(n) ? `Reading page ${n}: its boxes will fit its text in a moment. You can go to other pages meanwhile.` : own
      ? 'Showing this page’s saved boxes. Use Read → Read this page only if you want to refresh its text and boundaries.' : '';
    page.load(loaded.get(n)?.picture || picture(n), fallbackPicture?.(n));
    renderAll();
    renderWork();
    if (onPage && !loaded.has(n) && !loading.has(n)) readPage(n, false, !own && !records.get(n)?.custom);
  }

  // A page opened that had no saved boxes: once read, its boxes are saved as its own (in a few seconds: the page is
  // not made again). One at a time; not while the whole book is being made.
  let applyChain = Promise.resolve();
  function autoApplyPage(n) {
    applyChain = applyChain.then(async () => {
      const r = records.get(n);
      if (!onApplyPage || applying || !node.isConnected || !r || r.custom || !r.areas?.length) return;
      r.custom = true; r.edited = true;
      const say = (text) => { if (at === n && node.isConnected && !applying) status.textContent = text; };
      savingPages.add(n); renderWork();
      try {
        say(`Page ${n} read. Saving its boxes…`);
        const pageAreas = Object.fromEntries([...records].filter(([, x]) => x.custom).map(([k, x]) => [String(k), x.areas]));
        await onApplyPage(n, designs.map((d) => ({ pages: d.pages, example: d.example, areas: d.areas })), pageAreas, say);
        info.pageAreas = { ...(info.pageAreas || {}), [String(n)]: structuredClone(r.areas) };
        dirty.delete(n);
        say(`Page ${n}: its boxes are saved.`);
        if (node.isConnected) renderApply();
      } catch (err) {
        r.custom = false; r.edited = false;
        say(`Page ${n} is read, but could not be saved yet: ${err.message}`);
      } finally {
        savingPages.delete(n); renderWork();
      }
    });
  }

  async function readPage(n, replace = false, apply = false) {
    if (loading.has(n)) return;
    loading.add(n);
    renderNavigation(); renderWork();
    if (n === at) status.textContent = `Reading page ${n} and finding its paragraphs… You can browse other pages while this finishes.`;
    try {
      const data = await onPage(n, replace); // (replace: read it again from the PDF or with OCR, not what the book has)
      loaded.set(n, data);
      let r = records.get(n);
      if (replace || !r?.custom) {
        if (replace) { rememberPage(n); r = records.get(n); }
        const custom = replace || !!r?.custom;
        if (r) Object.assign(r, { areas: structuredClone(data.areas), custom });
        else {
          r = { areas: structuredClone(data.areas), custom };
          records.set(n, r);
        }
      }
      if (at === n && node.isConnected) {
        if (data.picture) page.load(data.picture, fallbackPicture?.(n));
        const source = ({ saved: 'the book’s saved text (no new OCR)', pdf: 'PDF text', hidden: 'OCR text embedded in the PDF', scan: 'OCR', broken: 'OCR (the PDF text was unusable)', ocr: 'OCR', photo: 'OCR' })[data.how] || 'text extraction';
        status.textContent = `Page ${n} read using ${source}: ${data.words?.length || 0} words found. Check the text and paragraph boundaries below.`;
      }
      if (apply && !replace && data.areas?.length) autoApplyPage(n);
      return data;
    } catch (err) {
      if (at === n) status.textContent = `${err.message} You can still draw and edit outlines, or retry finding paragraphs.`;
      return null;
    } finally {
      loading.delete(n);
      renderWork();
      if (at === n) renderAll(); else renderNavigation();
    }
  }

  function scopeTargets(report = true) {
    msg.textContent = '';
    const fail = (text) => { if (report) msg.textContent = text; return null; };
    if (scopeSelect.value === 'page' || scopeSelect.value === 'area') return [at];
    if (scopeSelect.value === 'all') return [...numbers];
    if (scopeSelect.value === 'next') {
      const pages = numbers.filter((n) => n > at);
      return pages.length ? pages : fail('This is the last page: there are no next pages.');
    }
    if (scopeSelect.value === 'previous') {
      const pages = numbers.filter((n) => n < at);
      return pages.length ? pages : fail('This is the first page: there are no previous pages.');
    }
    if (scopeSelect.value === 'range') {
      const from = Number(rangeStart.value), to = Number(rangeEnd.value);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from > to) return fail('Enter a valid page range, with the first page before the last.');
      const pages = numbers.filter((n) => n >= from && n <= to);
      return pages.length ? pages : fail('That page range does not include any pages in this book.');
    }
    const picked = new Set();
    for (const part of specificPages.value.split(',').map((s) => s.trim()).filter(Boolean)) {
      const match = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!match) return fail('Use page numbers separated by commas, such as 3, 5, 8-10.');
      const firstPage = Number(match[1]), lastPage = Number(match[2] || match[1]);
      if (firstPage > lastPage) return fail('In each page range, put the smaller page number first.');
      numbers.forEach((n) => { if (n >= firstPage && n <= lastPage) picked.add(n); });
    }
    const pages = [...picked].sort((a, b) => a - b);
    return pages.length ? pages : fail('None of those page numbers is in the selected book page range.');
  }

  function updateScopeControls() {
    const targets = scopeTargets(false);
    copyBoxesField.hidden = !targets || targets.length < 2;
    scopeHint.textContent = copyBoxesToScope.checked && !copyBoxesField.hidden
      ? `Saving will copy page ${at}’s box positions and reading order to every page in the scope, replacing their saved boxes.`
      : 'The Read button reads the pages of the Scope. Apply saves the pages you changed. Sentence, picture, and audio edits stay on the current page.';
  }

  function rememberPage(n) {
    let d = records.get(n);
    if (!d) {
      d = { areas: structuredClone(designs[designOf(n)]?.areas || []), custom: false };
      records.set(n, d);
    }
    history.push({ d, areas: structuredClone(d.areas), at: n, sel: n === at ? sel : -1, custom: d.custom, edited: d.edited });
    if (history.length > 30) history.shift();
    dirty.add(n);
  }

  // Many pages at once: a box round each paragraph of each, from the text the book has (no OCR: seconds), saved.
  async function setBoxes(pages, what) {
    if (!onSetBoxes || settingBoxes || !pages.length) return;
    const span = pages.length === 1 ? `page ${pages[0]}` : `pages ${pages[0]}–${pages[pages.length - 1]}`;
    if (!confirm(`Read ${what} (${span}) and put a box round each paragraph? Boxes you changed on these pages are replaced.`)) return;
    settingBoxes = pages;
    status.textContent = `Putting boxes round the paragraphs of ${span}…`;
    renderToolPanel(); renderWork();
    try {
      const put = await onSetBoxes(pages);
      for (const [k, areas] of Object.entries(put)) {
        const n = Number(k), r = records.get(n);
        if (r) Object.assign(r, { areas: structuredClone(areas), custom: true, edited: true });
        else records.set(n, { areas: structuredClone(areas), custom: true, edited: true });
        dirty.delete(n);
      }
      info.pageAreas = { ...(info.pageAreas || {}), ...structuredClone(put) };
      if (Object.hasOwn(put, String(at))) sel = -1;
      const count = Object.keys(put).length, none = pages.length - count;
      status.textContent = `Boxes put on ${count} page${count === 1 ? '' : 's'} from the book’s text, and saved (no new OCR).${none
        ? ` ${none} page${none === 1 ? ' has' : 's have'} no text to put boxes round.` : ''}`;
    } catch (err) {
      status.textContent = `The boxes could not be put: ${err.message}`;
    } finally {
      settingBoxes = null;
      if (node.isConnected) { renderWork(); renderAll(); }
    }
  }

  async function readScopedPages(pageOverride = null) {
    if (readingAll) { readingAll.cancel = true; return; }
    const todo = pageOverride || scopeTargets();
    if (!todo?.length || !onPage) return;
    const task = { cancel: false };
    readingAll = task;
    renderToolPanel();
    let done = 0, failed = 0;
    for (let i = 0; i < todo.length; i++) {
      const n = todo[i];
      if (task.cancel || !node.isConnected) break;
      while (loading.has(n) && !task.cancel) await new Promise((resolve) => setTimeout(resolve, 100));
      if (task.cancel) break;
      status.textContent = `Reading page ${n} (${i + 1} of ${todo.length}) in the selected scope…`;
      renderToolPanel();
      const data = await readPage(n, true);
      if (data) done += 1; else failed += 1;
      if (node.isConnected) {
        if (todo.length > 1) status.textContent = `Read ${done} of ${todo.length} selected pages${failed ? `; ${failed} failed` : ''}.`;
        renderToolPanel();
      }
    }
    if (readingAll === task) {
      readingAll = null;
      if (node.isConnected) {
        if (todo.length > 1 || task.cancel) status.textContent = task.cancel ? `Stopped after reading ${done} of ${todo.length} selected pages.`
          : failed ? `Finished with ${failed} page${failed === 1 ? '' : 's'} that could not be read. Retry the selected scope.`
            : `Finished reading all ${todo.length} selected page${todo.length === 1 ? '' : 's'}. Review the recognized text and outlines on each page.`;
        renderAll();
      }
    }
  }

  function renderAI() {
    if (aiBusy !== null) {
      const seconds = Math.floor((Date.now() - aiStarted) / 1000);
      const names = ['Prepare image and OCR', 'Analyze with OpenAI', 'Validate outlines and coverage'];
      aiPanel.replaceChildren(el('p', { class: 'hint' }, `AI layout · page ${aiBusy} · ${seconds}s: ${aiMessage}`),
        el('div', { class: 'rec-progress offline-progress busy' }, el('div')),
        el('ol', { class: 'layout-ai-steps' }, ...names.map((name, i) => el('li', {}, `${i < aiPhase ? '✓' : i === aiPhase ? '…' : '○'} ${name}`))));
      return;
    }
    const result = suggestions.get(at);
    if (!result) {
      aiPanel.replaceChildren(...(aiErrors.has(at) ? [el('p', { class: 'hint' }, aiErrors.get(at))] : []));
      return;
    }
    const kept = result.areas.filter((a) => a.kind !== 'skip').length;
    aiPanel.replaceChildren(
      el('p', { class: 'hint' }, `AI suggestion: ${kept} readable areas. ${result.ai?.cached ? 'Loaded from cache; no new API request.' : 'Review the suggestion before saving.'}`),
      ...(result.ai?.notes || []).map((note) => el('p', { class: 'hint' }, note)),
      el('div', { class: 'form-buttons' },
        el('button', { type: 'button', class: 'btn small', onclick: () => {
          remember();
          Object.assign(mine(), { areas: structuredClone(result.areas), custom: true, edited: true });
          loaded.set(at, result); sel = -1; areaOrderCursor = null; suggestions.delete(at);
          status.textContent = 'AI outlines are shown as an editable draft. Adjust them, or Undo, then Save layouts when ready.';
          renderAll();
        } }, 'Preview AI outlines'),
        el('button', { type: 'button', class: 'btn small', onclick: () => { suggestions.delete(at); renderAI(); } }, 'Discard suggestion')));
  }

  async function analyze(refresh = false) {
    if (!onAnalyze || aiBusy !== null || !aiInfo?.ready || !aiInfo?.can) return;
    const n = at;
    aiBusy = n; aiPhase = 0; aiMessage = 'Preparing this page…'; aiStarted = Date.now();
    renderNavigation(); renderAI(); renderToolPanel();
    aiTimer = setInterval(() => { if (node.isConnected) renderAI(); }, 1000);
    try {
      const result = await onAnalyze(n, refresh, (phase, message) => { aiPhase = phase; aiMessage = message; if (node.isConnected) renderAI(); }, aiAsk.value);
      if (!Array.isArray(result?.areas)) throw new Error('The server returned no usable AI outlines.');
      suggestions.set(n, result); loaded.set(n, result); analyzed.add(n); aiErrors.delete(n);
      if (at === n) status.textContent = 'AI analysis finished. Your current outlines stay until you preview the suggestion.';
    } catch (error) {
      aiErrors.set(n, keptNote(error.message));
      if (at === n) status.textContent = keptNote(error.message);
    } finally {
      clearInterval(aiTimer); aiTimer = null; aiBusy = null;
      if (node.isConnected) renderAll();
    }
  }
  const keptNote = (message) => (/outlines are kept|layout is kept/.test(message) ? message : `${message} Your current outlines are kept.`);

  /**
   * The pages of the scope analyzed by AI one after the other, with what the owner told it. Each
   * answer becomes that page's draft (Undo takes it back; nothing is saved before Apply).
   */
  async function analyzeScope() {
    if (!onAnalyze || aiBusy !== null || aiAll || !aiInfo?.ready || !aiInfo?.can) return;
    const todo = scopeTargets();
    if (!todo?.length) return;
    if (!window.confirm(`Analyze ${todo.length} pages with AI? Each page is one AI request (pages analyzed before with the same words are not asked again). `
      + 'Their boxes are replaced by a draft you can check; nothing is saved before you press Apply.')) return;
    const task = { cancel: false };
    aiAll = task;
    const ask = aiAsk.value;
    let done = 0;
    const failed = [];
    aiTimer = setInterval(() => { if (node.isConnected) renderAI(); }, 1000);
    try {
      for (let i = 0; i < todo.length && !task.cancel && node.isConnected; i++) {
        const n = todo[i];
        aiBusy = n; aiPhase = 0; aiMessage = `Page ${i + 1} of ${todo.length}…`; aiStarted = Date.now();
        status.textContent = `AI is analyzing page ${n} (${i + 1} of ${todo.length})…`;
        renderNavigation(); renderAI(); renderToolPanel();
        try {
          const result = await onAnalyze(n, false, (phase, message) => { aiPhase = phase; aiMessage = message; if (node.isConnected) renderAI(); }, ask);
          if (!Array.isArray(result?.areas)) throw new Error('The server returned no usable AI outlines.');
          rememberPage(n);
          Object.assign(records.get(n), { areas: structuredClone(result.areas), custom: true, edited: true });
          loaded.set(n, result); analyzed.add(n); aiErrors.delete(n); suggestions.delete(n);
          if (n === at) { sel = -1; areaOrderCursor = null; }
          done += 1;
        } catch (error) {
          aiErrors.set(n, keptNote(error.message));
          failed.push(n);
          if (/limit|API key|not allowed|unavailable|billing/i.test(error.message)) { task.cancel = true; task.why = error.message; } // (the next pages would fail too)
        }
        aiBusy = null;
        if (node.isConnected) renderAll();
      }
    } finally {
      clearInterval(aiTimer); aiTimer = null; aiBusy = null; aiAll = null;
      if (node.isConnected) {
        status.textContent = `AI made the boxes of ${done} of ${todo.length} pages as drafts${failed.length ? `; not page ${failed.slice(0, 12).join(', ')}${failed.length > 12 ? ' …' : ''}` : ''}`
          + `${task.why ? ` (stopped: ${task.why})` : task.cancel ? ' (stopped)' : ''}. Check the pages listed under the red button, then press Apply.`;
        renderAll();
      }
    }
  }

  /** The Apply button says how many pages have draft changes; the pages are listed to go to them (see the changes). */
  function applyPages() {
    const set = new Set(dirty);
    // (the Scope's pages too only when this page's boxes are copied to them: the Scope chosen to read all pages must
    // not make all pages again — hours of OCR on a scanned book)
    if (copyBoxesToScope.checked && !copyBoxesField.hidden) (scopeTargets(false) || []).forEach((n) => set.add(n));
    if (!set.size) set.add(at);
    return [...set].sort((x, y) => x - y);
  }
  function renderApply() {
    const pages = [...dirty].sort((x, y) => x - y);
    const make = applyPages();
    save.innerHTML = icon('check');
    save.append(!built() ? `Apply changes & build the book${pages.length ? ` (${pages.length} page${pages.length === 1 ? '' : 's'} changed)` : ''}`
      : make.length > 1 ? (scopeSelect.value === 'all' && make.length === numbers.length ? 'Apply changes to all pages' : `Apply changes to ${make.length} pages`)
        : `Apply changes to page ${make[0]}`);
    save.title = built() ? 'Save the layout and make again only the pages with changes; the other pages of the book stay as they are'
      : 'Save every draft change of this layout and build the book with it';
    if (finishLabel) { finish.innerHTML = icon('check'); finish.append(finishLabel()); }
    save.classList.toggle('attention', pages.length > 0 && !applying);
    if (applying) return;
    applyBar.hidden = true;
    applyInfo.replaceChildren(pages.length
      ? el('div', { class: 'layout-changed-pages' }, el('span', { class: 'hint' }, 'Changes not applied yet, on page:'),
        ...pages.slice(0, 40).map((n) => el('button', { class: `link-btn layout-changed-page${n === at ? ' on' : ''}`, type: 'button', title: `Go to page ${n}`, onclick: () => show(n) }, String(n))),
        pages.length > 40 ? el('span', { class: 'hint' }, `… and ${pages.length - 40} more`) : null)
      : el('span', { class: 'hint' }, built() ? 'No changes to apply. Your changes to boxes and text are kept as a draft until you press Apply.'
        : 'No unapplied changes. Applying builds the whole book: a long book takes several minutes.'));
  }
  /** While the book is rebuilt: the progress, here by the button (not far down the side). */
  function showApplying(message) {
    applying = true;
    const pct = /\((\d+)%\)/.exec(message);
    applyBar.hidden = false;
    applyBar.classList.toggle('offline-progress', !pct);
    applyBar.classList.toggle('busy', !pct);
    applyBar.firstChild.style.width = pct ? `${pct[1]}%` : '';
    applyInfo.replaceChildren(el('span', { class: 'hint' }, `${message} Keep this window open${built() ? '.' : ': a long book takes several minutes.'}`));
  }
  function renderNavigation() {
    const i = numbers.indexOf(at);
    const choice = el('select', { class: 'select', 'aria-label': 'Go to source page' },
      ...numbers.map((n) => el('option', { value: n, selected: n === at }, `Page ${n}`)));
    choice.addEventListener('change', () => show(Number(choice.value)));
    navigator.replaceChildren(
      el('button', { type: 'button', class: 'btn small', disabled: i <= 0 || rereadingArea, onclick: () => show(numbers[i - 1]) }, '← Previous'),
      choice, el('span', { class: 'hint' }, `${i + 1} / ${numbers.length}`),
      el('button', { type: 'button', class: 'btn small', disabled: i + 1 >= numbers.length || rereadingArea, onclick: () => show(numbers[i + 1]) }, 'Next →'),
      el('button', { type: 'button', class: 'btn small', title: 'Undo the last layout edit', 'aria-label': 'Undo the last layout edit', disabled: !history.length, onclick: () => {
        const old = history.pop();
        old.d.areas = old.areas; old.d.custom = old.custom; old.d.edited = old.edited;
        at = old.at; sel = old.sel; areaOrderCursor = null; focusSelectionPending = sel >= 0;
        if (ordering()) orderCount = Math.min(old.orderCount ?? 0, old.areas.length);
        if (pageKey) store.set(`layout-page-${pageKey}`, at);
        page.load(loaded.get(at)?.picture || picture(at), fallbackPicture?.(at)); renderAll();
     } }, 'Undo'), scopePanel);
    choice.disabled = rereadingArea;
    save.disabled = loading.size > 0 || aiBusy !== null || rereadingArea || applying;
    finish.disabled = applying;
  }

  function renderAll() {
    if (dictating && !dictationEditor?.isConnected) stopDictation(); // (its text box went)
    renderNavigation();
    renderApply();
    renderAI();
    renderToolPanel();
    eraseButton.setAttribute('aria-pressed', String(eraseDraw));
    eraseButton.disabled = activeToolTab === 'audio';
    eraseButton.textContent = ''; eraseButton.insertAdjacentHTML('beforeend', icon('trash')); eraseButton.append(eraseDraw ? 'Stop deleting' : 'Draw to delete');
    stage.classList.toggle('erasing', eraseDraw);
    areaOrderHint.hidden = !(areaDrawing || areaOrderMode);
    if (ordering()) areaOrderHint.textContent = 'Drag a rectangle over the boxes to number. They are numbered top to bottom, then ' + (rtlBook ? 'right to left' : 'left to right') + ', from the smallest number among them.';
    else if (areaDrawing) areaOrderHint.textContent = 'Drag over each paragraph or page section. Boxes are numbered in the order you draw them.';
    else if (areaOrderMode) areaOrderHint.textContent = areaOrderCursor
      ? 'Reference set. Click the next area to move it after the reference; each next click goes after the last area moved. Press the button again to finish.'
      : 'Click the area that should come first as your reference, then click areas in the order they should follow.';
    drawFrames();
    renderSide();
    renderStrip();
    if (focusSelectionPending) {
      focusSelectionPending = false;
      focusSelectionIntoView();
    }
  }

  function focusSelectionIntoView() {
    if (sel < 0) return;
    const keepVisible = (container, target) => {
      if (!container || !target) return;
      const c = container.getBoundingClientRect(), t = target.getBoundingClientRect(), margin = 24;
      let top = container.scrollTop, left = container.scrollLeft;
      if (t.height > c.height - margin * 2) top += (t.top + t.bottom - c.top - c.bottom) / 2;
      else if (t.top < c.top + margin) top += t.top - c.top - margin;
      else if (t.bottom > c.bottom - margin) top += t.bottom - c.bottom + margin;
      if (t.width > c.width - margin * 2) left += (t.left + t.right - c.left - c.right) / 2;
      else if (t.left < c.left + margin) left += t.left - c.left - margin;
      else if (t.right > c.right - margin) left += t.right - c.right + margin;
      container.scrollTo({ top: Math.max(0, top), left: Math.max(0, left), behavior: 'smooth' });
    };
    keepVisible(stage, pic.querySelector(`.frame[data-k="${sel}"]`));
    const fromList = focusFromList;
    focusFromList = false;
    if (fromList) return; // (clicked in the list: the list does not move, so a double-click still lands on the same text)
    // Picked on the page: its row comes to the middle of the list at once, and into view in the panel.
    const areasList = side.querySelector('.design-areas'), row = side.querySelector(`.design-area[data-area-index="${sel}"]`);
    if (areasList && row) {
      const c = areasList.getBoundingClientRect(), t = row.getBoundingClientRect();
      if (t.top < c.top + 8 || t.bottom > c.bottom - 8) areasList.scrollTop += (t.top + t.bottom - c.top - c.bottom) / 2;
      row.scrollIntoView?.({ block: 'nearest' });
    }
  }

  const pickableSentenceMode = () => activeToolTab === 'merge' || audioClick();
  function drawFrames() {
    const d = mine();
    pic.classList.toggle('off', !d); // (a page of no design: its areas cannot be drawn)
    pic.classList.toggle('placing-button', activeToolTab === 'audio' && buttonState === 'moving');
    const ref = d?.areas?.indexOf(areaOrderCursor) ?? -1;
    const overlays = showBoxes ? frames(d?.areas || [], tall, sel, ref, mergePicked) : [];
    const data = loaded.get(at);
    let sentenceRecords = [];
    if (areaReview && areaReview.page === at) {
      let number = 0;
      for (const item of areaReview.items) {
        item.sentences.forEach((sentence, i) => { number += 1; sentenceRecords.push({ ...sentence, id: `review:${item.key}:${i}`, n: number }); });
      }
    } else if (activeToolTab === 'merge' || audioClick()) sentenceRecords = pageSentenceRecords(data, d?.areas || []); // every sentence on the page
    else if (sel >= 0) sentenceRecords = pageSentenceRecords(data, d?.areas || []).filter((sentence) => sentence.areaIndex === sel);
    // "Sentences": every sentence of the page as the reader has it (your corrections there too), with its number.
    const allSentences = showSentences && !areaReview && !pickableSentenceMode();
    if (allSentences) sentenceRecords = (data?.sentences || []).map((s) => ({ id: `page:${s.n}`, n: s.n, bounds: s.bounds || [] }));
    const pickable = (activeToolTab === 'merge' && !areaReview && !mergeMode && !mergeAreaMode) || audioClick();
    const pickedIds = audioClick() && audioPick ? audioPick.ids : sentenceMergeOrder;
    if (showBoxes && data?.width && data?.height) {
      for (const sentence of sentenceRecords) {
        const bounds = sentence.bounds || [];
        const first = bounds[0];
        if (!first) continue;
        const pickAt = pickable ? pickedIds.indexOf(sentence.id) : -1;
        if (pickable) { // (a click on the sentence chooses it, a second click lets it go)
          for (const b of bounds) overlays.push(svg('rect', { class: `layout-sentence-hit${pickAt >= 0 ? ' picked' : ''}`, 'data-sentence': sentence.id,
            x: b.x / data.width * WIDE, y: b.y / data.height * tall, width: b.w / data.width * WIDE, height: b.h / data.height * tall, rx: 3 }));
        }
        if (sentence.id === activeSentenceId) {
          for (const b of bounds) overlays.push(svg('rect', { class: 'layout-active-sentence', x: b.x / data.width * WIDE,
            y: b.y / data.height * tall, width: b.w / data.width * WIDE, height: b.h / data.height * tall,
            rx: 3, 'pointer-events': 'none' }));
        }
        if (allSentences) {
          for (const b of bounds) overlays.push(svg('rect', { class: 'layout-sentence-line', x: b.x / data.width * WIDE, y: b.y / data.height * tall,
            width: b.w / data.width * WIDE, height: b.h / data.height * tall, rx: 3, 'pointer-events': 'none' }));
        }
        const label = String(pickAt >= 0 ? pickAt + 1 : sentence.n || sentence.localIndex + 1);
        const x = first.x / data.width * WIDE, y = first.y / data.height * tall;
        const badgeX = Math.max(11, x - 11), badgeY = Math.max(11, y + 9);
        overlays.push(svg('g', { class: `layout-sentence-number${sentence.id === activeSentenceId ? ' active' : ''}${sentence.selected === false ? ' off' : ''}${pickAt >= 0 ? ' picked' : ''}`,
          transform: `translate(${badgeX} ${badgeY})`, 'pointer-events': 'none' },
        svg('circle', { r: pickAt >= 0 ? 13 : 10 }), svg('text', { dy: '0.35em' }, label)));
      }
    }
    const lettered = [...rereadBoxes, ...(areaReview?.page === at ? areaReview.items.map((item) => item.bounds) : [])];
    lettered.forEach((r, i) => overlays.push(svg('g', { class: 'layout-reread-box', 'pointer-events': 'none' },
      svg('rect', { x: r.x * WIDE, y: r.y * tall, width: r.w * WIDE, height: r.h * tall }),
      svg('g', { transform: `translate(${Math.min(WIDE - 14, r.x * WIDE + 16)} ${Math.min(tall - 14, r.y * tall + 16)})` },
        svg('circle', { r: 14 }), svg('text', { dy: '0.35em' }, String.fromCharCode(65 + (i % 26)))))));
    const currentRect = drag?.mode === 'special' ? drag.rect : null;
    const drawn = currentRect || pictureRect;
    if (drawn) overlays.push(svg('rect', { class: `layout-special-area${drag?.special === 'erase' ? ' erase' : ''}`, x: drawn.x * WIDE, y: drawn.y * tall,
      width: drawn.w * WIDE, height: drawn.h * tall, 'pointer-events': 'none' }));
    const chosenBox = showBoxes && activeToolTab !== 'audio' && !eraseDraw && !drag && sel >= 0 ? d?.areas?.[sel] : null;
    if (chosenBox) { // (its red ×, outside its top right corner: a tap deletes it; about 26px on the screen at every zoom)
      const k = Math.max(1, WIDE / (pic.getBoundingClientRect().width || WIDE));
      const cx = Math.min(WIDE - 14 * k, (chosenBox.x + chosenBox.w) * WIDE + 22 * k), cy = Math.max(14 * k, chosenBox.y * tall - 22 * k);
      overlays.push(svg('g', { class: 'layout-area-delete', 'data-del': String(sel), transform: `translate(${cx} ${cy}) scale(${k})` },
        svg('title', {}, 'Delete this box'), svg('circle', { r: 13 }), svg('text', { dy: '0.35em' }, '×')));
    }
    const size = buttonSize || data;
    if (activeToolTab === 'audio' && size && audioButtons.length) {
      const picked = chosen();
      for (const button of audioButtons) {
        const moving = drag?.mode === 'button' && drag.button === button && drag.p;
        const x = moving ? drag.p.x * WIDE : button.x / size.width * WIDE, y = moving ? drag.p.y * tall : button.y / size.height * tall;
        const name = String(button.title || '').replace(/^(Track|Video|Listen to|Play) /, '');
        const on = button === picked;
        overlays.push(svg('g', { class: `layout-play-marker${moving ? ' moving' : ''}${button.pending ? ' pending' : ''}${on ? ' chosen' : ''}`, transform: `translate(${x} ${y})`, 'pointer-events': 'none' },
          on ? svg('circle', { class: 'layout-play-ring', r: 21 }) : null,
          svg('circle', { r: 15 }), svg('text', { dy: '0.35em' }, '▶'), name ? svg('text', { class: 'layout-play-name', x: on ? 27 : 20, dy: '0.35em' }, name) : null));
      }
      if (picked && !(drag?.mode === 'button' && drag.p)) { // (its red ×: a tap removes it, as Delete does)
        const spot = deleteSpot(picked, size);
        overlays.push(svg('g', { class: 'layout-play-delete', transform: `translate(${spot.x} ${spot.y})`, 'pointer-events': 'none' },
          svg('circle', { r: 11 }), svg('text', { dy: '0.35em' }, '×')));
      }
    }
    page.g.replaceChildren(...overlays);
  }

  function textInArea(data, area) {
    if (typeof area.text === 'string') return area.text;
    if (!data?.words) return '';
    const words = data.words.filter((w) => {
      const x = (w.x + w.w / 2) / data.width, y = (w.y + w.h / 2) / data.height;
      return x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h;
    });
    const lines = new Map();
    for (const word of words) {
      const key = word.line ?? 0;
      lines.set(key, [...(lines.get(key) || []), word.t]);
    }
    return [...lines.values()].map((line) => line.join(' ')).join('\n');
  }

  function renderSide() {
    const d = mine();
    const list = el('ol', { class: 'design-areas' });
    const data = loaded.get(at);
    let n = 0;
    (d?.areas || []).forEach((a, i) => {
      const read = a.kind !== 'skip';
      if (read) n += 1;
      const text = textInArea(data, a);
      const kind = el('select', { class: 'select', 'aria-label': `What is in area ${read ? n : ''}` },
        ...KINDS.map(([v, label]) => el('option', { value: v, selected: v === a.kind }, label)));
      kind.addEventListener('change', () => { remember(); a.kind = kind.value; renderAll(); });
      const move = (by) => {
        const j = i + by;
        if (j < 0 || j >= d.areas.length) return;
        remember();
        [d.areas[i], d.areas[j]] = [d.areas[j], d.areas[i]];
        sentenceMergeOrder = [];
        sel = j; focusSelectionPending = true;
        drawFrames();
        renderAll();
      };
      list.append(el('li', { class: `design-area ${a.kind}${i === sel ? ' on' : ''}${a === areaOrderCursor ? ' reference' : ''}${mergePicked.includes(i) ? ' merge-picked' : ''}`, dataset: { areaIndex: i }, onclick: (e) => {
        if (e.target.closest('textarea')) return;
        const rowHit = e.target === e.currentTarget || e.target.classList.contains('n') || e.target.closest('.design-area-content');
                if (mergeMode && rowHit) { toggleMergeArea(i); return; }
        if (areaOrderMode && rowHit) { orderArea(i); return; }
        if (rowHit) {
          if (sel === i && !areaReview) return; // (selected already: the list is not made again, so a double-click finds its text)
          if (sel !== i) areaReview = null;
          sel = i; focusSelectionPending = true; focusFromList = true; drawFrames(); renderAll();
        }
      }, ondblclick: (e) => { // (double-click the text: edit it)
        if (e.target.closest('select, button') || !e.target.closest('.design-area-content')) return;
        if (ordering() || mergeMode || areaOrderMode) return;
        window.getSelection?.()?.removeAllRanges();
        // (the first click may have made the list again: the row now in the list, not the one that was clicked)
        const hit = e.target.closest('.design-area-content');
        const box = hit.isConnected ? hit : side.querySelector(`.design-area[data-area-index="${i}"] .design-area-content`);
        if (!box || box.querySelector('textarea')) return;
        sel = i; areaReview = null; drawFrames();
        const editor = el('textarea', { class: 'input design-area-inline-editor', rows: Math.min(8, Math.max(2, text.split('\n').length)), 'aria-label': `Text of area ${read ? n : i + 1}` }, text);
        let finished = false;
        const finish = (keep) => {
          if (finished) return;
          finished = true;
          const value = editor.value.trim();
          if (keep && value !== text.trim()) {
            remember();
            if (value) a.text = value; else delete a.text;
            sentenceMergeOrder = [];
            status.textContent = `Text of area ${read ? n : i + 1} changed. Press Apply to save it in the book (Undo takes it back).`;
          }
          renderAll();
        };
        editor.addEventListener('blur', () => finish(true));
        editor.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
          if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
          else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); finish(true); }
        });
        box.replaceChildren(editor);
        box.classList.remove('empty');
        status.textContent = `Editing area ${read ? n : i + 1}: type, then click outside or press Ctrl+Enter to keep it. Esc cancels.`;
        editor.focus({ preventScroll: true }); // (it is under the pointer: nothing scrolls)
      } },
        el('span', { class: 'n' }, read ? String(n) : '×'),
        el('div', { class: 'design-area-details' },
          el('div', { class: `design-area-content${text ? '' : ' empty'}`, title: text || '' }, text || (loading.has(at) ? 'Reading this page…' : 'No text detected in this area yet.')),
          el('label', { class: 'design-area-kind' }, el('span', {}, 'Read as'), kind)),
        el('button', { class: 'icon-btn', type: 'button', title: 'Read it earlier', 'aria-label': 'Read it earlier', disabled: i === 0, onclick: () => move(-1) }, '↑'),
        el('button', { class: 'icon-btn', type: 'button', title: 'Read it later', 'aria-label': 'Read it later', disabled: i === d.areas.length - 1, onclick: () => move(1) }, '↓'),
        el('button', { class: 'icon-btn', type: 'button', title: 'Remove this area', 'aria-label': 'Remove this area', onclick: () => remove(i) }, '✕')));
    });
    const state = !d.areas.length ? 'This page has no readable outlines. Add areas to include its text; saving it empty excludes all text on this page.' : '';
    const outside = data ? data.words.filter((w) => {
      const x = (w.x + w.w / 2) / data.width, y = (w.y + w.h / 2) / data.height;
      return !d.areas.some((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
    }).length : 0;
    const fullText = data ? [...new Map(data.words.map((w) => [w.line ?? 0, null])).keys()]
      .map((line) => data.words.filter((w) => (w.line ?? 0) === line).map((w) => w.t).join(' ')).join('\n') : '';
    const keepListAt = side.querySelector('.design-areas')?.scrollTop ?? 0; // (the list stays where it is: no jump back to its top)
    side.replaceChildren(
      el('h4', {}, `Page ${at}`),
      el('p', { class: 'hint' }, data
        ? `Recognized page text (${data.words?.length || 0} words). Each box below shows its text.`
        : loading.has(at) ? 'This page is being read now. Its recognized text and paragraph outlines will appear here.'
          : hasSavedBoxes(at) ? 'Saved page boxes are shown. Read this page only (Read tab) refreshes the recognized text or finds missing areas.'
            : 'No page text is loaded yet. Use Read to recognize this page.'),
      data ? el('details', { class: 'layout-page-transcript' },
        el('summary', {}, 'Show all recognized page text'), el('pre', {}, fullText || 'No text was recognized on this page.')) : '',
      state ? el('p', { class: 'hint' }, state) : '',
      outside ? el('p', { class: 'hint' }, `${outside} detected words are outside the outlines and will be left out. Draw an area around any text you want to include.`) : '',
      d?.areas?.length ? el('h4', {}, 'Reading order: each area is read in sequence') : '',
      d?.areas?.length ? el('p', { class: 'hint' }, 'The text below is what was found in each box. “Read as” changes how the words become spoken sentences; it does not replace the detected text.') : '',
      d?.areas?.length ? el('details', { class: 'design-kind-help' },
        el('summary', {}, 'What do the “Read as” choices do?'),
        el('ul', {},
          el('li', {}, 'Text: keep normal sentence and paragraph grouping.'),
          el('li', {}, 'One paragraph: keep the sentences together as one paragraph.'),
          el('li', {}, 'Heading: read the whole heading together.'),
          el('li', {}, 'Separate exercise lines: keep each printed line separate.'),
          el('li', {}, 'Dialogue: remove speaker labels such as A: and B:.'),
          el('li', {}, 'New words: read each word with its meaning.'),
          el('li', {}, 'Don’t read: exclude this box from speech.'))) : '', list,
      el('p', { class: 'hint' }, 'Draw areas in order, or choose Reference order and click a starting area followed by the areas to move after it. Drag an area to move it, drag its corners to resize it, or select it to edit its bounds and text preview.'), selectedControls(d));
    list.scrollTop = keepListAt;
  }

  function orderArea(i) {
    const d = mine();
    const picked = d?.areas?.[i];
    if (!picked) return;
    if (sel !== i) { sentenceMergeOrder = []; areaReview = null; }
    if (!areaOrderCursor) {
      areaOrderCursor = picked;
      sel = i; focusSelectionPending = true;
      status.textContent = 'Reference selected. Now click the areas to place after it, one by one.';
      renderAll();
      return;
    }
    if (picked === areaOrderCursor) {
      status.textContent = 'That is already the reference. Click another area to move it after this one.';
      renderAll();
      return;
    }
    remember();
    d.areas.splice(i, 1);
    const anchor = d.areas.indexOf(areaOrderCursor);
    if (anchor < 0) { areaOrderCursor = null; renderAll(); return; }
    d.areas.splice(anchor + 1, 0, picked);
    areaOrderCursor = picked;
    sel = anchor + 1; focusSelectionPending = true;
    status.textContent = 'Area moved. Click the next area to place after it, or turn off Reference order to finish.';
    renderAll();
  }

  function selectedControls(d) {
    const a = d?.areas?.[sel];
    if (!a) return '';
    const box = el('div', { class: 'design-selected' }, el('h4', {}, 'Selected area'), el('b', { class: 'design-text-heading' }, editAreaText ? 'Edit recognized text' : 'Text in this box'));
    const data = loaded.get(at);
    const text = textInArea(data, a);
    box.append(el('p', { class: 'design-paragraph-text' }, text || (data ? 'No text found inside this outline.' : 'Load this page’s text to see the paragraph here.')));
    const sentences = pageSentenceRecords(data, d.areas).filter((sentence) => sentence.areaIndex === sel);
    if (sentences.length) box.append(el('div', { class: 'layout-area-sentences' },
      el('b', {}, `Sentences in reading order (${sentences.length})`),
      el('ol', {}, ...sentences.map((sentence) => el('li', { class: sentence.id === activeSentenceId ? 'layout-sentence-playing' : '',
        dataset: { layoutSentence: sentence.id } }, el('span', { class: 'layout-sentence-index' }, sentence.n), sentence.text,
      el('button', { class: 'icon-btn layout-sentence-play', type: 'button', title: 'Read from this sentence', 'aria-label': `Read from sentence ${sentence.n}`,
        html: icon('play'), onclick: (e) => { e.stopPropagation(); readAloud(sentence.id); } }))))));
    if (editAreaText) {
      const editor = el('textarea', { class: 'input design-area-text-editor', rows: 6, 'aria-label': 'Corrected text for this page area' }, text);
      box.append(el('p', { class: 'hint design-paragraph-text' }, 'Correct or replace the text here. Put each paragraph on its own line; saving the book layout uses this text for the area.'), editor,
        el('div', { class: 'form-buttons design-paragraph-text' },
          el('button', { class: 'btn small primary', type: 'button', onclick: () => {
            remember();
            if (editor.value.trim()) a.text = editor.value.trim(); else delete a.text;
            editAreaText = false; newTextArea = false;
            status.textContent = 'Text correction saved in this page layout. Save boxes and process book to apply it to the book.';
            renderAll();
          } }, 'Save text in layout'),
          typeof a.text === 'string' ? el('button', { class: 'btn small', type: 'button', onclick: () => {
            remember(); delete a.text; editAreaText = false;
            status.textContent = 'This area will use its OCR text again after the book is processed.'; renderAll();
          } }, 'Use OCR text again') : null));
    }
    for (const [key, label] of [['x', 'Left'], ['y', 'Top'], ['w', 'Width'], ['h', 'Height']]) {
      const input = el('input', { type: 'number', class: 'input', min: key === 'w' || key === 'h' ? 1 : 0,
        max: 100, step: 0.1, value: Number(a[key] * 100).toFixed(1), 'aria-label': `${label} percent` });
      input.addEventListener('change', () => {
        if (!input.value || !Number.isFinite(Number(input.value))) return;
        remember(); a[key] = Math.max(key === 'w' || key === 'h' ? SMALLEST : 0, clamp(Number(input.value) / 100));
        a.w = Math.min(a.w, 1 - a.x); a.h = Math.min(a.h, 1 - a.y);
        if (a.w < SMALLEST) { a.w = SMALLEST; a.x = 1 - a.w; }
        if (a.h < SMALLEST) { a.h = SMALLEST; a.y = 1 - a.h; }
        renderAll();
      });
      box.append(el('label', { class: 'field' }, el('span', {}, `${label} (%)`), input));
    }
    return box;
  }

  // The strip of pages: made once, then only changed (the page open marked; a page made again: its new picture). Made
  // again on each change, its pictures still on their way were dropped and asked for again: on a slow connection
  // many stayed black.
  const thumbs = new Map(); // page number: its button in the strip
  let stripAt = null;
  function renderStrip() {
    if (!thumbs.size) {
      strip.replaceChildren(el('span', { class: 'hint' }, `Pages (${numbers.length}):`),
        ...numbers.map((n) => {
          const b = el('button', { type: 'button', class: 'design-thumb', title: `Page ${n}`, onclick: () => show(n) },
            el('img', { src: picture(n, true), alt: '', loading: 'lazy', decoding: 'async' }), el('span', {}, String(n)));
          thumbs.set(n, b);
          return b;
        }));
    }
    for (const [n, b] of thumbs) {
      if (n === at) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      const img = b.firstChild, src = picture(n, true);
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
    }
    if (stripAt !== at) { // (another page: brought into sight)
      stripAt = at;
      thumbs.get(at)?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
    }
  }

  function remove(i) {
    remember();
    sentenceMergeOrder = [];
    const d = mine();
    if (d.areas[i] === areaOrderCursor) areaOrderCursor = null;
    d.areas.splice(i, 1);
    sel = -1;
    drawFrames();
    renderAll();
  }

  // Drawing, moving, sizing an area on the page.
  const point = (e) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(pic.getScreenCTM().inverse());
    return { x: clamp(p.x / WIDE), y: clamp(p.y / tall) };
  };
  /** The play button (saved) under the point p of the page, if there is one. */
  const markerAt = (p) => {
    const size = buttonSize || loaded.get(at);
    if (!size?.width || !onChangeButton) return null;
    const near = audioButtons.filter((b) => !b.pending).map((b) => ({ b, far: Math.hypot((b.x / size.width - p.x) * WIDE, (b.y / size.height - p.y) * tall) }))
      .sort((x, y) => x.far - y.far)[0];
    return near && near.far <= 26 ? near.b : null;
  };
  /** The chosen ▶, when p is on its red ×. */
  const deleteAt = (p) => {
    const b = chosen(), size = buttonSize || loaded.get(at);
    if (!b || !size?.width) return null;
    const spot = deleteSpot(b, size);
    return Math.hypot(p.x * WIDE - spot.x, p.y * tall - spot.y) <= 15 ? b : null;
  };
  pic.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    if (activeToolTab === 'audio') { // (no boxes are drawn here: the page's ▶ are dragged; files are added from the list)
      node.focus({ preventScroll: true });
      const p = point(e);
      const hit = e.target.closest('[data-sentence]');
      if (hit && audioClick()) { audioSentenceClick(hit.dataset.sentence, e); e.preventDefault(); return; }
      const free = !playMode && !audioPick; // (not reading aloud, not choosing sentences for new audio)
      const gone = free && buttonState !== 'moving' && deleteAt(p);
      if (gone) { void removeAudioButton(gone); e.preventDefault(); return; } // (its red ×)
      const marker = free && buttonState !== 'moving' && markerAt(p);
      if (marker) { // (tapped: chosen, for Delete; dragged: moved — also while the page is read)
        chosenButton = { n: at, src: marker.src, x: marker.x, y: marker.y };
        drag = { mode: 'button', button: marker, from: p, p: null };
        pic.setPointerCapture(e.pointerId);
        status.textContent = `▶ ${marker.title || 'Play button'} chosen: drag it to move it, or press Delete (or tap its red ×) to remove it.`;
        drawFrames();
      } else if (buttonState === 'moving') {
        if (buttonTarget) void changeButton('PUT', buttonTarget, p);
      } else if (free) {
        if (chosenButton) { chosenButton = null; drawFrames(); }
        status.textContent = buttonState === 'placing' ? 'Tap a file in the list to put its ▶ on this page, then drag the ▶ where it belongs.'
          : 'Drag a ▶ to move it. Tap a ▶, then press Delete to remove it. To add one: Add play buttons… at the top.';
      }
      e.preventDefault(); return;
    }
    const d = mine();
    if (!d || loading.has(at)) return;
    node.focus({ preventScroll: true }); // (the Delete key)
    const p = point(e);
    const handle = e.target.closest('[data-h]');
    const frame = e.target.closest('[data-k]');
    const hit = e.target.closest('[data-sentence]');
    if (hit && activeToolTab === 'merge' && !mergeMode && !mergeAreaMode && !areaReview) { toggleSentencePick(hit.dataset.sentence); e.preventDefault(); return; }
    if (mergeMode && frame) { toggleMergeArea(+frame.dataset.k); e.preventDefault(); return; }
    if (areaOrderMode) {
      if (frame) orderArea(+frame.dataset.k);
      else status.textContent = 'Click an existing area box to set or move it in the reading order.';
      e.preventDefault();
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del && sel >= 0 && !eraseDraw) { // (the red × of the box chosen: it is deleted, as Delete does)
      const n = sel + 1;
      remove(sel);
      status.textContent = `Box ${n} deleted. Undo brings it back; Apply saves it in the book.`;
      e.preventDefault(); return;
    }
    if (eraseDraw || pictureMode || mergeAreaMode || rereadDraw || ordering()) {
      const special = eraseDraw ? 'erase' : rereadDraw ? 'reread' : pictureMode ? 'picture' : ordering() ? 'order' : 'merge';
      drag = { mode: 'special', special, from: p, rect: null };
    } else if (areaDrawing) {
      sel = -1;
      drag = { mode: 'draw', from: p, a: null };
    } else if (handle && sel >= 0) drag = { mode: handle.dataset.h, from: p, a: { ...d.areas[sel] } };
    else if (frame) {
      const nextSel = +frame.dataset.k;
      if (sel !== nextSel) areaReview = null;
      sel = nextSel; focusSelectionPending = true;
      drag = { mode: 'move', from: p, a: { ...d.areas[sel] } };
      renderToolPanel();
      renderSide();
    } else {
      sel = -1;
      drag = { mode: 'draw', from: p, a: null };
      renderToolPanel();
      renderSide();
    }
    pic.setPointerCapture(e.pointerId);
    drawFrames();
    e.preventDefault();
  });
  pic.addEventListener('pointermove', (e) => {
    if (!drag) { // (a hand over a play button: it can be dragged)
      pic.classList.toggle('over-marker', activeToolTab === 'audio' && !playMode && !audioPick && buttonState !== 'moving' && !!markerAt(point(e)));
      return;
    }
    const p = point(e);
    const dx = p.x - drag.from.x, dy = p.y - drag.from.y;
    if (drag.mode === 'button') {
      if (drag.p || Math.hypot(dx * WIDE, dy * tall) > 4) { drag.p = p; drawFrames(); }
      e.preventDefault(); return;
    }
    if (drag.mode === 'special') {
      if (Math.hypot(dx, dy) < SMALLEST) return;
      drag.rect = { x: Math.min(p.x, drag.from.x), y: Math.min(p.y, drag.from.y), w: Math.abs(dx), h: Math.abs(dy) };
      drawFrames(); e.preventDefault(); return;
    }
    const d = mine();
    if (!drag.remembered && Math.hypot(dx, dy) > 0.001) { remember(); drag.remembered = true; }
    if (drag.mode === 'draw') {
      if (!drag.a && Math.hypot(dx, dy) < SMALLEST) return;
      d.areas ??= [];
      if (!drag.a) { drag.a = { x: p.x, y: p.y, w: 0, h: 0, kind: 'text' }; d.areas.push(drag.a); sel = d.areas.length - 1; focusSelectionPending = true; }
      Object.assign(drag.a, { x: Math.min(p.x, drag.from.x), y: Math.min(p.y, drag.from.y), w: Math.abs(dx), h: Math.abs(dy) });
    } else if (drag.mode === 'move') {
      const a = drag.a;
      Object.assign(d.areas[sel], { x: clamp(Math.min(a.x + dx, 1 - a.w)), y: clamp(Math.min(a.y + dy, 1 - a.h)) });
    } else { // a corner: '00' top left … '11' bottom right
      const a = drag.a;
      let [x0, y0, x1, y1] = [a.x, a.y, a.x + a.w, a.y + a.h];
      if (drag.mode[0] === '0') x0 = p.x; else x1 = p.x;
      if (drag.mode[1] === '0') y0 = p.y; else y1 = p.y;
      Object.assign(d.areas[sel], { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) });
    }
    drawFrames();
  });
  const done = async () => {
    if (!drag) return;
    const d = mine();
    if (drag.mode === 'button') {
      const { button, p } = drag;
      drag = null;
      if (p) await changeButton('PUT', button, p); // (not moved: nothing changes)
      else drawFrames();
      return;
    }
    if (drag.mode === 'special') {
      const { special, rect } = drag;
      drag = null;
      if (!rect || rect.w < SMALLEST || rect.h < SMALLEST) { drawFrames(); renderAll(); return; }
      if (special === 'picture') {
        pictureRect = rect; pictureMode = false;
        status.textContent = 'Choose a replacement image in the Pictures tab, then replace it here.';
      } else if (special === 'erase') {
        eraseRect(rect);
      } else if (special === 'reread') {
        if (rereadDraw === 'grid') { readVocabulary(rect); renderAll(); return; }
        rereadBoxes.push(rect);
        status.textContent = `${rereadBoxes.length} box${rereadBoxes.length === 1 ? '' : 'es'} drawn. Draw another, or press Read ${rereadBoxes.length === 1 ? 'box' : 'boxes'} (OCR).`;
      } else if (special === 'order') {
        orderRect(rect);
      } else if (special === 'merge') {
        mergeAreaMode = false;
        const hits = d.areas.map((a, i) => ({ a, i })).filter(({ a }) => a.x < rect.x + rect.w && a.x + a.w > rect.x && a.y < rect.y + rect.h && a.y + a.h > rect.y).map(({ i }) => i);
        if (hits.length >= 2) mergeAreas(hits);
        else status.textContent = 'That selection contains fewer than two area boxes. Try a larger selection.';
      }
      renderAll(); return;
    }
    if (drag.mode === 'draw' && drag.a && (drag.a.w < SMALLEST || drag.a.h < SMALLEST)) { d.areas.pop(); sel = -1; }
    else if (sel >= 0 && d?.areas[sel] && (d.areas[sel].w < SMALLEST || d.areas[sel].h < SMALLEST)) Object.assign(d.areas[sel], drag.a);
    const finished = drag;
    drag = null;
    if (autoOrder && finished.mode === 'draw' && finished.a && finished.a.w >= SMALLEST && finished.a.h >= SMALLEST && !newTextArea && d.areas.includes(finished.a)) {
      d.areas.splice(0, d.areas.length, ...readingOrder(d.areas, rtlBook)); // (the box drawn takes its place by itself)
      sel = d.areas.indexOf(finished.a); sentenceMergeOrder = []; focusSelectionPending = true;
      status.textContent = `Box ${sel + 1} of ${d.areas.length}: it took its place in the reading order by itself. If that is wrong, use Reference, then click areas.`;
    }
    if (newTextArea && sel >= 0) { areaDrawing = false; newTextArea = false; editAreaText = true; }
    drawFrames();
    renderAll();
  };
  pic.addEventListener('pointerup', done);
  pic.addEventListener('pointercancel', done);
  node.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !e.target.closest('input, textarea, select, [contenteditable]')) {
      e.preventDefault(); // (Ctrl+Z: the Undo button, unless a text box is being typed in: it has its own undo)
      const undoButton = node.querySelector('button[aria-label="Undo the last layout edit"]');
      if (undoButton && !undoButton.disabled) undoButton.click();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && activeToolTab === 'audio' && !e.target.closest('select, input, textarea, [contenteditable]')) {
      e.preventDefault(); // (the Audio tab: the ▶ chosen is removed, never an area box)
      const b = chosen();
      if (b) void removeAudioButton(b);
      else status.textContent = 'Tap a ▶ on the page first, then press Delete to remove it.';
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0 && !e.target.closest('select, input, textarea')) {
      e.preventDefault();
      remove(sel);
    }
  });
  function applyBoxScope() {
    const targets = scopeTargets();
    if (!targets?.length) return false;
    if (targets.length < 2 || !copyBoxesToScope.checked) return true;
    if (!confirm(`Copy the box positions and reading order from page ${at} to ${targets.length} pages? This replaces page-specific box edits on those pages.`)) return false;
    const sourceAreas = structuredClone(mine().areas || []);
    for (const n of targets) { records.set(n, { areas: structuredClone(sourceAreas), custom: true, edited: true }); dirty.add(n); }
    return true;
  }
  save.addEventListener('click', async () => {
    msg.textContent = '';
    save.disabled = true;
    stopDictation();
    const finish = () => { applying = false; save.disabled = false; renderAll(); };
    try {
      if (!applyBoxScope()) { finish(); return; }
      if (built() && !dirty.size) { // (nothing changed: nothing is made again)
        status.textContent = `Page ${at} has no changes: there is nothing to apply.`;
        finish(); return;
      }
      // A finished book: only the pages with changes are made again (the pages of the Scope box too).
      const pages = built() ? applyPages() : null;
      if (onBeforeSave && await onBeforeSave(pages) === false) { finish(); return; }
      showApplying('Saving the layout…');
      const saved = await onSave(designs.map((d) => ({ pages: d.pages, example: d.example, areas: d.areas })),
        Object.fromEntries([...records].filter(([, r]) => r.custom).map(([n, r]) => [String(n), r.areas])),
        (message) => { status.textContent = message; save.disabled = true; showApplying(message); }, pages);
      if (saved !== false) {
        dirty.clear();
        history.length = 0; // (what was applied is in the book now)
        // The pages made again: their new sentences and numbers (in reading order) and picture are shown.
        for (const n of pages || [...loaded.keys()]) loaded.delete(n);
        sentenceMergeOrder = []; activeSentenceId = null;
      }
      finish();
      if (saved !== false && node.isConnected) {
        page.load(picture(at), fallbackPicture?.(at));
        const done = status.textContent;
        await readPage(at, false);
        if (node.isConnected) status.textContent = done;
      }
    } catch (err) {
      msg.textContent = err.message;
      finish();
      applyInfo.append(el('p', { class: 'form-msg', role: 'alert' }, err.message)); // (here, where the button is)
    }
  });
  show(at);
  return node;
}
