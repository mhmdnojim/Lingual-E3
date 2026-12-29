// Correction mode → Audio (a library book's, by its owner: web/library.py add_button, move_button,
// remove_button). The tab is the tool: the page's audio and video buttons are dragged to another place
// (one that covers the number) and taken away (one put in a wrong place: its ×, or chosen by a click and
// Delete). Each shows the name of its file above it; a click on one shows its file in the list. Under the tools, the
// book's recordings (the files uploaded) take the place of the sentences. Add a play button puts a new
// button in the middle of the page in sight; it waits for its recording: a click on one in the list, or
// a double click on the button (a panel: the recordings, or a file from this device). A click on a
// recording with no button waiting puts its button in the middle of the page at once. What is changed by
// hand stays when the buttons are placed again.
import { $, el, icon, toast } from './util.js';
import { openDialog, closeDialog } from './media.js';

const ACCEPT = 'audio/*,video/*,.mp3,.m4a,.wav,.ogg,.mp4,.webm';

const api = async (method, url, body) => {
  const r = await fetch(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `It did not work (${r.status}).`);
  return d;
};

/** Send one file (the body as it is): resolves when the server has it. */
const upload = (url, file) => fetch(url, { method: 'PUT', body: file }).then(async (r) => {
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `It could not be added (${r.status}).`);
  return d;
});

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const fileOf = (src) => decodeURIComponent(String(src || '').split('/').pop()); // (a button's address: …/migration-media/<file>)

/**
 * How well a recording answers a search (lower first): its name or number itself (5 → "5. 爸爸", not
 * "195. 公园"), then a word of its name that begins so, then the name has it somewhere; null: not at all.
 */
export function rank(it, q) {
  if (!q) return 0;
  const text = `${it.title} ${it.name}`.toLowerCase();
  if (!text.includes(q)) return null;
  const words = text.split(/[\s_\-—–,;:()[\]]+/u).map((w) => w.replace(/[.。、]+$/u, '')).filter(Boolean);
  if (words.includes(q) || it.title.toLowerCase() === q) return 0;
  if (words.some((w) => w.startsWith(q))) return 1;
  return 2;
}

/** The part of the screen where a node can be seen: its scrolling boxes, the window, not under the panel. */
function inSight(node) {
  const box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (let p = node.parentElement; p && p !== document.body; p = p.parentElement) {
    if (!/(auto|scroll|hidden)/.test(getComputedStyle(p).overflow)) continue;
    const r = p.getBoundingClientRect();
    Object.assign(box, { left: Math.max(box.left, r.left), top: Math.max(box.top, r.top), right: Math.min(box.right, r.right), bottom: Math.min(box.bottom, r.bottom) });
  }
  const panel = document.querySelector('.panel'); // (a phone's sheet covers the bottom of the page; the side panel its right)
  const r = panel?.getClientRects().length ? panel.getBoundingClientRect() : null; // (shown: also a fixed sheet)
  if (r && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top) {
    if (r.top > box.top + 40) box.bottom = Math.min(box.bottom, r.top);
    else if (r.left > box.left + 40) box.right = Math.min(box.right, r.left);
  }
  return box;
}

export class PlayButtons {
  constructor(editor) {
    this.editor = editor;
    this.app = editor.app;
    this.book = this.app.book;
    this.items = null; // the book's recordings (null: being fetched)
    this.error = '';
    this.note = ''; // (said for a moment: uploading…)
    this.pending = null; // {view, x, y, el, layer}: a new button waiting for its recording
    this.selected = null; // {view, src, title}: the button chosen on the page (a click): Delete takes it away
    this.lists = new Set(); // the lists of recordings shown (the panel's, the chooser's): drawn again when they change
    this.hooks = {
      moved: (view, a, x, y) => this.change(view, 'PUT', { src: a.src, from: [a.x, a.y], x, y }, 'Moved.'),
      removed: (view, a) => {
        if (!confirm(`Take the button of “${a.title}” away from this page? (The recording stays in the book.)`)) return;
        this.remove(view, a);
      },
      selected: (view, a) => this.select(view, a),
    };
    document.body.classList.add('pb-on');
    this.attach();
    this.load();
    this.resized = new ResizeObserver(() => this.fitList());
    const body = $('.tab-body[data-tab="text"]');
    if (body) this.resized.observe(body);
  }

  /** The views shown now (also after turning the page) let their buttons be changed. */
  attach() {
    for (const view of this.app.views) if (view.hsEdit !== this.hooks) view.editHotspots(this.hooks);
    if (this.pending && !this.app.views.includes(this.pending.view)) this.dropPending(); // (its page is not shown any more)
    if (this.selected && !this.app.views.includes(this.selected.view)) this.selected = null;
    this.paintSelected();
  }

  stop() {
    this.dropPending();
    this.resized.disconnect();
    this.app.views.forEach((v) => { v.stopMarking(); v.editHotspots(null); });
    document.body.classList.remove('pb-on');
    $('#pb-bar').hidden = true;
    $('#pb-bar').replaceChildren();
    this.panel = null;
    this.lists.clear();
  }

  /** Esc: the new button waiting for its recording is taken away, or the button chosen is not any more (true); else false. */
  escape() {
    if (this.pending) this.dropPending();
    else if (this.selected) { this.selected = null; this.paintSelected(); this.refreshLists(); } else return false;
    this.editor.render();
    return true;
  }

  // ---------- The button chosen on the page ----------

  /** A click on a button: chosen (Delete takes it away); its file shown in the list. */
  select(view, a) {
    this.selected = { view, src: a.src, title: a.title };
    this.paintSelected();
    this.refreshLists();
    this.editor.render();
    this.showInList(fileOf(a.src));
  }

  /** The button chosen is marked on its page (also after the page's buttons are drawn again). */
  paintSelected() {
    const sel = this.selected;
    for (const view of this.app.views) {
      for (const [a, b] of view.buttons || []) b.classList.toggle('hs-selected', !!sel && view === sel.view && a.src === sel.src);
    }
  }

  /** The file in the list of the panel: in sight (the search cleared if it hides it), and focused. */
  showInList(file) {
    const entry = this.panel?.list;
    if (!entry) return;
    let row = entry.row(file);
    if (!row && entry.find.value) { entry.find.value = ''; entry.draw(); row = entry.row(file); }
    if (!row) { toast('Its file is not in the list of this book’s recordings.'); return; }
    const list = row.parentElement;
    const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTo({ top: Math.max(0, top - list.clientHeight / 2 + row.offsetHeight / 2), behavior: 'smooth' });
    row.focus({ preventScroll: true });
  }

  /** Delete (or Backspace): the new button waiting, or the button chosen, taken away. */
  deleteKey() {
    if (this.pending) { this.dropPending(); this.editor.render(); return; }
    const sel = this.selected;
    const a = sel && (sel.view.page.a || []).find((x) => x.src === sel.src);
    if (!a) { toast('Click a play button on the page first; then Delete takes it away.'); return; }
    this.selected = null;
    this.remove(sel.view, a, `Taken away: “${a.title}”. Click it in the list to put it on the page again.`);
  }

  async remove(view, a, said = 'Taken away.') {
    if (this.selected?.src === a.src && this.selected.view === view) this.selected = null;
    await this.change(view, 'DELETE', `?src=${encodeURIComponent(a.src)}&x=${a.x}&y=${a.y}`, said);
    this.editor.render();
    this.load();
  }

  /** A button moved, taken away or put: the server keeps it; the page shows the buttons it has now. */
  async change(view, method, body, said) {
    const url = `/api/books/${this.book.id}/buttons/${view.page.n}`;
    try {
      const d = method === 'DELETE' ? await api(method, url + body) : await api(method, url, body);
      view.setHotspots(d.buttons);
      this.paintSelected();
      toast(said);
      return true;
    } catch (err) {
      toast(err.message);
      view.setHotspots(view.page.a || []); // (back where it was)
      this.paintSelected();
      return false;
    }
  }

  /** The book's recordings (those on no page first); pick: the one of this file. */
  async load(pick = null) {
    try {
      const d = await api('GET', `/api/books/${this.book.id}/tracks`);
      this.items = (d.items || []).sort((x, y) => Number(x.placed) - Number(y.placed) || x.title.localeCompare(y.title, undefined, { numeric: true }));
      this.error = '';
    } catch (err) {
      this.items ||= [];
      this.error = err.message;
    }
    this.refreshLists();
    return pick ? this.items.find((it) => it.file === pick) || null : null;
  }

  // ---------- The panel (under the tools at the top; the recordings in place of the sentences) ----------

  draw() {
    const bar = $('#pb-bar');
    bar.hidden = false;
    if (!this.panel || !bar.contains(this.panel.root)) this.panel = this.build(bar);
    const p = this.panel;
    p.add.setAttribute('aria-pressed', String(!!this.pending));
    p.status.textContent = this.note || (this.pending
      ? 'The new button (dashed) is in the middle of the page. Choose its recording in the list below, or double-click the button. Drag it where it goes. Delete or Esc takes it away.'
      : this.selected ? `Chosen: “${this.selected.title}” (its file is marked in the list). Drag it where it goes; Delete takes it away from the page.`
        : 'Or click a recording below: its button goes in the middle of the page. Click a button on the page to find its file; drag it where it goes; Delete (or its ×) takes it away.');
    p.status.classList.toggle('now', !!(this.pending || this.selected));
    requestAnimationFrame(() => this.fitList());
  }

  build(bar) {
    const add = el('button', { class: 'tbtn primary pb-add', type: 'button', title: 'A new play button in the middle of the page: then choose its recording',
      dataset: { role: 'pb-add' }, html: `${icon('plus')}Add a play button` });
    add.addEventListener('click', () => this.addPending());
    const fromDevice = el('button', { class: 'tbtn', type: 'button', title: 'Add recordings (audio or video) from this device to the book',
      dataset: { role: 'pb-upload' }, html: `${icon('folder')}Upload from this device…` });
    fromDevice.addEventListener('click', () => this.uploadFiles(false));
    const status = el('p', { class: 'edit-hint pb-status', 'aria-live': 'polite' });
    const list = this.listView((it) => this.pick(it));
    const root = el('div', { class: 'pb-panel' }, el('div', { class: 'form-buttons' }, add, fromDevice), status, list.root);
    bar.replaceChildren(root);
    return { root, add, status, list };
  }

  /** The list fills the panel down to its bottom (the sentences are not shown in this tab). */
  fitList() {
    const list = this.panel?.list.root.querySelector('.pb-list'), body = $('.tab-body[data-tab="text"]');
    if (!list?.isConnected || !body) return;
    const room = body.getBoundingClientRect().bottom - list.getBoundingClientRect().top - 12;
    list.style.maxHeight = `${Math.max(140, Math.floor(room))}px`;
  }

  /** A list of the book's recordings to choose one: onPick(item). */
  listView(onPick) {
    const find = el('input', { type: 'search', class: 'input', placeholder: 'Find (e.g. 4.01)', 'aria-label': 'Find a recording' });
    const list = el('div', { class: 'pb-list', role: 'listbox', 'aria-label': 'The recordings of this book' });
    const root = el('div', { class: 'pb-chooser' }, find, list);
    const draw = () => {
      if (this.items === null) { list.replaceChildren(el('p', { class: 'hint' }, 'Loading the recordings…')); return; }
      const q = find.value.trim().toLowerCase();
      const mine = this.selected ? fileOf(this.selected.src) : '';
      const shown = this.items.map((it, k) => ({ it, k, r: rank(it, q) })).filter((x) => x.r !== null)
        .sort((x, y) => x.r - y.r || x.k - y.k).map((x) => x.it); // (the name itself first; else as listed)
      list.replaceChildren(...(shown.length ? shown.slice(0, 300).map((it) => {
        const b = el('button', { type: 'button', class: `pb-item${it.placed ? '' : ' unplaced'}${it.file === mine ? ' selected' : ''}`, role: 'option',
          'aria-selected': String(it.file === mine), dataset: { file: it.file },
          title: this.pending ? `The new button plays “${it.title}”` : `Put the button of “${it.title}” in the middle of the page` },
        el('span', { class: 'pb-kind', html: icon(it.kind === 'video' ? 'video' : 'headphones') }),
        el('span', { class: 'pb-names' }, el('b', {}, it.title), ' ', el('small', {}, it.placed ? it.name : `${it.name} — on no page yet`)));
        b.addEventListener('click', () => onPick(it));
        return b;
      }) : [el('p', { class: 'hint' }, this.error || (this.items.length ? 'None is called so.' : 'This book has no recordings yet: Upload from this device…'))]));
    };
    find.addEventListener('input', draw);
    const entry = { root, draw, find, row: (file) => [...list.children].find((b) => b.dataset.file === file) || null };
    this.lists.add(entry);
    draw();
    return entry;
  }

  refreshLists() {
    for (const l of this.lists) {
      if (!l.root.isConnected && l !== this.panel?.list) { this.lists.delete(l); continue; }
      l.draw();
    }
  }

  // ---------- A new button, waiting for its recording ----------

  /** The middle of the part of a page in sight (the page most in sight), in page pixels. */
  middle() {
    let best = null, most = 0;
    for (const view of this.app.views) {
      const r = view.el.getBoundingClientRect(), box = inSight(view.el);
      const left = Math.max(r.left, box.left), right = Math.min(r.right, box.right), top = Math.max(r.top, box.top), bottom = Math.min(r.bottom, box.bottom);
      const area = Math.max(0, right - left) * Math.max(0, bottom - top);
      if (area <= most || !r.width || !r.height) continue;
      most = area;
      best = { view, x: Math.round((((left + right) / 2 - r.left) / r.width) * view.W), y: Math.round((((top + bottom) / 2 - r.top) / r.height) * view.H) };
    }
    return best;
  }

  addPending() {
    if (this.pending) { this.pending.el.focus(); return; }
    const spot = this.middle();
    if (!spot) { toast('Show a page of the book first.'); return; }
    const b = el('button', { type: 'button', class: 'hs hs-audio hs-pending', dataset: { role: 'pb-pending' },
      title: 'A new play button: double-click it (or click a recording in the list) to choose its recording. Drag it where it goes.',
      'aria-label': 'New play button: choose its recording', html: `${icon('headphones')}<span class="hs-q">?</span>` });
    const layer = el('div', { class: 'hotspots pb-pending-layer' }, b);
    this.pending = { ...spot, el: b, layer };
    this.position();
    spot.view.el.append(layer);
    this.dragPending(b);
    this.refreshLists();
    this.editor.render();
    b.focus({ preventScroll: true });
  }

  position() {
    const p = this.pending;
    if (!p) return;
    p.el.style.left = `${(p.x / p.view.W) * 100}%`;
    p.el.style.top = `${(p.y / p.view.H) * 100}%`;
  }

  dropPending() {
    this.pending?.layer.remove();
    this.pending = null;
    this.refreshLists();
  }

  /** The new button dragged where it goes; a double click (a tap on a touch screen) opens the chooser. */
  dragPending(b) {
    let lastTap = 0;
    b.addEventListener('pointerdown', (e) => {
      const p = this.pending;
      if (!p || e.button > 0) return;
      e.preventDefault();
      e.stopPropagation();
      const r = p.view.el.getBoundingClientRect(), kx = p.view.W / r.width, ky = p.view.H / r.height;
      const start = { x: e.clientX, y: e.clientY }, from = { x: p.x, y: p.y };
      let moved = false;
      b.setPointerCapture(e.pointerId);
      const move = (ev) => {
        if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return;
        moved = true;
        b.classList.add('dragging');
        p.x = Math.round(clamp(from.x + (ev.clientX - start.x) * kx, 0, p.view.W));
        p.y = Math.round(clamp(from.y + (ev.clientY - start.y) * ky, 0, p.view.H));
        this.position();
      };
      const up = (ev) => {
        b.removeEventListener('pointermove', move);
        b.removeEventListener('pointerup', up);
        b.removeEventListener('pointercancel', up);
        b.classList.remove('dragging');
        if (moved || ev.type === 'pointercancel') return;
        const now = performance.now();
        if (e.pointerType !== 'mouse' || now - lastTap < 450) { lastTap = 0; this.chooseFor(); } else lastTap = now;
      };
      b.addEventListener('pointermove', move);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
    });
    b.addEventListener('click', (e) => e.stopPropagation()); // (no sentence chosen under it)
    b.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); this.chooseFor(); });
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.chooseFor(); } });
  }

  /** The panel to choose the new button's recording: one of the book's, or a file from this device. */
  chooseFor() {
    if (!this.pending || document.querySelector('#media-dialog[open] .pb-dialog')) return; // (open already)
    const list = this.listView((it) => { closeDialog(); this.pick(it); });
    const fromDevice = el('button', { class: 'btn', type: 'button', dataset: { role: 'pb-upload-one' }, html: `${icon('folder')}Upload from this device…` });
    fromDevice.addEventListener('click', () => this.uploadFiles(true));
    openDialog('Choose its recording', el('div', { class: 'pb-dialog' },
      el('p', { class: 'hint' }, 'The new play button plays the recording you choose: one added to the book, or a file from this device.'),
      list.root, el('div', { class: 'form-buttons' }, fromDevice)));
    setTimeout(() => list.root.querySelector('input')?.focus(), 0);
  }

  /** A recording chosen: the button waiting gets it; with none waiting, its button in the middle of the page. */
  async pick(it) {
    if (!it) return;
    const spot = this.pending || this.middle();
    if (!spot) { toast('Show a page of the book first.'); return; }
    const { view, x, y } = spot;
    this.dropPending();
    this.editor.render();
    if (await this.change(view, 'POST', { file: it.file, x, y }, `The button of “${it.title}” is on the page. Drag it where it goes.`)) {
      it.placed = true;
      this.load();
    }
  }

  /** Files from this device added to the book's recordings; one, for the button waiting: it gets it. */
  uploadFiles(forPending) {
    const input = el('input', { type: 'file', accept: ACCEPT, multiple: !forPending, hidden: true });
    document.body.append(input);
    input.addEventListener('change', async () => {
      const files = [...input.files];
      input.remove();
      if (!files.length) return;
      let file = null;
      for (const [k, f] of files.entries()) {
        this.say(`Uploading ${f.name}${files.length > 1 ? ` (${k + 1} of ${files.length})` : ''}…`);
        try {
          file = (await upload(`/api/books/${this.book.id}/tracks?name=${encodeURIComponent(f.name)}`, f)).file;
        } catch (err) { this.say(''); toast(err.message); return; }
      }
      this.say('');
      const it = await this.load(file);
      if (this.pending && it && files.length === 1) {
        if (forPending) closeDialog();
        this.pick(it);
      } else {
        toast(files.length === 1 ? `Added: ${it?.title || files[0].name}. Click it in the list to put its button on the page.` : `${files.length} recordings added.`);
      }
    });
    input.addEventListener('cancel', () => input.remove());
    input.click();
  }

  say(text) {
    this.note = text;
    if (this.panel) this.draw();
  }
}
