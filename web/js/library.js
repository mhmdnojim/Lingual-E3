// Lingua Books: the library (the home screen), adding a book (a text, a PDF or photos of pages),
// a book's settings and sharing it with everyone, reports, accounts, and the admin page.
// Everything is kept by the server (web/library.py, web/accounts.py).
import { $, $$, deviceId, el, icon, store, toast } from './util.js';
import { openDialog as showDialog, closeDialog } from './media.js';
import { designEditor, framed } from './designs.js';
import { speechDialog } from './transcription.js';
import { speech } from './speech.js';
import { kept } from './keep.js';
import { requestAILayout } from './layout-ai.js';
import { processingCenter } from './processing.js';
import { usersAdmin } from './admin-users.js';
import { permissionsAdmin } from './admin-permissions.js';
import { Wizard, wizardPage, STEP } from './wizard.js';
import { giveBooksPanel, giveBooksLoad } from './give-books.js';
import { plansAdmin, plansDialog } from './plans.js';
import { servicesAdmin } from './admin-services.js';
import { statsAdmin } from './admin-stats.js';
import { mountGoogleButton } from './google-auth.js';

/** May its PDF be replaced by a better copy (a finished PDF book this user may change)? */
const canReplacePdf = (b) => !!b && b.kind === 'pdf' && b.status === 'ready' && !!b.canEdit && !b.disc;

/** The library's dialogs (adding a book, settings, names, accounts …) stay open when the page outside them is clicked. */
const openDialog = (title, body) => showDialog(title, body, null, { keep: true });

const KIND = { text: 'Text', pdf: 'PDF', images: 'Photos', disc: 'From the disc' };
// Adding a PDF or photos: the languages of the pages (ocr.LANGUAGES in web/ocr.py: the server says
// which ones OCR reads here), is there pinyin on Chinese pages, how the words of a sample page were found.
const LANGUAGES = [['en', 'English'], ['zh-Hans', 'Chinese (Simplified)'], ['zh-Hant', 'Chinese (Traditional)'], ['es', 'Spanish'],
  ['fr', 'French'], ['de', 'German'], ['ja', 'Japanese'], ['ko', 'Korean'], ['ar', 'Arabic'], ['ru', 'Russian'], ['bg', 'Bulgarian'],
  ['fa', 'Persian'], ['ur', 'Urdu'], ['id', 'Indonesian'], ['tk', 'Turkmen']];
/** The language of dictation (the browser's speech recognition) for a book's language. */
const DICTATION = { en: 'en-US', 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP', ko: 'ko-KR', ar: 'ar-SA',
  ru: 'ru-RU', bg: 'bg-BG', fa: 'fa-IR', ur: 'ur-PK', id: 'id-ID', tk: 'tk-TM' };
const PINYIN = [['none', 'No pinyin'], ['some', 'Some words or lines in pinyin'], ['lines', 'Pinyin over (or under) every line of characters']];
const HOW = { pdf: 'words from the PDF', hidden: 'a scan: the PDF’s hidden text (made by OCR)', scan: 'a scan: read with OCR', broken: 'the PDF’s text was broken: read with OCR',
  ocr: 'read with OCR', photo: 'read with OCR' };

async function api(method, url, body) {
  const r = await fetch(url, {
    method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  if (!r) throw new Error('The app could not reach its server.');
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `Error ${r.status}`), { status: r.status, account: d.account });
  return d;
}

/**
 * A photo as the server takes it (JPEG, PNG or WebP): another kind this browser can show (an
 * iPhone's HEIC from the Files app, a BMP …) drawn into a JPEG, at most 4000 px (an iPhone draws
 * nothing bigger). One it cannot show goes as it is: the server says what to do.
 */
export async function serverPhoto(file) {
  if (!file || /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 4000 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = el('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.92));
    return jpeg ? new File([jpeg], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Send one file (the body as it is) with progress; resolves when the server has it. */
function upload(url, file, onProgress, headers = {}, signal = null) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    if (signal) { // (Stop: this file is not sent; those sent before stay)
      if (signal.aborted) { reject(new DOMException('Stopped', 'AbortError')); return; }
      signal.addEventListener('abort', () => x.abort(), { once: true });
      x.onabort = () => reject(new DOMException('Stopped', 'AbortError'));
    }
    for (const [key, value] of Object.entries(headers)) x.setRequestHeader(key, String(value));
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      let d = {};
      try { d = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300) resolve(d);
      else reject(Object.assign(new Error(d.error || `Upload failed (${x.status}).`), { invalidSource: d.invalidSource }));
    };
    x.onerror = () => reject(new Error('The upload was cut off. Check the connection and try again.'));
    x.send(file);
  });
}

const UPLOAD_CHUNK = 2 * 1024 * 1024;

// Hash the ordered chunk hashes so even large scans need only one chunk in memory.
async function fingerprint(file) {
  const hashes = [];
  for (let start = 0; start < file.size; start += UPLOAD_CHUNK) {
    const bytes = await file.slice(start, start + UPLOAD_CHUNK).arrayBuffer();
    hashes.push(...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  }
  const key = await crypto.subtle.digest('SHA-256', new Uint8Array(hashes));
  return [...new Uint8Array(key)].map((n) => n.toString(16).padStart(2, '0')).join('');
}

async function sendChunks(url, file, key, progress, saved) {
  let offset = saved?.done || 0;
  if (saved?.state === 'paused') throw new Error('An administrator paused this transfer.');
  progress(offset / file.size);
  while (offset < file.size) {
    const chunk = file.slice(offset, offset + UPLOAD_CHUNK);
    const result = await upload(url, chunk, (f) => progress((offset + chunk.size * f) / file.size),
      { 'X-Upload-Key': key, 'X-Upload-Offset': offset, 'X-Upload-Size': file.size });
    if (result.done !== offset + chunk.size) throw new Error('The server did not confirm this part. Please retry.');
    offset = result.done;
  }
}

/**
 * What is wrong with the size of the files of a new book, or '' (limits: of this user, from
 * /api/me: an admin's PDF can be bigger). Photos the server takes as they are (JPEG, PNG, WebP);
 * others are made into a smaller JPEG first (serverPhoto).
 */
function tooBig(kind, files, limits = {}) {
  const mb = (f) => (f.size / 2 ** 20).toFixed(f.size < 10 * 2 ** 20 ? 1 : 0);
  if (kind === 'pdf' && files[0].size > (limits.pdf_mb || 60) * 2 ** 20) {
    return `This PDF is ${mb(files[0])} MB: at most ${limits.pdf_mb || 60} MB can be added. Make the PDF smaller `
      + '(for example “Reduce file size” in a PDF program), or split it into parts and add each as a book.';
  }
  if (kind === 'word' && files[0].size > (limits.pdf_mb || 60) * 2 ** 20) {
    return `This Word file is ${mb(files[0])} MB: at most ${limits.pdf_mb || 60} MB can be added. Make its pictures smaller `
      + '(in Word: File → Compress Pictures), or split it into parts and add each as a book.';
  }
  const photo = kind === 'images' && files.find((f) => /^image\/(jpeg|png|webp)$/.test(f.type) && f.size > (limits.image_mb || 15) * 2 ** 20);
  return photo ? `The photo “${photo.name}” is ${mb(photo)} MB: at most ${limits.image_mb || 15} MB each. Take it again smaller, or make it smaller.` : '';
}

/** The next step of adding a book in the dialog (opened if it was closed), without closing it in between. */
function step(title, node) {
  if (!$('#md-body').closest('dialog').open) { openDialog(title, node); return; }
  $('#md-title').textContent = title;
  $('#md-body').replaceChildren(node);
}

const when = (t) => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
/** Pages named in a sentence: "Page 4", "Pages 1, 5 and 9", "Pages 1, 2, 3 … (12 pages)". */
const pagesSaid = (list) => (list.length === 1 ? `Page ${list[0]}`
  : list.length <= 6 ? `Pages ${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : `Pages ${list.slice(0, 3).join(', ')} … (${list.length} pages)`);

// ---------------------------------------------------------------- Branches: folders in folders (admins make them)

const naturally = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); // Level 2 before Level 10
const DRAG = 'application/x-lingua-item'; // (what is dragged is a branch or book of the library, not a file from elsewhere)
/** The phone's layout (js/device.js: automatic or chosen): the tree comes over the books, when asked. */
const isPhone = () => (window.linguaDevice ? window.linguaDevice.isPhone() : matchMedia('(max-width: 700px)').matches);

/** 1234567 -> '1.2 MB' (the size of the file a book was made from: tells apart books with the same name). */
function fileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return mb < 1024 ? `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

/** The address of a branch of the library: #/@/<main branch>/<sub-branch>/…, or #/ (the top). */
const folderHash = (path) => (path.length ? `#/@/${path.map(encodeURIComponent).join('/')}` : '#/');

function folderOfHash() {
  const m = location.hash.match(/^#\/@\/(.+)$/);
  try { return m ? m[1].split('/').filter(Boolean).map(decodeURIComponent) : []; } catch { return []; }
}

/**
 * The branches (from the server: [{id, parent, name, empty}]) with these books in them: the top,
 * {id: null, path: [], folders: [{id, name, path, up, folders, books, empty}], books, byId}. A book
 * of a branch there is not (any more) is at the top.
 */
function bookTree(books, branches) {
  const root = { id: null, name: '', path: [], up: null, folders: [], books: [] };
  const byId = new Map(branches.map((b) => [b.id, { ...b, folders: [], books: [] }]));
  for (const n of [...byId.values()].sort((a, b) => naturally(a.name, b.name))) {
    n.up = byId.get(n.parent) || root;
    n.up.folders.push(n);
  }
  const walk = (node) => node.folders.forEach((f) => { f.path = [...node.path, f.name]; walk(f); });
  walk(root);
  for (const b of books) {
    const n = byId.get(b.branch);
    (n?.path ? n : root).books.push(b);
  }
  return Object.assign(root, { byId });
}

/** Every book of a branch, also those in its branches. */
const booksIn = (node) => [...node.folders.flatMap(booksIn), ...node.books];

/** The books whose covers show a branch: the first of each branch in it (of one branch: its own), then its own. */
function coverBooks(node) {
  const subs = node.folders.map(coverBooks);
  return [...(subs.length === 1 ? subs[0] : subs.map((b) => b[0])), ...node.books].filter(Boolean);
}

/** Only the branches with books (admin: also those with nothing in them yet, to fill them). */
function prune(node, admin) {
  const fresh = (n) => n.empty && n.folders.every(fresh); // (no book or level in it, in any tab)
  const keep = (n) => booksIn(n).length > 0 || (admin && fresh(n));
  const cut = (n) => { n.folders = n.folders.filter(keep); n.folders.forEach(cut); };
  cut(node);
  return node;
}

/** Every branch, from the top down (each followed by those in it); not: a branch left out, with those in it. */
function allBranches(root, not = null) {
  const out = [];
  const walk = (n) => n.folders.forEach((f) => { if (f.id !== not) { out.push(f); walk(f); } });
  walk(root);
  return out;
}

/** A book's title without the names of the branches it is shown in ("Level 1 Student Book" in Level 1: "Student Book"). */
function shortTitle(title, path) {
  let t = title;
  for (const name of [...path].reverse()) if (t.startsWith(`${name} `) && t.length > name.length + 1) t = t.slice(name.length + 1);
  return t;
}

export class Library {
  constructor(app) {
    this.app = app;
    this.scope = store.get('libScope', '');
    this.folders = store.get('libFolders', {}); // the branch open last, in each tab: [main branch, sub-branch, …]
    this.branchList = null; // the branches of the library (from the server)
    this.clip = null; // what was cut or copied, to paste: {item, cut}
    this.cardItems = new WeakMap(); // card (or branch of the tree) -> its branch or book (the keys act on the one with the focus)
    const open = store.get('libTreeOpen', null);
    this.treeOpen = open && new Set(open); // the branches open in the tree (null: the main branches, the first time)
    this.treeWanted = store.get('libTree', true); // the tree on the left (wide screens; on a phone it comes when asked)
    this.treeW = store.get('libTreeW', 270);
    this.drag = null; // the branch or book being dragged
    this.query = '';
    this.gen = 0;
    this.shownOnce = new Set(); // the tabs shown since the app was opened (the first time: the books kept on this device, at once)
    this.bind();
  }

  get me() { return this.app.me; }
  get user() { return this.me.user; }
  get onWebsite() { return this.me.mode === 'public'; }

  bind() {
    $$('#library [role=tab]').forEach((t) => t.addEventListener('click', () => this.setScope(t.dataset.scope)));
    let timer;
    $('#lib-q').addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { this.query = $('#lib-q').value.trim(); this.render(); }, 250);
    });
    $('#lib-add').addEventListener('click', () => this.addDialog());
    document.addEventListener('keydown', (e) => this.keys(e));
    $('#lib-tree-btn').addEventListener('click', () => this.toggleTree());
    $('#lib-tree').addEventListener('keydown', (e) => this.treeKeys(e));
    $('#lib-main').addEventListener('click', (e) => { // (the shade over the books, on a phone)
      if (e.target === e.currentTarget && isPhone()) this.toggleTree(false);
    });
    window.linguaDevice?.onChange(() => this.treeState());
    this.treeState();
    this.bindSplit();
    $('#lib-translator').addEventListener('click', async () => {
      try {
        const { Translator } = await import('./translator.js');
        this.translator ??= new Translator();
        await this.translator.open();
      } catch (err) { toast(`Could not open the translator: ${err.message}`); }
    });
    $('#lib-migrate').addEventListener('click', async () => {
      if (!this.user) { this.accountDialog('signup', 'Log in to import an old app into your library.'); return; }
      try {
        const { MigrationAssistant } = await import('./migration.js');
        this.migration ??= new MigrationAssistant(this.app, this);
        this.migration.open();
      } catch (err) { toast(`Could not open the importer: ${err.message}`); }
    });
    $('#brand').addEventListener('click', () => this.app.goHome());
    $('#book-title').addEventListener('click', () => this.app.goHome(true));
  }

  // ---------------------------------------------------------------- The home screen

  get isOpen() { return !$('#library').hidden; }

  open() {
    this.app.reader.stop();
    this.app.audio.pause();
    if (!$('#drawer').hidden) this.app.setDrawer(false); // (the page list belongs to a book)
    document.body.classList.add('lib-open');
    $('#library').hidden = false;
    document.title = 'Lingua Books';
    this.render();
  }

  close() {
    document.body.classList.remove('lib-open');
    $('#library').hidden = true;
    $('#library').classList.remove('tree-sheet');
    clearTimeout(this.poll);
  }

  setScope(scope) {
    this.scope = scope;
    store.set('libScope', scope);
    history.replaceState(null, '', folderHash(this.folders[scope] || [])); // (in the folder it was in)
    this.render();
  }

  /** The address of the library in the folder it was in last. */
  homeHash() { return folderHash(this.folders[this.scope] || []); }

  openFolder(path) {
    const hash = folderHash(path);
    if (location.hash !== hash) history.pushState(null, '', hash); // (Back: the folder before)
    this.render();
  }

  scopes() {
    // (a student's computer: the website's books to download, no public library, no disc)
    const out = this.me.student ? [['mine', 'My books'], ['site', 'Website']] : [['public', 'Public library'], ['mine', 'My books']];
    if (this.me.disc) out.push(['local', 'On this computer']);
    if (this.user?.admin && this.onWebsite) out.push(['admin', 'Admin']);
    return out;
  }

  async render() {
    const gen = ++this.gen;
    this.closeMenu();
    clearTimeout(this.poll);
    const scopes = this.scopes();
    if (!scopes.some(([s]) => s === this.scope)) this.scope = this.me.student ? (this.user ? 'mine' : 'site') : this.me.disc ? 'local' : this.user && this.onWebsite ? 'mine' : 'public';
    $$('#library [role=tab]').forEach((t) => {
      t.hidden = !scopes.some(([s]) => s === t.dataset.scope);
      t.setAttribute('aria-selected', String(t.dataset.scope === this.scope));
    });
    this.renderAccount();
    const body = $('#lib-body');
    if (this.scope === 'admin') { this.renderTree(null); this.renderAdmin(gen); return; }
    if (this.scope === 'site') { this.renderTree(null); this.renderSite(gen); return; }
    if (this.scope === 'mine' && !this.user) {
      this.renderTree(null);
      body.replaceChildren(el('div', { class: 'lib-empty' },
        el('h3', {}, 'Your own books'),
        el('p', {}, 'Make any text, PDF or photo of a page clickable, read aloud and translated. Log in or create a free account to add your books.'),
        el('div', { class: 'lib-actions' },
          el('button', { class: 'btn primary', onclick: () => this.accountDialog('signup') }, 'Create an account'),
          el('button', { class: 'btn', onclick: () => this.accountDialog('login') }, 'Log in'))));
      return;
    }
    const url = `/api/books?scope=${this.scope}&q=${encodeURIComponent(this.query)}`;
    const ask = Promise.all([api('GET', url), api('GET', '/api/branches')]);
    ask.catch(() => {}); // (told below)
    // The first time: the books kept on this device, at once; then the server's list, if it is another one.
    const first = !this.shownOnce.has(this.scope) && !this.query;
    this.shownOnce.add(this.scope);
    const before = first ? await Promise.all([kept.json(url), kept.json('/api/branches')]) : [];
    if (gen !== this.gen) return;
    const atOnce = before[0] && before[1] && !before[0].some((b) => b.status === 'working');
    if (atOnce) this.renderBooks(gen, ...before);
    let books, list;
    try {
      [books, list] = await ask;
    } catch (e) {
      if (atOnce && !e.status) return; // (no internet: the ones kept)
      if (gen === this.gen) body.replaceChildren(this.me.subscription?.required
        && (!this.user || !this.me.subscription.active)
        ? this.subscriptionEmptyState(e.message) : el('div', { class: 'lib-empty' }, e.message));
      return;
    }
    if (gen !== this.gen || (atOnce && JSON.stringify([books, list]) === JSON.stringify(before))) return;
    const top = body.scrollTop;
    this.renderBooks(gen, books, list);
    if (atOnce) body.scrollTop = top;
  }

  /** The books and branches of a tab drawn. */
  renderBooks(gen, books, list) {
    const body = $('#lib-body');
    this.branchList = list;
    const where = bookTree([], list).byId;
    this.pathOf = (b) => where.get(b.branch)?.path || []; // (the names of a book's branch, from the top)
    const q = this.query.toLowerCase();
    if (q && this.scope === 'local') { // (the server finds the others)
      books = books.filter((b) => [b.title, b.author, ...this.pathOf(b)].join(' ').toLowerCase().includes(q));
    }
    this.books = books;
    const admin = !!this.user?.admin;
    const root = prune(bookTree(books, list), admin && !q);
    const keep = q && this.treeScope === this.scope; // (searching: the tree as it was, to go back to a branch)
    if (!books.length && (q || !admin)) { // (admins: the branches all the same, to make and fill them)
      body.replaceChildren(this.emptyState());
      if (!keep) this.renderTree(null);
      return;
    }
    // What was found: every book, wherever it is; else the folder of the address.
    body.replaceChildren(...(q ? [el('div', { class: 'lib-grid' }, ...books.map((b) => this.card(b, [])))] : this.folderView(root)));
    if (!keep) this.renderTree(root);
    // Books whose pages are being made: look again in a moment. Keep an open item menu
    // stable while polling; render() rebuilds the cards and would otherwise dismiss it.
    if (books.some((b) => b.status === 'working')) {
      const poll = () => {
        if (!this.isOpen || gen !== this.gen) return;
        if (this.menu) { this.poll = setTimeout(poll, 1000); return; }
        this.render();
      };
      this.poll = setTimeout(poll, 2500);
    }
  }

  emptyState() {
    if (this.query) return el('div', { class: 'lib-empty' }, `No book matches “${this.query}”.`);
    if (this.me.subscription?.required && !this.me.subscription.active && !this.user?.admin)
      return this.subscriptionEmptyState();
    if (this.scope === 'public') {
      return el('div', { class: 'lib-empty' }, el('h3', {}, 'No public books yet'),
        el('p', {}, 'Books that people share with everyone appear here.'),
        this.user ? el('button', { class: 'btn primary', onclick: () => this.addDialog() }, 'Add the first one') : null);
    }
    return el('div', { class: 'lib-empty' }, el('h3', {}, 'No books yet'),
      el('p', {}, 'Add a text, a PDF, or photos of book pages. Every sentence becomes clickable: hear it, translate it, repeat it.'),
      el('button', { class: 'btn primary', html: `${icon('plus')}Add a book`, onclick: () => this.addDialog() }));
  }

  /** The plans offered, with "I paid" and the way to an access code (js/plans.js). */
  plansDialog() {
    if (!this.user) { this.accountDialog('signup', 'Create an account or log in first, then choose a plan.'); return; }
    plansDialog({ openDialog, closeDialog, redeem: () => this.redeemDialog(),
      changed: () => { if (!this.me.subscription?.active) this.refreshMe(); } });
  }

  subscriptionEmptyState(message = '') {
    return el('div', { class: 'lib-empty' },
      el('h3', {}, 'A plan is needed'),
      el('p', {}, this.user ? 'Your free days are over, or you have no plan yet. Choose a plan, or enter an access code from the admin.'
        : message || 'Create an account or log in, then choose a plan or enter an access code.'),
      this.user
        ? el('div', { class: 'lib-actions' },
          el('button', { class: 'btn primary', onclick: () => this.plansDialog() }, 'See the plans'),
          el('button', { class: 'btn', onclick: () => this.redeemDialog() }, 'Redeem access code'))
        : el('div', { class: 'lib-actions' },
          el('button', { class: 'btn primary', onclick: () => this.accountDialog('signup') }, 'Create an account'),
          el('button', { class: 'btn', onclick: () => this.accountDialog('login') }, 'Log in')));
  }

  /** The branch of the address (or the nearest there is) in the tree: its branches, then its own books; and the way back up. */
  folderView(root) {
    const admin = !!this.user?.admin;
    let node = root;
    for (const name of folderOfHash()) {
      const next = node.folders.find((f) => f.name === name);
      if (!next) break;
      node = next;
    }
    if (location.hash !== folderHash(node.path)) history.replaceState(null, '', folderHash(node.path));
    this.folders[this.scope] = node.path;
    store.set('libFolders', this.folders);
    this.here = node; // (a book added now is put in it)
    const items = [...node.folders.map((f) => this.folderCard(f, admin)), ...node.books.map((b) => this.card(b, node.path))];
    return [...(node.path.length || admin || this.clip ? [this.crumbs(node, admin)] : []),
      items.length ? el('div', { class: 'lib-grid' }, ...items) : node.id === null ? this.emptyState()
        : el('div', { class: 'lib-empty' }, el('h3', {}, 'Nothing in this branch yet'),
          el('p', {}, 'Paste books or branches here (cut or copy them first: ⋮ on a book or branch), add a book, or make a sub-branch.'))];
  }

  /** A branch: the covers of its first books (of each branch in it), and how much is in it. */
  folderCard(f, admin) {
    const books = booksIn(f);
    const covers = [...new Set(coverBooks(f).filter((b) => b.status === 'ready' && b.cover).map((b) => b.cover))].slice(0, 3);
    const n = f.folders.length;
    const meta = [n ? `${n} branch${n === 1 ? '' : 'es'}` : '', books.length ? `${books.length} book${books.length === 1 ? '' : 's'}` : '']
      .filter(Boolean).join(' · ') || 'Empty';
    const open = () => this.openFolder(f.path);
    const card = this.manageable(el('article', { class: 'book-card folder-card', dataset: { folder: f.name, branch: f.id } },
      el('button', { class: `bc-cover folder-cover n${covers.length}`, 'aria-label': `Open the branch ${f.name}`, onclick: open },
        ...covers.map((src) => el('img', { src, alt: '', loading: 'lazy', draggable: 'false' })),
        el('span', { class: 'fc-mark', html: icon('folder') })),
      el('div', { class: 'bc-body' },
        el('h3', {}, el('button', { class: 'bc-title', onclick: open }, f.name)),
        el('p', { class: 'bc-meta' }, meta))), this.branchItem(f));
    this.dropTarget(card, f);
    return card;
  }

  /** Where the branch is: the tab (the top), the branches it is in; each a way back (and a place to drop things). Admins: make a branch here, change this one. */
  crumbs(node, admin) {
    const { path } = node;
    const chain = [];
    for (let n = node; n; n = n.up) chain.unshift(n); // (the top, the branches it is in, and it)
    const parts = chain.flatMap((n, i) => {
      const name = i ? n.name : this.tabName();
      if (i === chain.length - 1) return [i ? el('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '›') : null, el('span', { class: 'crumb here', 'aria-current': 'page' }, name)];
      const crumb = el('button', { class: 'crumb', onclick: () => this.openFolder(n.path) }, name);
      this.dropTarget(crumb, n);
      return [i ? el('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '›') : null, crumb];
    });
    return el('nav', { class: 'lib-crumbs', 'aria-label': 'Branches' },
      path.length ? el('button', { class: 'icon-btn small', title: 'Up one branch', 'aria-label': 'Up one branch', html: icon('left'),
        onclick: () => this.openFolder(path.slice(0, -1)) }) : null,
      ...parts,
      el('span', { class: 'crumb-tools' },
        this.clip ? el('span', { class: 'clip' },
          el('button', { class: 'btn small', html: icon('paste'), title: 'Put it in this branch (Ctrl+V)', onclick: () => this.paste() },
            `Paste “${this.clip.item.name.length > 28 ? `${this.clip.item.name.slice(0, 27)}…` : this.clip.item.name}”`),
          el('button', { class: 'icon-btn small', title: 'Forget what was cut or copied', 'aria-label': 'Forget what was cut or copied', html: icon('x'),
            onclick: () => { this.clip = null; this.render(); } })) : null,
        admin ? el('button', { class: 'btn small', html: `${icon('plus')}${path.length ? 'New sub-branch' : 'New main branch'}`,
          onclick: () => this.branchDialog(node) }) : null,
        admin && node.id !== null ? el('button', { class: 'btn small', html: icon('more'), 'aria-haspopup': 'menu',
          onclick: (e) => this.menuAt(e.currentTarget, this.branchItem(node)) }, 'This branch') : null));
  }

  /** A book. here: the branches it is shown in (its name without them; the others it is in, under it). */
  card(b, here = []) {
    const badges = [];
    if (b.kind) badges.push(el('span', { class: 'badge' }, KIND[b.kind] || b.kind));
    if (!b.disc && b.mine) badges.push(el('span', { class: `badge ${b.visibility}` }, b.visibility === 'public' ? 'Public' : 'Private'));
    if (b.hidden) badges.push(el('span', { class: 'badge warn' }, 'Hidden by an admin'));
    if (b.licenseName && b.visibility === 'public') badges.push(el('span', { class: 'badge' }, b.licenseName));
    if (b.link) badges.push(el('span', { class: 'badge', title: 'The same book as in its other branch: corrections and audio are shared' }, 'Copy'));
    let cover;
    if (b.status === 'ready' && b.cover) cover = el('img', { src: b.cover, alt: '', loading: 'lazy', draggable: 'false' }); // (dragged: the card)
    else if (b.status === 'working') cover = el('div', { class: 'cover-note' }, el('span', { class: 'spinner' }), b.job?.stage || 'Making the pages…');
    else if (b.status === 'error') cover = el('div', { class: 'cover-note err' }, b.error || 'Something went wrong.');
    else cover = el('div', { class: 'cover-note' }, b.sample ? 'Not finished: check its sample' : 'Not finished');
    const author = b.disc && here.length ? '' : b.author; // (the disc's name: what its branches say)
    const meta = [author, b.pageCount ? `${b.pageCount} page${b.pageCount === 1 ? '' : 's'}` : '', fileSize(b.size), !b.mine && b.owner && !b.disc ? `shared by ${b.owner}` : '']
      .filter(Boolean).join(' · ');
    const title = shortTitle(b.title, here);
    const full = this.pathOf?.(b) || [];
    let where = full.filter((name) => !here.includes(name) && !title.includes(name)).join(' › ');
    // (a book in no branch: say so, and in which tab, else two books at the top look as if they were nowhere)
    if (!where && !full.length && !here.length) where = `Top of ${this.scopes().find(([k]) => k === this.scope)?.[1] || 'the library'} (no branch)`;
    const item = this.bookItem(b);
    return this.manageable(el('article', { class: 'book-card', dataset: { id: b.id, ...(b.link ? { link: b.link } : {}) } },
      el('button', { class: 'bc-cover', 'aria-label': `Open ${b.title}`, onclick: () => this.openBook(b) }, cover),
      el('div', { class: 'bc-body' },
        el('h3', {}, el('button', { class: 'bc-title', onclick: () => this.openBook(b) }, title)),
        where ? el('button', { class: 'bc-where', type: 'button', html: icon('folder'), title: `Open this branch: ${full.join(' › ') || 'the top'}`,
          onclick: () => this.openFolder(full) }, el('span', {}, where)) : null,
        this.mayManage(item) ? el('button', { class: 'link-btn bc-move', type: 'button', title: 'Put this book in another branch (also in the ⋮ menu)',
          onclick: () => this.moveDialog(item) }, 'Move to…') : null,
        meta ? el('p', { class: 'bc-meta' }, meta) : null,
        el('p', { class: 'bc-badges' }, ...badges))), item);
  }

  // ---------------------------------------------------------------- The tree of branches (on the left)

  tabName() { return this.scopes().find(([s]) => s === this.scope)?.[1] || 'All books'; }

  /**
   * The branches as a tree on the left, like the folders of a file manager: a branch clicked is
   * opened (on the right, what is in it) and unfolded in the tree (or folded, if it was unfolded),
   * › only unfolds or folds it, a right-click gives its menu, and books or branches dragged onto it
   * go into it. The open branch is marked, and the branches it is in are unfolded. root: the tree
   * of the books shown (null: no tree).
   */
  renderTree(root) {
    const tree = $('#lib-tree');
    this.root = root;
    const show = !!root && (root.folders.length > 0 || !!this.user?.admin);
    tree.hidden = $('#lib-tree-btn').hidden = !show;
    this.treeScope = show ? this.scope : null;
    if (!show) { tree.replaceChildren(); return; }
    const here = this.here?.id ?? null;
    this.treeOpen ??= new Set(root.folders.map((f) => f.id)); // (the first time: the main branches open)
    const moved = this.treeAt !== here;
    if (moved) { // (another branch open: it and the branches it is in open in the tree)
      this.treeAt = here;
      for (let n = root.byId.get(here); n?.id != null; n = n.up) if (n.id !== this.treeClicked) this.treeOpen.add(n.id);
      store.set('libTreeOpen', [...this.treeOpen]);
    }
    this.treeClicked = null;
    const was = tree.contains(document.activeElement) ? document.activeElement.closest('[role=treeitem]')?.dataset.branch : undefined;
    const top = tree.scrollTop;
    const item = (n, level) => {
      const kids = n.folders, name = n.id === null ? this.tabName() : n.name, books = booksIn(n).length;
      const li = el('li', { role: 'treeitem', 'aria-level': level, 'aria-selected': String(n.id === here), tabindex: n.id === here ? 0 : -1,
        'aria-expanded': kids.length ? String(n.id === null || this.treeOpen.has(n.id)) : null,
        'aria-label': books ? `${name}, ${books} book${books === 1 ? '' : 's'}` : name, dataset: { branch: n.id ?? '' } });
      const twisty = kids.length && n.id !== null; // (the top is always open)
      const row = el('div', { class: 'tree-row', style: `--depth: ${level - 1}`, title: n.id === null ? name : n.path.join(' › '), onclick: () => this.treeGo(n, li) },
        el('span', { class: 'tree-twisty', html: twisty ? icon('right') : '',
          onclick: twisty ? (e) => { e.stopPropagation(); this.treeExpand(li, li.getAttribute('aria-expanded') !== 'true'); } : null }),
        el('span', { class: 'tree-icon', html: icon(n.id === null ? 'books' : 'folder') }),
        el('span', { class: 'tree-name' }, name),
        books ? el('span', { class: 'tree-n', 'aria-hidden': 'true' }, books) : null);
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.treeFocus(li);
        this.menuFrom = li;
        this.openMenu(this.treeMenu(n), e.clientX, e.clientY);
      });
      if (n.id !== null) {
        const it = this.branchItem(n);
        this.cardItems.set(li, it); // (F2, Ctrl+X, Ctrl+C on it)
        if (this.mayManage(it)) this.draggable(row, it);
        if (this.clip?.cut && this.same(this.clip.item, it)) row.classList.add('is-cut');
      }
      this.dropTarget(row, n, li);
      li.append(row);
      if (kids.length) li.append(el('ul', { role: 'group' }, ...kids.map((k) => item(k, level + 1))));
      return li;
    };
    tree.replaceChildren(el('ul', { role: 'tree', 'aria-label': 'Branches' }, item(root, 1)));
    tree.scrollTop = top;
    const at = tree.querySelector('[role=treeitem][tabindex="0"]') || tree.querySelector('[role=treeitem]');
    at.tabIndex = 0;
    if (moved) at.firstChild.scrollIntoView({ block: 'nearest' });
    if (was !== undefined) {
      const again = tree.querySelector(`[role=treeitem][data-branch="${was}"]`);
      if (again && again !== at) { at.tabIndex = -1; again.tabIndex = 0; }
      (again || at).focus();
    }
  }

  /** The branch of a place in the tree (the top: the root). */
  treeNode(li) { return li.dataset.branch ? this.root?.byId.get(Number(li.dataset.branch)) : this.root; }

  /**
   * A branch chosen in the tree: open it (searching: the search ends). Clicked (li): also unfolded in
   * the tree, or folded if it was unfolded. On a phone the tree goes away (unfolded or folded: it stays).
   */
  treeGo(n, li = null) {
    const unfolds = !!li && n.id !== null && n.folders.length > 0;
    if (unfolds) this.treeExpand(li, li.getAttribute('aria-expanded') !== 'true');
    if (isPhone() && !unfolds) this.toggleTree(false);
    if (n.id === (this.here?.id ?? null) && !this.query) return; // (open already)
    if (this.query) { this.query = ''; $('#lib-q').value = ''; }
    if (unfolds) this.treeClicked = n.id; // (folded or not as it was clicked, not unfolded because it is open)
    this.openFolder(n.path);
  }

  /** The menu of a branch in the tree: the one of its card (who may change it), else open it, paste into it. */
  treeMenu(n) {
    if (n.id !== null && this.mayManage(this.branchItem(n))) return this.menuFor(this.branchItem(n));
    return [['Open', n.id === null ? 'books' : 'folder', () => this.treeGo(n)],
      this.clip ? ['Paste here', 'paste', () => this.paste(n), 'Ctrl+V'] : null,
      n.id === null && this.user?.admin ? ['New main branch…', 'plus', () => this.branchDialog(null)] : null].filter(Boolean);
  }

  /** The keys of a tree: ↑ ↓ Home End to go, → to open (then into it), ← to close (then up), Enter to show it; Esc (phone) closes. */
  treeKeys(e) {
    const li = e.target.closest('[role=treeitem]');
    if (!li || e.ctrlKey || e.metaKey || e.altKey) return;
    const shown = [...$('#lib-tree').querySelectorAll('[role=treeitem]')].filter((x) => !x.parentElement.closest('[aria-expanded="false"]'));
    const i = shown.indexOf(li), open = li.getAttribute('aria-expanded');
    const go = (x) => { e.preventDefault(); if (x) this.treeFocus(x); };
    if (e.key === 'ArrowDown') go(shown[i + 1]);
    else if (e.key === 'ArrowUp') go(shown[i - 1]);
    else if (e.key === 'Home') go(shown[0]);
    else if (e.key === 'End') go(shown.at(-1));
    else if (e.key === 'ArrowRight') { if (open === 'false') { e.preventDefault(); this.treeExpand(li, true); } else go(open === 'true' ? shown[i + 1] : null); }
    else if (e.key === 'ArrowLeft') {
      if (open === 'true' && li.dataset.branch) { e.preventDefault(); this.treeExpand(li, false); } else go(li.parentElement.closest('[role=treeitem]'));
    } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.treeGo(this.treeNode(li)); }
    else if (e.key === 'Escape' && $('#library').classList.contains('tree-sheet')) { this.toggleTree(false); $('#lib-tree-btn').focus(); }
  }

  treeFocus(li) {
    $$('#lib-tree [role=treeitem][tabindex="0"]').forEach((x) => { x.tabIndex = -1; });
    li.tabIndex = 0;
    li.focus();
  }

  /** Open or close a branch in the tree (it stays so, also the next time). */
  treeExpand(li, open) {
    li.setAttribute('aria-expanded', String(open));
    const id = Number(li.dataset.branch);
    if (open) this.treeOpen.add(id); else this.treeOpen.delete(id);
    store.set('libTreeOpen', [...this.treeOpen]);
  }

  treeShown() { return isPhone() ? $('#library').classList.contains('tree-sheet') : this.treeWanted; }

  /** The tree shown or not (the button next to the tabs): on a wide screen it stays so; on a phone it comes over the books. */
  toggleTree(show = !this.treeShown()) {
    if (isPhone()) $('#library').classList.toggle('tree-sheet', show);
    else { this.treeWanted = show; store.set('libTree', show); }
    this.treeState();
    if (show && isPhone()) $('#lib-tree [role=treeitem][tabindex="0"]')?.focus();
  }

  treeState() {
    const show = this.treeShown();
    $('#library').classList.toggle('tree-closed', !this.treeWanted);
    const button = $('#lib-tree-btn');
    button.setAttribute('aria-expanded', String(show));
    button.title = show ? 'Hide the tree of branches' : 'Show the branches as a tree';
  }

  /** The line between the tree and the books: dragged (or ← →), the tree wider or narrower. */
  bindSplit() {
    const split = $('#lib-split');
    const width = (w) => {
      this.treeW = Math.round(Math.max(180, Math.min(520, w)));
      $('#library').style.setProperty('--tree-w', `${this.treeW}px`);
      split.setAttribute('aria-valuenow', this.treeW);
    };
    width(this.treeW);
    split.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const x0 = e.clientX, w0 = this.treeW, stop = new AbortController();
      split.setPointerCapture(e.pointerId);
      split.classList.add('dragging');
      const done = () => { stop.abort(); split.classList.remove('dragging'); store.set('libTreeW', this.treeW); };
      split.addEventListener('pointermove', (ev) => width(w0 + ev.clientX - x0), { signal: stop.signal });
      split.addEventListener('pointerup', done, { signal: stop.signal });
      split.addEventListener('pointercancel', done, { signal: stop.signal });
    });
    split.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      width(this.treeW + (e.key === 'ArrowRight' ? 20 : -20));
      store.set('libTreeW', this.treeW);
    });
  }

  // ---------------------------------------------------------------- Drag and drop: onto a branch (in the tree, its card, the crumbs)

  /** A card or a branch of the tree that can be dragged (by who may move it). */
  draggable(node, item) {
    node.draggable = true;
    node.addEventListener('dragstart', (e) => {
      e.stopPropagation();
      this.drag = item;
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData(DRAG, item.name);
      e.dataTransfer.setData('text/plain', item.name);
    });
    node.addEventListener('dragend', () => this.dragEnd());
  }

  dragEnd() {
    this.drag = null;
    clearTimeout(this.dragOpen);
    $$('.drop-here').forEach((n) => n.classList.remove('drop-here'));
  }

  /**
   * A branch to drop on (to; the top: to.id null): what is dragged is moved into it, or with Ctrl
   * (Option on a Mac) a copy is put there. li: its place in the tree, opened after a moment.
   */
  dropTarget(node, to, li = null) {
    const fits = (e) => this.drag && e.dataTransfer?.types.includes(DRAG) && this.mayDrop(this.drag, to);
    node.addEventListener('dragenter', (e) => { if (fits(e)) e.preventDefault(); });
    node.addEventListener('dragover', (e) => {
      if (!fits(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = e.ctrlKey || e.altKey ? 'copy' : 'move';
      if (node.classList.contains('drop-here')) return;
      $$('.drop-here').forEach((n) => n.classList.remove('drop-here'));
      node.classList.add('drop-here');
      clearTimeout(this.dragOpen);
      if (li?.getAttribute('aria-expanded') === 'false') this.dragOpen = setTimeout(() => this.treeExpand(li, true), 700);
    });
    node.addEventListener('dragleave', (e) => {
      if (node.contains(e.relatedTarget)) return;
      node.classList.remove('drop-here');
      clearTimeout(this.dragOpen);
    });
    node.addEventListener('drop', (e) => {
      if (!fits(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const item = this.drag;
      this.dragEnd();
      const now = item.kind === 'branch' ? item.node.up?.id ?? null : item.entry.branch ?? null;
      const copy = e.ctrlKey || e.altKey;
      if (copy || now !== to.id) this.putIn(item, to.id, copy); // (moved where it is: nothing to do)
    });
  }

  /** A branch goes neither into itself nor into a branch in it. */
  mayDrop(item, to) {
    if (item.kind !== 'branch') return true;
    for (let n = to; n; n = n.up) if (n.id === item.id) return false;
    return true;
  }

  // ---------------------------------------------------------------- Like files: rename, cut, copy, paste, move

  /** A branch, or a book (or a copy of one: link), as something to rename, cut, copy, move or delete. */
  branchItem(f) { return { kind: 'branch', id: f.id, name: f.name, node: f }; }

  bookItem(b) { return { kind: 'book', id: b.id, link: b.link || null, disc: !!b.disc, name: b.title, entry: b }; }

  same(a, b) { return a.kind === b.kind && a.id === b.id && (a.kind === 'branch' || a.link === b.link); }

  /** Branches: admins. Books: who may change them (the disc's: admins). */
  mayManage(item) {
    const admin = !!this.user?.admin;
    return item.kind === 'branch' ? admin : !!item.entry.canEdit && (admin || !item.disc);
  }

  /** A card that can be renamed, cut, copied …: its ⋮ button, its menu on a right-click (or a long press), faded when cut. */
  manageable(card, item) {
    this.cardItems.set(card, item);
    if (!this.mayManage(item)) return card;
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.menuFrom = null;
      this.openMenu(this.menuFor(item), e.clientX, e.clientY);
    });
    if (this.clip?.cut && this.same(this.clip.item, item)) card.classList.add('is-cut');
    this.draggable(card, item);
    card.append(el('button', { class: 'icon-btn small bc-more', title: 'Rename, cut, copy, move, delete', 'aria-label': `More: ${item.name}`,
      'aria-haspopup': 'menu', html: icon('more'), onclick: (e) => this.menuAt(e.currentTarget, item) }));
    return card;
  }

  /** What can be done with a branch or a book: [label, icon, action, keys] (null: a line). */
  menuFor(item) {
    const f = item.node, b = item.entry;
    const own = b?.link ? (this.books || []).find((x) => x.id === b.id && !x.link) || null : b; // (a copy: its book's settings)
    const rows = [
      item.kind === 'branch' ? ['Open', 'folder', () => this.openFolder(f.path)] : ['Open', 'books', () => this.openBook(b)],
      ['Rename…', 'pencil', () => this.renameDialog(item), 'F2'],
      null,
      ['Cut', 'scissors', () => this.toClip(item, true), 'Ctrl+X'],
      ['Copy', 'copy', () => this.toClip(item, false), 'Ctrl+C'],
      ['Move to…', 'arrow', () => this.moveDialog(item)],
      item.kind === 'branch' && this.clip && !this.same(this.clip.item, item) ? ['Paste into it', 'paste', () => this.paste(f)] : null,
      null,
      ...(item.kind === 'branch' ? [['New sub-branch…', 'plus', () => this.branchDialog(f)],
        ['New parent branch…', 'merge-up', () => this.parentDialog(f)], null, ['Delete…', 'trash', () => this.deleteBranch(f)]]
        : [own && !b.disc ? ['Settings and sharing…', 'sliders', () => this.settings(own)] : null,
          canReplacePdf(own) ? ['Replace the PDF with a better copy…', 'file', () => this.betterPdf(own)] : null,
          ...this.shareRows(own, b),
          b.disc && this.me.disc ? ['Scripts of its audio and video…', 'transcribe', () => this.discScripts(b)] : null, null,
          b.link ? ['Delete this copy', 'trash', () => this.removeLink(item)] : b.disc ? null : ['Delete the book…', 'trash', () => this.remove(b)]]),
    ];
    return rows.filter((r, i, all) => r || (all.slice(0, i).some(Boolean) && all.slice(i + 1).some(Boolean) && all[i - 1]));
  }

  /**
   * The sharing lines of a book's menu. An admin: a link (works for anyone, many times, or one time), make it
   * public, give a private copy to chosen accounts. Anyone else, their own book: a link that works one time.
   */
  shareRows(own, b) {
    if (!own || b.disc || own.status !== 'ready' || !own.canEdit || !this.user || this.me.features?.share_links === false) return [];
    if (this.user.admin) {
      return [['Share link…', 'link', () => this.shareLink(own)],
        own.visibility === 'public' ? null : ['Make this book public', 'books', () => this.makePublic(own)],
        ['Give a private copy to accounts…', 'user', () => this.giveCopy(own)]].filter(Boolean);
    }
    return own.mine ? [['Share this book link (one time)…', 'link', () => this.shareLink(own)]] : [];
  }

  /** A link to a book: whoever opens it while logged in gets a private copy (a one-time link works for one person). */
  async shareLink(book) {
    const admin = !!this.user?.admin;
    const out = el('input', { type: 'text', class: 'input', readonly: true, 'aria-label': 'The link' });
    const note = el('p', { class: 'hint', role: 'status' });
    const once = el('input', { type: 'checkbox', checked: true });
    const copy = el('button', { class: 'btn primary', type: 'button', disabled: true }, 'Copy the link');
    const say = (link) => {
      out.value = link ? `${location.origin}/web/#/join/${link.token}` : '';
      copy.disabled = !link;
      note.textContent = link ? `Anyone who opens it and logs in (or creates an account) gets their own private copy of “${book.title}”. `
        + `${link.once ? 'It works one time only: after the first person it stops.' : 'It works for anyone, many times.'} It ends in ${Math.round((link.expires - Date.now() / 1000) / 86400)} days.` : '';
    };
    const make = async () => {
      copy.disabled = true; note.textContent = 'Making the link…';
      try { say(await api('POST', `/api/books/${book.id}/share-link`, { once: admin ? once.checked : true })); }
      catch (err) { out.value = ''; note.textContent = err.message; }
    };
    copy.addEventListener('click', async () => {
      out.select();
      try { await navigator.clipboard.writeText(out.value); toast('The link is copied.'); } catch { document.execCommand?.('copy'); toast('Copy the link (Ctrl+C).'); }
    });
    once.addEventListener('change', make);
    openDialog(`Share: ${book.title}`, el('div', { class: 'lib-form' },
      el('p', { class: 'hint' }, 'Send this link to the person. They get their own copy: what they change does not change yours.'),
      admin ? el('label', { class: 'check' }, once, ' One time only (the first person who opens it)') : null,
      out, note,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: make }, 'Make a new link'), el('span', { class: 'push' }),
        el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Close'), copy)));
    make();
  }

  /** Admin: the book is public (everyone sees it); a book of another account: a public copy of the admin. */
  async makePublic(book) {
    if (!confirm(`Make “${book.title}” public? Everyone will see it in the public library.`)) return;
    try {
      const r = await api('POST', '/api/admin/book-gifts', { books: [book.id], users: [], public: true });
      toast(r.public ? 'The book is public now.' : (r.problems[0] || 'Nothing was changed.'));
      this.changed(book.id);
    } catch (err) { toast(err.message); }
  }

  /** Admin: choose accounts; each gets its own private copy. */
  async giveCopy(book) {
    try {
      const { books, users } = await giveBooksLoad();
      openDialog(`Give a private copy: ${book.title}`, giveBooksPanel({ books, users, preselect: [book.id] }));
    } catch (err) { toast(err.message); }
  }

  /** Someone opened a link of a book (#/join/<code>): what it gives, and a button to get it. */
  async joinLink(token) {
    const info = await api('GET', `/api/share/${token}`).catch((err) => ({ error: err.message }));
    const leave = () => { closeDialog(); history.replaceState(null, '', '#/'); this.app.goHome?.(); };
    if (info.error) {
      openDialog('A book was shared with you', el('div', { class: 'lib-form' }, el('p', { class: 'form-msg', role: 'alert' }, info.error),
        el('div', { class: 'form-buttons' }, el('button', { class: 'btn primary', type: 'button', onclick: leave }, 'Close'))));
      return;
    }
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const get = el('button', { class: 'btn primary', type: 'button' }, this.user ? 'Add it to my books' : 'Log in to get it');
    get.addEventListener('click', async () => {
      if (!this.user) { this.accountDialog('signup', 'Create a free account (or log in): then this link gives you the book.'); return; }
      get.disabled = true; msg.textContent = '';
      try {
        const r = await api('POST', `/api/share/${token}/accept`, {});
        closeDialog(); toast(`“${r.book.title}” is in My books.`);
        history.replaceState(null, '', '#/');
        this.scope = 'mine'; store.set('libScope', 'mine');
        this.app.goHome?.();
        this.changed?.(r.book.id);
      } catch (err) { msg.textContent = err.message; get.disabled = false; }
    });
    openDialog('A book was shared with you', el('div', { class: 'lib-form' },
      el('h3', { class: 'lib-progress-title' }, info.title),
      el('p', { class: 'hint' }, `${info.by ? `${info.by} shares` : 'Shared'} this book with you${info.pages ? ` (${info.pages} pages)` : ''}. You get your own private copy. ${info.once ? 'This link works one time only.' : ''}`),
      msg, el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: leave }, 'Not now'), get)));
  }

  /** The menu of an item under its button. */
  menuAt(button, item) {
    const r = button.getBoundingClientRect();
    this.menuFrom = button;
    this.openMenu(this.menuFor(item), r.right, r.bottom + 4, true);
  }

  /** A menu at x, y (fromRight: its right side there); closed by a choice, a click elsewhere or Esc. */
  openMenu(rows, x, y, fromRight = false) {
    this.closeMenu();
    const menu = el('div', { class: 'lib-menu', role: 'menu' }, ...rows.map((r) => (r
      ? el('button', { type: 'button', role: 'menuitem', html: icon(r[1]), onclick: () => { this.closeMenu(); r[2](); } },
        el('span', {}, r[0]), r[3] ? el('kbd', {}, r[3]) : null)
      : el('hr'))));
    document.body.append(menu);
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(fromRight ? x - width : x, innerWidth - width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
    const buttons = [...menu.querySelectorAll('button')];
    menu.addEventListener('keydown', (e) => {
      const i = buttons.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.stopPropagation(); this.closeMenu(); this.menuFrom?.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        buttons[(i + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus();
      }
    });
    const away = (e) => { if (!menu.contains(e.target)) this.closeMenu(); };
    document.addEventListener('pointerdown', away, true);
    this.menu = { node: menu, off: () => document.removeEventListener('pointerdown', away, true) };
    buttons[0]?.focus();
  }

  closeMenu() {
    this.menu?.off();
    this.menu?.node.remove();
    this.menu = null;
  }

  /** The keys of a file manager on the branch or book with the focus: Ctrl+X, Ctrl+C, F2; Ctrl+V pastes in the open branch (in the tree: in that one). */
  keys(e) {
    if (!this.isOpen || this.menu || this.query || $('#md-body').closest('dialog').open
      || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    const ctrl = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    if (ctrl && key === 'v' && this.clip) {
      e.preventDefault();
      const li = e.target.closest?.('#lib-tree [role=treeitem]');
      this.paste(li ? this.treeNode(li) : this.here);
      return;
    }
    const card = e.target.closest?.('#lib-body .book-card, #lib-tree [role=treeitem]');
    const item = card && this.cardItems.get(card);
    if (!item || !this.mayManage(item)) return;
    if (ctrl && (key === 'x' || key === 'c')) { e.preventDefault(); this.toClip(item, key === 'x'); }
    else if (e.key === 'F2') { e.preventDefault(); this.renameDialog(item); }
  }

  toClip(item, cut) {
    this.clip = { item, cut };
    toast(`${cut ? 'Cut' : 'Copied'}: “${item.name}”. Open the branch to put it in, then Paste.`);
    this.render(); // (the Paste button; a cut one faded)
  }

  /** Put what was cut (moved) or copied in a branch: the one that is open, or the one it is pasted on. */
  paste(to = this.here) {
    if (this.clip) this.putIn(this.clip.item, to?.id ?? null, !this.clip.cut);
  }

  /** Move an item into the branch `to` (null: the top), or put a copy there; then the library again. */
  async putIn(item, to, copy) {
    try {
      await this.place(item, to, copy);
    } catch (err) { toast(err.message); return; }
    if (!copy && this.clip?.cut && this.same(this.clip.item, item)) this.clip = null; // (a copy can be pasted again)
    toast(`${copy ? 'Copied' : 'Moved'}: “${item.name}”.`);
    this.branchesChanged();
  }

  /**
   * Move an item into the branch `to` (null: the top), or put a copy there (copy): of a branch, the
   * same branches with copies of their books; of a book, the same book in one more branch (a link).
   */
  place(item, to, copy) {
    if (item.kind === 'branch') {
      return copy ? api('POST', `/api/branches/${item.id}/copy`, { parent: to }) : api('PUT', `/api/branches/${item.id}`, { parent: to });
    }
    if (!copy) return api('PUT', item.link ? `/api/links/${item.link}` : `/api/books/${item.id}`, { branch: to });
    const into = to === null ? this.root : this.root?.byId.get(to);
    const taken = into?.books?.some((b) => b.title === item.name); // (next to it: another name)
    return api('POST', '/api/links', { book: item.id, branch: to, title: taken ? `${item.name} (copy)` : item.link ? item.name : '' });
  }

  renameDialog(item) {
    const name = el('input', { type: 'text', class: 'input', required: true, maxlength: item.kind === 'branch' ? 80 : 120, value: item.name });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const note = item.link ? 'This is a copy: only the copy gets the new name.'
      : item.disc ? 'The name in this app: the disc stays as it is.' : null;
    const form = el('form', { class: 'lib-form' },
      el('label', { class: 'field' }, el('span', {}, 'Name'), name),
      note ? el('p', { class: 'hint' }, note) : null, msg,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'submit' }, 'Rename')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const value = name.value.trim();
      try {
        if (item.kind === 'branch') await api('PUT', `/api/branches/${item.id}`, { name: value });
        else await api('PUT', item.link ? `/api/links/${item.link}` : `/api/books/${item.id}`, { title: value });
      } catch (err) { msg.textContent = err.message; return; }
      closeDialog();
      toast('Renamed.');
      if (item.kind === 'book' && !item.link) this.app.forgetBook(item.id); // (its name in the reader)
      if (this.clip && this.same(this.clip.item, item)) this.clip.item.name = value;
      this.branchesChanged();
    });
    openDialog(`Rename: ${item.name}`, form);
    name.focus();
    name.select();
  }

  /** Move a branch or a book into a branch chosen from the list (without opening it first). */
  moveDialog(item) {
    const now = item.kind === 'branch' ? item.node.up?.id ?? null : item.entry.branch ?? null;
    const select = el('select', { class: 'select' }, el('option', { value: '' }, item.kind === 'branch' ? 'None: a main branch (at the top)' : 'None: at the top of the library'),
      ...allBranches(bookTree([], this.branchList || []), item.kind === 'branch' ? item.id : null)
        .map((f) => el('option', { value: f.id, selected: f.id === now }, f.path.join(' › '))));
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const form = el('form', { class: 'lib-form' },
      el('label', { class: 'field' }, el('span', {}, 'Into the branch'), select),
      item.kind === 'branch' ? el('p', { class: 'hint' }, 'It takes its books and branches with it.') : null, msg,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'submit' }, 'Move')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await this.place(item, select.value ? Number(select.value) : null, false);
      } catch (err) { msg.textContent = err.message; return; }
      closeDialog();
      toast(`Moved: “${item.name}”.`);
      this.branchesChanged();
    });
    openDialog(`Move: ${item.name}`, form);
    select.focus();
  }

  /** A new branch around a branch: made where it is, the branch (with all in it) moved into it. */
  parentDialog(f) {
    const name = el('input', { type: 'text', class: 'input', maxlength: 80, required: true, placeholder: 'For example: Learning English Courses' });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const form = el('form', { class: 'lib-form' },
      el('label', { class: 'field' }, el('span', {}, 'Name of the new branch'), name),
      el('p', { class: 'hint' }, `It is made where “${f.name}” is, and “${f.name}” goes into it with all that is in it.`), msg,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'submit' }, 'Make the branch')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const made = await api('POST', '/api/branches', { name: name.value, parent: f.up?.id ?? null });
        await api('PUT', `/api/branches/${f.id}`, { parent: made.id });
      } catch (err) { msg.textContent = err.message; return; }
      closeDialog();
      toast(`“${f.name}” is now in “${name.value.trim()}”.`);
      this.branchesChanged();
    });
    openDialog(`New parent branch for ${f.name}`, form);
    name.focus();
  }

  async removeLink(item) {
    if (!confirm(`Delete this copy, “${item.name}”? Only the copy goes: the book stays where it is.`)) return;
    try { await api('DELETE', `/api/links/${item.link}`); } catch (err) { toast(err.message); return; }
    toast('The copy was deleted.');
    if (this.clip && this.same(this.clip.item, item)) this.clip = null;
    this.branchesChanged();
  }

  /** The branch a book is in, to choose (no branches: nothing to choose): {node, value()}. */
  branchField(value) {
    if (!this.branchList?.length) return { node: null, value: () => ({}) };
    const select = el('select', { class: 'select' }, el('option', { value: '' }, 'None: at the top of the library'),
      ...allBranches(bookTree([], this.branchList)).map((f) => el('option', { value: f.id, selected: f.id === value }, f.path.join(' › '))));
    return { node: el('label', { class: 'field' }, el('span', {}, 'Branch (where it is kept in the library)'), select),
      value: () => ({ branch: select.value ? Number(select.value) : null }) };
  }

  openBook(b) {
    if (!b.disc && b.status !== 'ready') {
      if (b.canEdit && b.status === 'new' && b.kind !== 'text') this.resume(b); // (its sample)
      else if (b.canEdit) this.settings(b);
      return;
    }
    this.app.backStack = []; // "Back" is for links inside a book
    $('#btn-back').hidden = true;
    this.app.go(b.id, store.get(`page.${b.id}`, null) || (b.disc ? b.firstPage : '1') || '1');
  }

  // ---------------------------------------------------------------- Adding a book

  /** Which languages of pages OCR reads on this computer (asked once): {engine, languages: [{code, name, ocr}]}. */
  pageLanguages() {
    this.languages ??= api('GET', '/api/page-languages').then((info) => { this.ocrInfo = info; return info; })
      .catch(() => { this.languages = null; return null; }); // (asked again next time)
    return this.languages;
  }

  /**
   * The questions about the pages of a PDF or photos: asked when adding the book, and again with
   * more of them (more) after its sample, when the owner sees what to change. They are how the
   * pages are made (_clean_options() in web/library.py). Returns {node, value(), set(changes), setKind(kind)}.
   */
  pageQuestions(kind, options, more) {
    const o = { language: 'en', pinyin: 'none', dropPinyin: false, pages: '', ocrAll: false, margins: false, enhance: false, fixes: '', ...options };
    o.english ??= o.language.startsWith('zh-');
    o.second ??= o.english && o.language !== 'en' ? 'en' : ''; // (the first version asked only: English or not)
    const check = (on, text) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: on }), ` ${text}`);
    // The pages also have a second language (besides their main one): OCR made for it reads it too.
    const second = el('select', { class: 'select' });
    const secondRow = el('label', { class: 'field' }, el('span', {}, 'Second language on the pages'), second);
    const secondNote = el('p', { class: 'hint warn' });
    const fillSecond = (chosen) => {
      second.replaceChildren(el('option', { value: '' }, 'None: the pages have one language'),
        ...LANGUAGES.filter(([code]) => code !== language.value).map(([code, name]) => el('option', { value: code, selected: code === chosen }, name)));
      second.value = chosen && chosen !== language.value ? chosen : '';
    };
    let info = this.ocrInfo; // (no warnings until the server has said which languages OCR reads)
    const language = el('select', { class: 'select' },
      ...LANGUAGES.map(([code, name]) => el('option', { value: code, selected: code === o.language }, name)));
    const langNote = el('p', { class: 'hint warn' });
    const pinyin = el('select', { class: 'select' }, ...PINYIN.map(([v, label]) => el('option', { value: v, selected: v === o.pinyin }, label)));
    const dropPinyin = check(o.dropPinyin, 'Exclude detected pinyin; keep the Chinese characters and English text');
    const dropPinyinInput = $('input', dropPinyin);
    const pinyinNote = el('p', { class: 'hint' }, 'When Chinese is the main language, detected pinyin lines are left out automatically. Chinese characters and English are kept.');
    const chinese = el('div', {}, el('label', { class: 'field' }, el('span', {}, 'Is there pinyin on the pages?'), pinyin), dropPinyin, pinyinNote);
    const pages = el('input', { type: 'text', class: 'input', value: o.pages, maxlength: 200, placeholder: 'All pages — or for example 3-120 (without the cover and the answers)' });
    const pagesRow = el('label', { class: 'field' }, el('span', {}, 'Pages to use'), pages);
    const ocrAll = check(o.ocrAll, 'Read every page with OCR, not the PDF’s own text (when the PDF’s text shows strange letters)');
    const margins = check(o.margins, 'Leave out page numbers, headings and footers at the very top and bottom of the pages');
    const enhance = check(o.enhance, 'Make the pictures clearer before reading them (for faint, dark or small print)');
    const fixes = el('textarea', { class: 'input', rows: 3, maxlength: 3000, placeholder: 'One per line: what the app read → what it should be\nIäoshT → lǎoshī\nrn → m' });
    fixes.value = o.fixes;
    const fixesRow = el('label', { class: 'field' }, el('span', {}, 'Fix the same mistake on every page (optional)'), fixes);
    const box = (label) => $('input', label);
    const sync = () => {
      const lang = info?.languages.find((l) => l.code === language.value);
      langNote.hidden = !lang || lang.ocr || kind === 'text';
      langNote.textContent = info?.engine === 'tesseract'
        ? `The server cannot read ${lang?.name} from scans or photos yet. A PDF that has its own text works, and so does a scan made by an app such as 夸克扫描王 or CamScanner (they keep the text hidden under the picture). A scan or photo with no text at all cannot be read here: the admin must install the ${lang?.name} OCR language (Tesseract “${language.value}”) on the server.`
        : `This computer cannot read ${lang?.name} from scans or photos yet. PDFs with their own text work. For the others, add ${lang?.name} in the Windows Settings (Time & language → Language & region), with “Optical character recognition”.`;
      const other = info?.languages.find((l) => l.code === second.value);
      secondNote.hidden = !other || other.ocr || kind === 'text';
      secondNote.textContent = `${other?.name} cannot be read from scans or photos here yet. PDFs with their own text work.`;
      chinese.hidden = !language.value.startsWith('zh-');
      dropPinyin.hidden = pinyinNote.hidden = !language.value.startsWith('zh-');
      dropPinyinInput.checked = language.value.startsWith('zh-');
      dropPinyinInput.disabled = language.value.startsWith('zh-');
      pagesRow.hidden = ocrAll.hidden = kind !== 'pdf' && kind !== 'word';
    };
    // (Chinese textbooks: and English; another main language keeps the second one chosen)
    language.addEventListener('change', () => fillSecond(language.value.startsWith('zh-') ? 'en' : second.value));
    [language, pinyin, second].forEach((s) => s.addEventListener('change', sync));
    fillSecond(o.second);
    const node = el('div', { class: 'page-questions' },
      el('label', { class: 'field' }, el('span', {}, 'Main language of the pages'), language), langNote, secondRow, secondNote, chinese, pagesRow,
      ...(more ? [ocrAll, margins, enhance, fixesRow] : []));
    sync();
    if (!info) this.pageLanguages().then((i) => { info = i; sync(); });
    return {
      node,
      value: () => ({ ...o, language: language.value, second: second.value, english: second.value === 'en',
        pinyin: pinyin.value, dropPinyin: language.value.startsWith('zh-'), pages: pages.value,
        ocrAll: box(ocrAll).checked, margins: box(margins).checked, enhance: box(enhance).checked, fixes: fixes.value }),
      set: (changes) => {
        if ('language' in changes) { language.value = changes.language; fillSecond(second.value); }
        if ('second' in changes) fillSecond(changes.second);
        else if ('english' in changes) fillSecond(changes.english ? 'en' : second.value === 'en' ? '' : second.value);
        if ('pinyin' in changes) pinyin.value = changes.pinyin;
        for (const [k, label] of Object.entries({ dropPinyin, ocrAll, margins, enhance })) if (k in changes) box(label).checked = changes[k];
        sync();
      },
      setKind: (k) => { kind = k; sync(); },
    };
  }

  addDialog() {
    if (!this.user) { this.accountDialog('signup', 'Create a free account (or log in) to add your books.'); return; }
    let kind = 'pdf'; // (a book is mostly a PDF: its tab is the one open)
    const title = el('input', { type: 'text', name: 'title', class: 'input', maxlength: 120, required: true, placeholder: 'For example: My first story' });
    const author = el('input', { type: 'text', class: 'input', maxlength: 120, placeholder: 'Optional' });
    const text = el('textarea', { class: 'input', rows: 10, placeholder: 'Paste or type the text.\n\nAn empty line starts a new paragraph. A line starting with # is a heading.' });
    const picture = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    const pdf = el('input', { type: 'file', class: 'file-choose-input', accept: 'application/pdf,.pdf' });
    const word = el('input', { type: 'file', class: 'file-choose-input', accept: '.docx,.doc,.rtf,.odt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword' });
    const photos = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true });
    const photoNote = el('p', { class: 'hint' }, 'Choose one photo per page. The pages are put in the order of the file names.');
    photos.addEventListener('change', () => {
      const n = photos.files.length;
      photoNote.textContent = n ? `${n} photo${n === 1 ? '' : 's'} chosen.` : 'Choose one photo per page.';
    });
    const questions = this.pageQuestions(kind, store.get('addOptions', {}), false);
    const place = this.branchField(this.here?.id ?? null); // (added in the branch that is open)
    const parts = {
      text: el('div', {}, el('label', { class: 'field' }, el('span', {}, 'Text'), text),
        el('label', { class: 'field' }, el('span', {}, 'A picture at the top (optional)'), picture)),
      pdf: el('div', { class: 'file-drop', tabindex: '0', role: 'button', 'aria-label': 'Choose or drop a PDF book' },
        el('p', { class: 'file-drop-title' }, 'Drop a PDF here'),
        el('label', { class: 'file-choose' }, pdf, el('span', { html: `${icon('file')}Choose a PDF file` })),
        el('p', { class: 'file-drop-name', 'aria-live': 'polite' }),
        el('p', { class: 'hint' }, `A PDF of at most ${this.me.limits?.pdf_mb || 500} MB; ${this.me.limits?.pages || 300} pages are used. Pages with text are read directly; scanned pages use OCR. The file name fills in the book title.`)),
      word: el('div', { class: 'file-drop', tabindex: '0', role: 'button', 'aria-label': 'Choose or drop a Word book' },
        el('p', { class: 'file-drop-title' }, 'Drop a Word document here'),
        el('label', { class: 'file-choose' }, word, el('span', { html: `${icon('file')}Choose a Word file` })),
        el('p', { class: 'file-drop-name', 'aria-live': 'polite' }),
        el('p', { class: 'hint' }, `.docx or .doc, at most ${this.me.limits?.pdf_mb || 500} MB; ${this.me.limits?.pages || 300} pages are used.`),
        el('p', { class: this.me.wordFiles === false ? 'hint warn' : 'hint' }, this.me.wordFiles === false
          ? 'Word files cannot be added here yet. In Word, save the file as a PDF (File → Save As → PDF) and add the PDF.'
          : 'The app makes it into a PDF first, with its pictures and tables, and then reads it like a PDF.')),
      images: el('div', {}, el('label', { class: 'field' }, el('span', {}, 'Photos or scans of the pages'), photos), photoNote,
        el('p', { class: 'hint' }, 'Tip: photograph each page straight from above, in good light.')),
    };
    const titleFromFile = (file) => {
      if (!file) return;
      const name = file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (name && (!title.value.trim() || title.dataset.auto === 'true')) { title.value = name; title.dataset.auto = 'true'; }
    };
    title.addEventListener('input', () => { title.dataset.auto = 'false'; });
    const pdfDrop = parts.pdf;
    const acceptPdf = (files) => {
      const file = [...(files || [])].find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
      if (!file) return;
      const dt = new DataTransfer(); dt.items.add(file); pdf.files = dt.files;
      titleFromFile(file);
      pdfDrop.querySelector('.file-drop-name').textContent = file.name;
      setKind('pdf');
    };
    pdf.addEventListener('change', () => acceptPdf(pdf.files));
    const wordDrop = parts.word;
    const acceptWord = (files) => {
      const file = [...(files || [])].find((f) => /\.(docx?|rtf|odt)$/i.test(f.name));
      if (!file) return;
      const dt = new DataTransfer(); dt.items.add(file); word.files = dt.files;
      titleFromFile(file);
      wordDrop.querySelector('.file-drop-name').textContent = file.name;
      setKind('word');
    };
    word.addEventListener('change', () => acceptWord(word.files));
    const wireDrop = (target, supported, accept) => {
      const choose = () => target.querySelector('input[type="file"]')?.click();
      target.addEventListener('click', (e) => {
        if (!e.target.closest('input, label, button, a')) choose();
      });
      target.addEventListener('keydown', (e) => {
        if (e.target === target && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(); }
      });
      for (const type of ['dragenter', 'dragover']) target.addEventListener(type, (e) => {
        if ([...(e.dataTransfer?.files || [])].some(supported)) { e.preventDefault(); target.classList.add('drag-over'); }
      });
      for (const type of ['dragleave', 'drop']) target.addEventListener(type, (e) => {
        e.preventDefault(); target.classList.remove('drag-over');
        if (type === 'drop') accept(e.dataTransfer?.files);
      });
    };
    wireDrop(pdfDrop, (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf', acceptPdf);
    wireDrop(wordDrop, (f) => /\.(docx?|rtf|odt)$/i.test(f.name), acceptWord);
    const seg = el('div', { class: 'seg add-kind', role: 'radiogroup' },
      ...[['text', 'Text'], ['pdf', 'PDF'], ['word', 'Word'], ['images', 'Photos of pages']].map(([k, label]) =>
        el('button', { type: 'button', role: 'radio', dataset: { kind: k }, onclick: () => setKind(k) }, label)));
    const setKind = (k) => {
      kind = k;
      $$('button', seg).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.kind === k)));
      Object.entries(parts).forEach(([key, node]) => { node.hidden = key !== k; });
      questions.node.hidden = k === 'text';
      questions.setKind(k);
    };
    // Who can see the book: only the reader and site owner, or everyone as soon as it is made.
    const who = (() => {
      const lic = this.me.licenses || {};
      const choice = (value, label, hint) => {
        const input = el('input', { type: 'radio', name: 'add-who', value, checked: value === 'private' });
        return { input, node: el('label', { class: 'check who-choice' }, input, el('span', {}, el('b', {}, label), el('small', { class: 'hint' }, ` ${hint}`))) };
      };
      const mine = choice('private', 'Only me', 'Private. The site owner can open it for support. Admins can monitor uploads.');
      const all = choice('public', 'Everyone', 'shown in the Public library when it is ready; you can make it private again later.');
      const license = el('select', { class: 'select' }, el('option', { value: '' }, 'Choose the licence…'),
        ...Object.entries(lic).map(([k, name]) => el('option', { value: k }, name)));
      const rights = el('input', { type: 'checkbox' });
      const box = el('div', { class: 'share-box', hidden: true },
        el('label', { class: 'field' }, el('span', {}, 'Licence'), license),
        el('label', { class: 'check' }, rights, ' I confirm that I may share this with everyone: it is my own work, in the public domain, or under a licence that allows sharing.'));
      const sync = () => { box.hidden = !all.input.checked; };
      mine.input.addEventListener('change', sync); all.input.addEventListener('change', sync);
      return {
        node: el('fieldset', { class: 'add-who' }, el('legend', {}, 'Who can see this book?'), mine.node, all.node, box),
        public: () => all.input.checked, license: () => license.value, rights: () => rights.checked,
      };
    })();
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const go = el('button', { class: 'btn primary', type: 'submit' }, 'Add the book');
    // The tabs and the two buttons stay at the top while the rest scrolls; then the file, the
    // languages of its pages, and its title and author (filled in from the file's name).
    const form = el('form', { class: 'lib-form add-form' },
      el('div', { class: 'add-bar' },
        el('div', { class: 'add-bar-row' }, seg,
          el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'), go)),
        msg),
      ...Object.values(parts),
      questions.node,
      el('label', { class: 'field' }, el('span', {}, 'Title'), title),
      el('label', { class: 'field' }, el('span', {}, 'Author'), author),
      place.node,
      who.node);
    setKind(kind);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = '';
      const files = kind === 'pdf' ? [...pdf.files] : kind === 'word' ? [...word.files]
        : kind === 'images' ? [...photos.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) : [];
      if (!title.value.trim()) { msg.textContent = 'Please give a title.'; title.focus(); return; }
      if (kind === 'text' && !text.value.trim()) { msg.textContent = 'Please add the text.'; text.focus(); return; }
      if (kind !== 'text' && !files.length) {
        msg.textContent = { pdf: 'Please choose the PDF file.', word: 'Please choose the Word file.' }[kind] || 'Please choose the photos.';
        return;
      }
      // (said before sending: the server would stop reading it; its limits asked now: it may have been started again since this page was opened)
      const limits = (await api('GET', '/api/me').catch(() => null))?.limits || this.me.limits;
      const big = tooBig(kind, files, limits);
      if (big) { msg.textContent = big; return; }
      if (who.public() && !who.license()) { msg.textContent = 'To share the book with everyone, choose its licence.'; return; }
      if (who.public() && !who.rights()) { msg.textContent = 'To share the book with everyone, confirm that you may share it.'; return; }
      const options = kind === 'text' ? undefined : questions.value();
      if (options) store.set('addOptions', { language: options.language, second: options.second, english: options.english, pinyin: options.pinyin }); // (the next book is likely the same)
      go.disabled = true;
      try {
        await this.add({ kind, title: title.value, author: author.value, place: place.value(), text: text.value, picture: picture.files[0], files, options,
          share: who.public() ? { shareWhenReady: true, license: who.license(), rights: true } : {} }, form);
      } catch (err) {
        msg.textContent = err.message;
        go.disabled = false;
      }
    });
    this.wizardAt(STEP.file, form, 'Add a book');
    (parts[kind].matches('.file-drop') ? parts[kind] : title).focus({ preventScroll: true });
  }

  async add(d, form) {
    // (a Word file is made into a PDF on the server: the book is a PDF book)
    const meta = { kind: d.kind === 'word' ? 'pdf' : d.kind, title: d.title, author: d.author, ...d.place, ...d.share, importOptions: d.options };
    const bar = el('div', { class: 'rec-progress' }, el('div'));
    const stage = el('p', { class: 'hint' }, 'Preparing upload...');
    form.replaceChildren(el('h3', { class: 'lib-progress-title' }, d.title), bar, stage);
    const show = (frac, text) => { bar.firstChild.style.width = Math.round(frac * 100) + '%'; stage.textContent = text; };
    let book, resumeKey;
    try {
      const parts = [];
      if (d.kind === 'text') {
        parts.push(['text', new Blob([JSON.stringify({ text: d.text })], { type: 'application/json' })]);
        if (d.picture) parts.push(['picture', await serverPhoto(d.picture)]);
      } else if (['pdf', 'word'].includes(d.kind)) {
        parts.push([d.kind, d.files[0]]);
      } else {
        for (const [k, f] of d.files.entries()) parts.push(['image-' + k, await serverPhoto(f)]);
      }
      const keys = [];
      let previous = false;
      if (window.crypto?.subtle) {
        for (const [part, file] of parts) {
          show(0, 'Checking ' + (file.name || part) + ' for saved progress...');
          keys.push(await fingerprint(file));
        }
        resumeKey = 'lb-upload-' + this.user.id + '-' + await fingerprint(new Blob([JSON.stringify([meta, keys])]));
        let id;
        try { id = localStorage.getItem(resumeKey); } catch { /* storage unavailable */ }
        if (/^L[0-9a-f]{10}$/.test(id)) {
          try {
            const row = await api('GET', '/api/books/' + id + '/source/' + parts[0][0]);
            if (!row.token || (row.token === keys[0] && row.state !== 'cancelled')) {
              book = { id, ...meta };
              previous = true;
            }
          } catch (err) { if (err.status !== 404) throw err; }
        }
      }
      if (!book) book = await api('POST', '/api/books', meta);
      if (resumeKey) {
        try { localStorage.setItem(resumeKey, book.id); } catch { resumeKey = null; }
      }
      for (const [k, [part, file]] of parts.entries()) {
        const url = '/api/books/' + book.id + '/source/' + part;
        const progress = (f) => show((k + f) / parts.length, f === 1 && part === 'word' ? 'Converting Word to PDF...'
          : 'Sending ' + (file.name || part) + ' (' + (k + 1) + '/' + parts.length + ') ' + Math.round(100 * f) + '%');
        if (!keys[k]) await upload(url, file, progress);
        else {
          const saved = previous ? await api('GET', url) : null;
          if (saved?.state === 'cancelled') {
            localStorage.removeItem(resumeKey);
            throw new Error('Upload cancelled. Retry to start a new upload.');
          }
          if (saved?.token && saved.token !== keys[k]) throw new Error('The original file is required.');
          await sendChunks(url, file, keys[k], progress, saved);
        }
      }
      if (resumeKey) localStorage.removeItem(resumeKey);
    } catch (err) {
      if (err.invalidSource && resumeKey) {
        try { localStorage.removeItem(resumeKey); } catch { /* storage unavailable */ }
      }
      const canResume = book && resumeKey && !err.invalidSource;
      if (book && !canResume) await api('DELETE', '/api/books/' + book.id).catch(() => {});
      form.replaceChildren(el('p', { class: 'form-msg' }, err.message),
        ...(canResume ? [el('p', { class: 'hint' }, 'Retry here or choose the same files and settings in Add a book on this browser to resume.')] : []),
        el('div', { class: 'form-buttons' },
          el('button', { class: 'btn primary', type: 'button', onclick: () => this.add(d, form) }, 'Retry'),
          el('button', { class: 'btn', type: 'button', onclick: () => { closeDialog(); this.setScope('mine'); } }, 'Close')));
      return;
    }
    if (d.kind === 'text') this.makeAll(book);
    else this.sample(book, d.options, { openLayouts: true });
  }

  /**
   * Make a sample of the pages of a book with these options (same: of the pages of the last
   * sample, to compare; openLayouts: prepare paragraph boxes without OCRing a sample first).
   */
  async sample(book, options, { same = false, start = true, again = false, openLayouts = false, returnToReader = false } = {}) {
    const bar = el('div', { class: 'rec-progress' }, el('div'));
    const stage = el('p', { class: 'hint' }, openLayouts
      ? 'Preparing page layouts. The editor reads each page as you review it…' : 'Making a sample of the pages…');
    const view = el('div', { class: 'lib-form' }, el('h3', { class: 'lib-progress-title' }, book.title), bar, stage);
    if (openLayouts) this.wizardAt(STEP.layout, view, `Page layouts: ${book.title}`); else step(`Sample: ${book.title}`, view);
    let s;
    try {
      s = start ? await api('POST', `/api/books/${book.id}/${openLayouts ? 'layouts' : 'preview'}`,
        openLayouts ? { options, again } : { options, same, again })
        : await api('GET', `/api/books/${book.id}/preview`);
      while (s.state === 'working') {
        bar.firstChild.style.width = `${s.total ? Math.round((s.done / s.total) * 100) : 0}%`;
        stage.textContent = s.stage === 'Waiting…' ? 'Waiting for the books before it…' : s.stage ||
          (openLayouts ? 'Preparing page layouts…' : 'Making a sample of the pages…');
        await new Promise((r) => { setTimeout(r, 700); });
        if (!view.isConnected) return; // closed: it is made all the same, and can be checked later
        s = await api('GET', `/api/books/${book.id}/preview`);
      }
    } catch (err) {
      s = { state: 'error', error: err.message };
    }
    if (view.isConnected) {
      if (openLayouts && s.state === 'ready') this.editLayouts(book, s.options || options, undefined, { returnToReader });
      else if (openLayouts && s.state === 'error') {
        const panel = el('div', { class: 'lib-form' }, el('p', { class: 'form-msg', role: 'alert' }, s.error || 'The page layouts could not be prepared.'),
          el('p', { class: 'hint' }, 'Your uploaded file is still saved. You can retry or return to your books.'),
          el('div', { class: 'form-buttons' },
            el('button', { class: 'btn', type: 'button', onclick: () => { closeDialog(); if (!returnToReader) this.setScope('mine'); } }, 'Close'),
            el('button', { class: 'btn primary', type: 'button', onclick: () => this.sample(book, options, { openLayouts: true, returnToReader }) }, 'Try again')));
        this.wizardAt(STEP.layout, panel, `Page layouts: ${book.title}`);
      } else this.review(book, s, options, { returnToReader });
    }
  }

  /** Show the sample to check (s.state 'ready'), or what went wrong ('error'), with what to change. */
  review(book, s, options, { returnToReader = false } = {}) {
    const ready = s.state === 'ready';
    const q = this.pageQuestions(book.kind, ready ? s.options : options, true);
    const again = (same) => this.sample(book, q.value(), { same });
    const page = book.kind === 'images' ? 'Photo' : 'Page';
    const areas = (p) => (s.designs ? el('button', { class: 'btn small', type: 'button', onclick: () => this.designs(book, s, q, p.n, { returnToReader }) },
      p.design == null ? 'Give it a design' : `Change the areas of design ${p.design + 1}`) : null);
    const pages = ready && el('div', { class: 'sample-pages' }, ...s.pages.map((p) => el('figure', { class: 'sample-page' },
      el('figcaption', {}, el('b', {}, `${page} ${p.n}`), ` · ${HOW[p.how] || ''} · ${p.words} word${p.words === 1 ? '' : 's'}`,
        p.design != null ? ` · design ${p.design + 1}${p.areas?.length && !p.framed ? ' (its areas suggested; read whole)' : ''}` : '', ' ', areas(p)),
      el('a', { href: p.img, target: '_blank', rel: 'noopener', title: 'See it bigger' },
        p.areas?.length ? framed(p.img, p.areas, `${page} ${p.n}, with the areas of its design`) : el('img', { src: p.img, alt: `${page} ${p.n}` })),
      el('div', { class: 'sample-text', lang: s.options.language }, p.text || 'No words were found on this page.'))));
    // The designs of the pages: on each, the app reads its areas in their order (web/designs.py).
    // Its areas are used once the owner has checked them (saved): laid on pages that only look alike they could cut them wrongly.
    const designs = ready && el('div', { class: 'sample-tips design-note' },
      el('h4', {}, s.designs ? `The app found ${s.designs} design${s.designs === 1 ? '' : 's'} of page` : 'Review the paragraphs of every page'),
      el('p', {}, 'Review individual pages to change their paragraph outlines and reading order. Pages that look alike can also share a design. '
        + 'Areas marked “Don’t read” are left out. '
        + (s.checked ? 'Your saved individual layouts and shared designs are used in the sample and the finished book.'
          : 'The frames on the pages below are its suggestion. Check them, change them if needed, and save: then the pages of each design are read by them. Until then every page is read whole, as before.')),
      el('button', { class: 'btn small', type: 'button', onclick: () => this.designs(book, s, q, undefined, { returnToReader }) }, 'Review all pages and paragraph outlines'));
    const tips = ready && s.tips.length > 0 && el('div', { class: 'sample-tips' }, el('h4', {}, 'The app noticed'),
      ...s.tips.map((t) => el('div', { class: 'sample-tip' }, el('p', {}, t.text),
        t.set ? el('button', { class: 'btn small', type: 'button', onclick: () => { q.set(t.set); again(true); } }, 'Change it and try again') : null)));
    const intro = ready
      ? `The app made ${s.pages.length} of the ${s.chosen} pages${s.chosen < s.total ? ` you chose (of ${s.total})` : ''}, `
        + `${s.designs ? 'a page of each design (and others chosen at random)' : 'chosen at random'}. `
        + 'Check that the words were read right: they are what you can click, hear and translate.'
      : 'The sample could not be made. Change what is needed below, and try again.';
    const panel = el('div', { class: 'lib-form sample-review' },
      el('p', { class: 'hint' }, intro),
      ready ? null : el('p', { class: 'form-msg', role: 'alert' }, s.error || 'Something went wrong.'),
      designs, pages, tips,
      el('h4', {}, ready ? 'Something to change?' : 'What to change'), q.node,
      el('div', { class: 'form-buttons' },
        ready ? el('button', { class: 'btn', type: 'button', onclick: () => again(true) }, 'Try again on these pages') : null,
        el('button', { class: 'btn', type: 'button', onclick: () => again(false) }, ready ? 'Show other pages' : 'Try again'),
        el('span', { class: 'push' }),
        el('button', { class: 'btn', type: 'button', title: 'The book waits in My books, unfinished', onclick: () => { closeDialog(); this.setScope('mine'); } }, 'Finish later'),
        ready ? el('button', { class: 'btn primary', type: 'button', onclick: () => this.makeAll(book, q.value()) },
          `Make all ${s.chosen} page${s.chosen === 1 ? '' : 's'}`) : null));
    step(`Check the sample: ${book.title}`, panel);
  }

  /**
   * See and change the designs of the pages of a book (js/designs.js), from the check of its sample
   * s (q: its questions, whose answers the sample made after saving keeps), showing page n first.
   */
  /** readerPage: the page open in the reader (its number in the book): the window opens on it, and when it is
   *  closed the reader goes to the page the window was on. */
  async editLayouts(book, options = book.importOptions || {}, n, { returnToReader = false, readerPage = null } = {}) {
    // The steps of making a book are for a new one (or the one being made in them), and for an admin: from the
    // page layouts of any book they go to its other steps (its audio, its voice, its translations and voices).
    // An owner's finished book: its page layouts open alone.
    const steps = book.status !== 'ready' || (this.wiz?.open && this.wiz.ctx?.book?.id === book.id) || this.mayPrepare;
    const put = (node) => { if (steps) this.wizardAt(STEP.layout, node, `Page layouts: ${book.title}`); else step(`Page layouts: ${book.title}`, node); };
    const bar = el('div', { class: 'rec-progress offline-progress busy' }, el('div'));
    const loading = el('div', { class: 'lib-form' }, el('h3', { class: 'lib-progress-title' }, book.title), bar,
      el('p', { class: 'hint' }, 'Preparing the page images and paragraph editor…'));
    put(loading);
    if (steps) this.wizardBook(book, options);
    let info;
    const aiAsked = api('GET', '/api/layout-ai').catch(() => null); // (asked with the designs, not after them)
    try { info = await api('GET', `/api/books/${book.id}/designs`); }
    catch (err) {
      if (loading.isConnected) loading.replaceChildren(el('p', { class: 'form-msg', role: 'alert' }, err.message),
        el('div', { class: 'form-buttons' },
          el('button', { class: 'btn', type: 'button', onclick: () => { closeDialog(); if (!returnToReader) this.setScope('mine'); } }, 'Close'),
          el('button', { class: 'btn primary', type: 'button', onclick: () => this.editLayouts(book, options, n, { returnToReader, readerPage }) }, 'Try again')));
      else toast(err.message);
      return;
    }
    const aiInfo = await aiAsked;
    // The pages of the source (PDF) that are in the book, in order: the book's page k is the k-th of them.
    const sourcePages = [...new Set(info.pages || [...(info.designs || []).flatMap((d) => d.pages), ...(info.other || [])])].sort((a, b) => a - b);
    if (readerPage != null && sourcePages[Number(readerPage) - 1] != null) n = sourcePages[Number(readerPage) - 1];
    if (returnToReader) {
      $('#md-body').closest('dialog').addEventListener('close', () => {
        const k = sourcePages.indexOf(Number(store.get(`layout-page-${book.id}`, NaN))) + 1;
        const open = this.app.book?.id === book.id ? this.app.book.pages?.[this.app.idx]?.n : null;
        if (k > 0 && open != null && String(open) !== String(k) && this.app.book.pages.some((p) => String(p.n) === String(k))) {
          if (sentencesChanged) this.app.forgetBook(book.id); // even when both pages share a spread
          this.app.go(book.id, String(k));
        }
        else if (sentencesChanged && this.app.book?.id === book.id) this.app.reloadBook(); // (the page open in the reader: its sentences as they are now)
      }, { once: true });
    }
    let layoutNode = null, sentencesChanged = false;
    // The book's pages (their play buttons, their sizes) and its recordings: fetched once for the window (not on each
    // page); fetched again when its audio and video or its pages are changed. Each recording: the pages it is on.
    let all = null;
    const buttonsOf = () => (all ??= Promise.all([api('GET', `/api/books/${book.id}`), api('GET', `/api/books/${book.id}/tracks`)])
      .then(([full, recordings]) => {
        for (const it of recordings.items || []) {
          it.pages = (full.pages || []).filter((p) => (p.a || []).some((a) => String(a.src || '').endsWith(`/${it.file}`))).map((p) => String(p.n));
        }
        return [full, recordings];
      })
      .catch((error) => { all = null; throw error; }));
    // Each page's pictures as made when the book was made, or when this page was made again here: a page made again
    // gets new pictures, the others keep theirs (the browser does not fetch every page's picture again).
    let madeAt = book.updated;
    const pageMade = new Map();
    const version = (k) => pageMade.get(Number(k)) ?? madeAt;
    const allMade = () => { madeAt = book.updated; pageMade.clear(); };
    // The boxes of the pages as the server has them: a save sends only the pages changed (a big book has boxes on every
    // page: sent again each time, they took seconds on a slow connection).
    let serverAreas = structuredClone(info.pageAreas || {});
    const saveDesigns = async (designs, pageAreas, more = {}) => {
      const changed = {};
      for (const [k, areas] of Object.entries(pageAreas)) if (JSON.stringify(areas) !== JSON.stringify(serverAreas[k])) changed[k] = areas;
      for (const k of Object.keys(serverAreas)) if (!Object.hasOwn(pageAreas, k)) changed[k] = null;
      await api('PUT', `/api/books/${book.id}/designs`, { designs, pageAreasChanged: changed, ...more });
      serverAreas = structuredClone(pageAreas);
    };
    // The steps are one panel: when the book is made, "Next" slides on to its audio and video (not for the reader's own editing).
    const wizardFlow = !returnToReader && steps;
    layoutNode = designEditor({
      steps: wizardFlow && book.status !== 'ready' ? this.layoutGuide() : null,
      finishLabel: () => (wizardFlow ? 'Next: audio & video' : 'Finished: go to the app'),
      onFinished: () => {
        if (!wizardFlow) { closeDialog(); return; }
        if (book.status === 'ready') this.wizardGoto(STEP.media); else toast('Build the book first: press “Apply changes & build the book”.');
      },
      // A page opened that had no boxes of its own: its boxes saved. The page is not made again: its boxes were found
      // from the text the book already has (made again, a scanned page would be read with OCR: a minute or two).
      onApplyPage: async (pageN, designs, pageAreas) => {
        await saveDesigns(designs, pageAreas, { auto: [pageN] });
      },
      // Boxes around the paragraphs of these pages, from the text the book has (no new reading: seconds): {page: areas}.
      onSetBoxes: async (pages) => {
        const put = (await api('POST', `/api/books/${book.id}/boxes`, { pages })).pageAreas || {};
        Object.assign(serverAreas, structuredClone(put));
        return put;
      },
      info, first: n, pageKey: book.id, aiInfo, pageLanguage: options?.language, dictationLanguage: DICTATION[options?.language] || 'en-US', rtlBook: ['ar', 'fa', 'ur', 'he'].includes(options?.language),
      // small: the strip of pages under the page (a finished book's thumbnails: about 15 KB, not the page's 250 KB).
      picture: (k, small = false) => book.status === 'ready' ? `/lib/${book.id}/${small ? 'thumbs' : 'pages'}/${k}.webp?v=${version(k)}` : `/lib/${book.id}/designs/${k}.webp?v=${info.token}`,
      fallbackPicture: (k) => book.status === 'ready' ? `/lib/${book.id}/designs/${k}.webp?v=${info.token}` : `/lib/${book.id}/pages/${k}.webp`,
      onCancel: () => { closeDialog(); if (!returnToReader) this.setScope('mine'); },
      onPage: async (n, fresh = false) => {
        const data = await api('POST', `/api/books/${book.id}/layout/${n}`, fresh ? { fresh: true } : undefined);
        // A previously rebuilt page can already have newer sentence boundaries than the open reader.
        // Compare saved ranges only. OCR previews are drafts until Apply succeeds.
        if (returnToReader && !sentencesChanged && data.how === 'saved' && Array.isArray(data.sentences)) {
          const doc = this.app.views.find((v) => v.book.id === book.id && Number(v.page.n) === data.k)?.doc;
          if (doc?.sent) sentencesChanged = doc.sent.length !== data.sentences.length ||
            data.sentences.some(({ a, b }, i) => a !== doc.sent[i][0] || b !== doc.sent[i][1]);
        }
        return data;
      },
      built: () => book.status === 'ready',
      // The page's own sentences (the reader's text), changed in the layout window: read and saved as the reader does.
      onSentences: {
        load: (k) => api('GET', `/api/text/${book.id}/p${k}`),
        save: async (k, doc) => { await api('PUT', `/api/text/${book.id}/p${k}`, doc); sentencesChanged = true; },
      },
      onReadArea: (n, area) => api('POST', `/api/books/${book.id}/layout/${n}`, { area }),
      onReplacePicture: async (pageN, rect, file, fit) => {
        const q = new URLSearchParams({ x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h), fit });
        const response = await fetch(`/api/books/${book.id}/pictures/${pageN}?${q}`, { method: 'POST', body: file });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || `The picture could not be replaced (${response.status}).`);
        pageMade.set(Number(pageN), Date.now()); // (its new picture, in the strip too)
        return result;
      },
      onLoadButtons: async (pageN) => {
        const [full, recordings] = await buttonsOf();
        const page = full.pages?.find((p) => Number(p.n) === Number(pageN));
        return { buttons: page?.a || [], tracks: recordings.items || [], size: page ? { width: page.w, height: page.h } : null };
      },
      onChangeButton: async (pageN, method, button, position) => {
        const url = `/api/books/${book.id}/buttons/${pageN}`;
        let d;
        if (method === 'DELETE') {
          const q = new URLSearchParams({ src: button.src, x: button.x, y: button.y });
          d = await api('DELETE', `${url}?${q}`);
        } else if (method === 'POST') d = await api('POST', url, { file: button.file, x: position.x, y: position.y });
        else d = await api('PUT', url, { src: button.src, from: [button.x, button.y], x: position.x, y: position.y });
        const page = (await all?.catch(() => null))?.[0]?.pages?.find((p) => Number(p.n) === Number(pageN));
        if (page) page.a = d.buttons || [];
        return d.buttons || [];
      },
      onAnalyze: (n, refresh, progress, instruction) => requestAILayout(book.id, n, refresh, progress, instruction),
      // The book's audio and video (as in its Settings): added here too; changed: its buttons are placed again.
      mediaPanel: (changed) => this.mediaBox(book, (...args) => { all = null; return changed?.(...args); }),
      // New audio with a natural voice (My audio): its sentences are chosen on the page; its form is shown in the window.
      onNewAudio: ({ page, sentences, host }) => this.app.recordings.createFromLayout({ book, page, sentences, host }),
      // pages: only these pages are made again (a finished book); null: the whole book.
      onSave: async (designs, pageAreas, reportProgress, pages = null) => {
        await saveDesigns(designs, pageAreas);
        if (pages && book.status === 'ready') {
          await this.makePages(book, pages, reportProgress);
          for (const k of pages) pageMade.set(Number(k), book.updated);
        } else if (!steps || book.status === 'ready') { // (made again: the page layouts stay open)
          await this.makeAll(book, options, n, { stayInLayouts: true, reportProgress });
          allMade();
        } else {
          // The first making of the book: its own step of the panel, with its progress; then on to the next one.
          const run = async () => {
            const build = this.wizardBuild(book);
            this.building = book.id;
            try {
              await this.makeAll(book, options, n, { stayInLayouts: true, reportProgress: (m) => { reportProgress?.(m); build.say(m); } });
              allMade();
              build.done(book.unread || []);
            } catch (err) { build.fail(err.message, () => run().catch(() => {})); throw err; } finally { if (this.building === book.id) this.building = null; }
          };
          await run();
        }
        sentencesChanged = true; // rebuilding boxes also replaces the reader's sentence document
        return true;
      },
    });
    if (loading.isConnected) { // (closed meanwhile: not opened again)
      put(layoutNode);
      if (book.status === 'ready') buttonsOf().catch(() => {}); // (asked now: the files of the Audio tab are there when it is opened)
    }
  }

  async designs(book, _sample, questions, n, { returnToReader = false } = {}) {
    return this.editLayouts(book, questions?.value?.() || book.importOptions, n, { returnToReader });
  }

  /** Make again only these pages of a finished book (the layout window stays open). */
  async makePages(book, pages, reportProgress, { quiet = false } = {}) {
    reportProgress?.(`Making page ${pages.join(', ')} again…`);
    await api('POST', `/api/books/${book.id}/make`, { pages });
    for (;;) {
      await new Promise((r) => { setTimeout(r, 500); });
      const j = await api('GET', `/api/books/${book.id}/job`);
      const job = j.job || {};
      if (job.state === 'error') throw new Error(job.error || 'The page could not be made.');
      if (job.state === 'done') {
        book.updated = j.book?.updated || Math.floor(Date.now() / 1000);
        if (job.unread?.length) toast(`${pagesSaid(job.unread)} could not be read in time: try again later (Read this page only).`);
        break;
      }
      reportProgress?.(`${job.stage || 'Making the page…'}${job.total > 1 ? ` (${Math.round((job.done / job.total) * 100)}%)` : ''}`);
    }
    this.app.forgetBook(book.id);
    reportProgress?.(`Page ${pages.join(', ')} made again. Your page layout is still open.`);
    if (!quiet) toast(pages.length === 1 ? `Page ${pages[0]} is updated.` : `${pages.length} pages are updated.`);
  }

  /** Make all the pages of the book (with these options: those of its last sample), then open it. */
  async makeAll(book, options, pageN = '1', { stayInLayouts = false, reportProgress = null } = {}) {
    const bar = stayInLayouts ? null : el('div', { class: 'rec-progress' }, el('div'));
    const stage = el('p', { class: 'hint' }, 'Starting…');
    const view = stayInLayouts ? null : el('div', { class: 'lib-form' }, el('h3', { class: 'lib-progress-title' }, book.title), bar, stage);
    if (!stayInLayouts) step(`Making the pages: ${book.title}`, view);
    const show = (frac, text) => {
      if (stayInLayouts) reportProgress?.(`${text}${frac < 1 ? ` (${Math.round(frac * 100)}%)` : ''}`);
      else { bar.firstChild.style.width = `${Math.round(frac * 100)}%`; stage.textContent = text; }
    };
    try {
      if (stayInLayouts) reportProgress?.('Saving the layout and rebuilding the book...');
      await api('POST', `/api/books/${book.id}/make`, options || {});
      for (;;) {
        await new Promise((r) => { setTimeout(r, 800); });
        const j = await api('GET', `/api/books/${book.id}/job`);
        if (j.status === 'ready') {
          if (stayInLayouts) Object.assign(book, { status: 'ready', updated: j.book?.updated || Math.floor(Date.now() / 1000), unread: j.job?.unread || [] });
          break;
        }
        if (j.status === 'error') throw new Error(j.error || 'The pages could not be made.');
        const job = j.job || {};
        show(job.total ? job.done / job.total : 0, job.stage || 'Making the pages…');
      }
    } catch (err) {
      if (stayInLayouts) throw err;
      view.replaceChildren(el('p', { class: 'form-msg' }, err.message),
        el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: () => { closeDialog(); this.setScope('mine'); } }, 'Close')));
      return;
    }
    if (stayInLayouts) {
      this.app.forgetBook(book.id);
      reportProgress?.('Book rebuilt. Your page layout is still open.');
      toast('The book is ready.');
      return true;
    }
    if (!view.isConnected) { this.changed(book.id); return; } // (closed meanwhile: it is in My books)
    closeDialog();
    toast('The book is ready.');
    this.scope = 'mine';
    store.set('libScope', 'mine');
    this.app.forgetBook(book.id);
    this.app.go(book.id, pageN || '1');
  }

  // ---------------------------------------------------------------- The steps of a new book: one panel (js/wizard.js)

  /** Put the page of a step in the panel (opened when there is none) and slide to it. */
  wizardAt(index, node, title) {
    if (!this.wiz?.open) {
      this.wiz = new Wizard(title || 'Add a book', { hidden: this.mayPrepare ? [] : ['prepare'] });
      this.wiz.canGo = (i) => this.wiz.filled(i) || (this.wiz.ctx?.book.status === 'ready' && i >= STEP.media)
        || (i === STEP.file && canReplacePdf(this.wiz.ctx?.book)); // (a finished PDF book: its file, replaced by a better copy)
      this.wiz.onGo = (i) => this.wizardGoto(i);
      // (closed while the book is being built: the server goes on; My books shows how far it is)
      this.wiz.onClose = () => { if (this.building) toast('The book goes on being built on the server. My books shows how far it is; open it there when it is ready.', 8000); };
    } else if (title) this.wiz.setTitle(title);
    this.wiz.put(index, node);
    this.wiz.show(index);
    return this.wiz;
  }

  /** The panel is for this book (its options): the steps already done are ticked. */
  wizardBook(book, options) {
    if (!this.wiz?.open) return;
    this.wiz.ctx = { book, options };
    this.wiz.markDone(STEP.file, ...(book.status === 'ready' ? [STEP.build] : []));
  }

  /** Open a step from the steps above (a step that has no page yet is made, when the book is made). */
  wizardGoto(i) {
    const w = this.wiz;
    if (!w?.open) return;
    if (i === STEP.layout && w.stale?.delete(i)) { this.editLayouts(w.ctx.book, w.ctx.options); return; } // (new pictures of the pages)
    if (w.filled(i)) { w.show(i); return; }
    if (w.ctx?.book.status !== 'ready') return;
    if (i === STEP.file) { if (canReplacePdf(w.ctx.book)) this.wizardFile(); return; }
    if (i === STEP.media) this.wizardMedia(); else if (i === STEP.voice) this.wizardVoice();
    else if (i === STEP.prepare) this.wizardPrepare(); else if (i === STEP.done) this.wizardDone();
  }

  /** Previous: the step before (the build step is skipped when the book was made before). */
  wizardBack(i) {
    const k = this.wiz.near(i, -1);
    this.wiz.show(k === STEP.build && !this.wiz.filled(STEP.build) ? STEP.layout : k);
  }

  /** May this user get whole books ready on the server (their translations and voices)? An admin. */
  get mayPrepare() { return !!this.user?.admin; }

  /** The guide of step 2, above the page layouts of a book not built yet: what the step is for, and what to do. */
  layoutGuide() {
    const guide = el('div', { class: 'layout-guide', role: 'note' },
      el('p', {}, el('b', {}, 'Check the pages (optional). '),
        'Boxes show where the text is; numbers, the reading order. Fix a wrong box, then press ',
        el('b', {}, 'Apply changes & build the book'), ': step 3 reads every page and goes on by itself.'),
      el('button', { class: 'link-btn', type: 'button', title: 'Hide this note', onclick: () => {
        guide.closest('.design-editor')?.classList.remove('has-steps'); // (its rows as without a guide)
        guide.remove();
        store.set('layoutGuideHidden', true);
      } }, 'Hide'));
    return store.get('layoutGuideHidden', false) ? null : guide;
  }

  /** Step 3: the making of the book (its progress); {say, done(unread pages), fail(message, again)}. */
  wizardBuild() {
    const bar = el('div', { class: 'rec-progress offline-progress busy' }, el('div'));
    const stage = el('p', { class: 'hint', role: 'status' }, 'Starting…');
    const note = el('p', { class: 'hint wizard-note', 'aria-live': 'polite' });
    const buttons = el('div', { class: 'form-buttons' });
    this.wizardAt(STEP.build, el('div', { class: 'lib-form wizard-page' }, el('h3', { class: 'lib-progress-title' }, 'Building the book'),
      el('p', { class: 'hint' }, 'Every page is read and saved, a few pages at a time. A long book takes a long time: the time left is shown below. ',
        'You can close this window: the book goes on being built on the server, and My books shows how far it is. ',
        'When it is ready, the next step opens by itself.'), bar, stage, note, buttons));
    const back = el('button', { class: 'btn', type: 'button', dataset: { act: 'back' }, onclick: () => this.wiz.show(STEP.layout) }, 'Previous');
    const next = () => el('button', { class: 'btn primary', type: 'button', dataset: { act: 'next' }, onclick: () => this.wizardGoto(STEP.media) }, 'Next: audio & video');
    const wiz = this.wiz;
    return {
      say: (message) => {
        const pct = /\((\d+)%\)/.exec(message);
        bar.classList.toggle('busy', !pct); bar.classList.toggle('offline-progress', !pct);
        bar.firstChild.style.width = pct ? `${pct[1]}%` : '';
        stage.textContent = message;
      },
      done: (unread = []) => {
        bar.classList.remove('busy', 'offline-progress'); bar.firstChild.style.width = '100%';
        stage.textContent = 'The book is ready.';
        if (!wiz.open) return;
        wiz.markDone(STEP.build);
        buttons.replaceChildren(back, el('span', { class: 'push' }), next());
        if (unread.length) { // (something to do: told here, and the panel stays on this step)
          note.classList.add('form-msg');
          note.textContent = `${pagesSaid(unread)} could not be read in time (a big picture, or the server was busy): `
            + `${unread.length === 1 ? 'its' : 'their'} words are missing. To read ${unread.length === 1 ? 'it' : 'them'} again: Previous → `
            + `page ${unread[0]} → Read tab → “Read this page only”. Or go on, and do it later.`;
          return;
        }
        note.textContent = 'Next: audio and video (optional)…';
        setTimeout(() => {
          if (!wiz.open || wiz.index !== STEP.build) return; // (closed, or another step opened meanwhile)
          this.wizardGoto(STEP.media);
          toast('The book is built. Step 4: add its audio and video, or press Next to skip.');
        }, 1500);
      },
      fail: (message, again) => {
        bar.classList.remove('busy', 'offline-progress');
        stage.textContent = `The book could not be made: ${message}`;
        stage.classList.add('form-msg');
        note.textContent = 'Press Try again. The pages read already are kept, so it goes faster. If it fails again, send this message to the website’s admin.';
        buttons.replaceChildren(back, el('span', { class: 'push' }),
          again ? el('button', { class: 'btn primary', type: 'button', dataset: { act: 'again' }, onclick: again }, 'Try again') : null);
      },
    };
  }

  /** Step 1 of a finished PDF book (from its page layouts): its file, which a clearer copy of it can replace. */
  wizardFile() {
    const w = this.wiz, { book } = w.ctx;
    const box = this.betterPdfBox(book, { done: () => { (w.stale ??= new Set()).add(STEP.layout); this.changed(book.id); } });
    w.put(STEP.file, wizardPage({ title: 'The file',
      text: `“${book.title}” is made from a PDF. You can put a clearer copy of the same PDF in its place; then press Next to see the new pages.`,
      content: [box], next: () => this.wizardGoto(STEP.layout), nextLabel: 'Next: check the pages' }));
    w.show(STEP.file);
  }

  /** Step 4: the audio and video of the book (the recordings that go with its pages). */
  wizardMedia() {
    const { book } = this.wiz.ctx;
    if (!this.wiz.filled(STEP.media)) {
      this.wiz.put(STEP.media, wizardPage({ title: 'Audio and video',
        text: 'Optional. Add the recordings that go with the book (a folder or files of MP3, MP4 …). They are matched to its pages and shown as buttons on them. You can skip this and add them later in the book’s Settings.',
        content: [this.mediaBox(book)], back: () => this.wizardBack(STEP.media), next: () => this.wizardGoto(STEP.voice), nextLabel: 'Next: voice and sharing' }));
    }
    this.wiz.show(STEP.media);
  }

  /** Step 5: the voice of the book (its audio for every reader) and who may see it. */
  wizardVoice() {
    const { book } = this.wiz.ctx;
    if (!this.wiz.filled(STEP.voice)) {
      const here = el('div', { class: 'wizard-here' }); // (the settings of the book, in this page)
      // The book's audio is made here, in this page (the book is opened behind this panel; its progress is shown here): the panel stays open.
      const audioBar = el('div', { class: 'rec-progress', hidden: true }, el('div'));
      const audioSay = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
      const makeAudio = async (button) => {
        button.disabled = true; audioBar.hidden = false; audioSay.classList.remove('form-msg'); audioSay.textContent = 'Opening the book…';
        let watch = null;
        try {
          if (this.app.book?.id !== book.id) { await this.app.go(book.id, '1'); await this.app.pageReady; }
          const source = $('#offline-status'), fill = $('#offline-progress')?.firstElementChild;
          const share = $('#offline-share');
          if (share && this.app.book?.canEdit) share.checked = true; // (every reader hears it)
          const mirror = () => { audioSay.textContent = source.textContent; audioBar.firstChild.style.width = fill?.style.width || ''; };
          watch = new MutationObserver(mirror);
          watch.observe(source, { childList: true, characterData: true, subtree: true });
          if (fill) watch.observe(fill, { attributes: true, attributeFilter: ['style'] });
          await this.app.recordings.generateOfflineVoice(speech.currentVoice('en'), 'book');
          mirror();
        } catch (err) { audioSay.classList.add('form-msg'); audioSay.textContent = err.message || 'The audio could not be made.'; } finally {
          watch?.disconnect(); button.disabled = false;
        }
      };
      this.wiz.put(STEP.voice, wizardPage({ title: 'Voice and sharing',
        text: 'Optional. The book is read aloud by the voice of each reader’s device. To give every reader the same natural voice — also on a phone that has none — make the book’s audio: it is kept with the book.',
        content: [el('div', { class: 'wizard-actions' },
          el('button', { class: 'btn primary', type: 'button', onclick: (e) => makeAudio(e.currentTarget) }, 'Make the book’s audio'),
          el('button', { class: 'btn', type: 'button', onclick: () => this.settings(book, { into: (form) => here.replaceChildren(form), done: () => here.replaceChildren() }) },
            'Settings and sharing (public or private, licence)')), audioBar, audioSay, here],
        back: () => this.wizardBack(STEP.voice), next: () => this.wizardGoto(this.wiz.near(STEP.voice)),
        nextLabel: this.mayPrepare ? 'Next: translations & voices' : 'Next: finish' }));
    }
    this.wiz.show(STEP.voice);
  }

  /**
   * An admin's step: the whole book got ready on the server (web/prepare.py) for every reader: every sentence and
   * every word translated into the languages chosen, and read aloud by up to three voices. It runs on the server
   * (the window may be closed); this page shows how far it is.
   */
  wizardPrepare() {
    const { book } = this.wiz.ctx;
    if (!this.wiz.filled(STEP.prepare)) {
      const box = el('div', { class: 'prep' }, el('p', { class: 'hint' }, 'Loading…'));
      this.wiz.put(STEP.prepare, wizardPage({ title: 'Translations & voices for every reader',
        text: 'Get the whole book ready on the server: every sentence and every word translated, and read aloud by up to three voices. '
          + 'Readers then get them at once, also on a phone or a slow connection. It runs on the server: you can close this window.',
        content: [box], back: () => this.wizardBack(STEP.prepare), next: () => this.wizardGoto(STEP.done), nextLabel: 'Next: finish' }));
      this.prepareBox(book, box).catch((err) => box.replaceChildren(el('p', { class: 'form-msg', role: 'alert' }, err.message)));
    }
    this.wiz.show(STEP.prepare);
  }

  /** The choices and the progress of a book got ready on the server (an admin), in box. */
  async prepareBox(book, box) {
    const url = `/api/books/${book.id}/prepare`;
    const [first, langs, enVoices, zhVoices] = await Promise.all([api('GET', url), api('GET', '/api/tr-languages'),
      api('GET', '/api/voices?lang=en').catch(() => []), api('GET', '/api/voices?lang=zh').catch(() => [])]);
    let s = first;
    const own = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' }[book.language] || book.language || 'en';
    const online = (list, lang) => (Array.isArray(list) ? list : []).filter((v) => /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$/.test(v.id))
      .sort((a, b) => (lang === 'zh' ? (b.locale === 'zh-CN') - (a.locale === 'zh-CN') : (b.locale === 'en-US') - (a.locale === 'en-US')) || a.locale.localeCompare(b.locale) || a.name.localeCompare(b.name));
    const chosen = s.choice || { langs: [], voices: { en: ['en-US-AriaNeural'], ...(s.counts.chinese ? { zh: ['zh-CN-XiaoxiaoNeural'] } : {}) },
      sentences: true, words: true, readTranslations: false };
    const n = (x) => Number(x || 0).toLocaleString();

    // The languages to translate into: a box each (the book's own language is not one of them).
    const langBoxes = (Array.isArray(langs) ? langs : []).filter((l) => l.code !== own).map((l) => ({ code: l.code,
      input: el('input', { type: 'checkbox', value: l.code, checked: chosen.langs.includes(l.code), dataset: { prepLang: l.code } }), l }));
    const langCount = el('span', { class: 'prep-count' });
    const find = el('input', { type: 'search', class: 'input prep-find', placeholder: 'Find a language…', 'aria-label': 'Find a language' });
    const langList = el('div', { class: 'prep-langs' }, ...langBoxes.map(({ input, l }) => el('label', { class: 'check', title: l.native },
      input, ` ${l.name}`)));
    find.addEventListener('input', () => {
      const q = find.value.trim().toLowerCase();
      langList.querySelectorAll('label').forEach((label, i) => { const l = langBoxes[i].l; label.hidden = !!q && !`${l.name} ${l.native} ${l.code}`.toLowerCase().includes(q); });
    });

    // Up to three voices of each language the book is in (the voice of each round reads English, its Chinese one Chinese).
    const hear = (select) => el('button', { class: 'icon-btn small', type: 'button', title: 'Hear this voice', 'aria-label': 'Hear this voice', html: icon('play'),
      onclick: () => { if (select.value) new Audio(`/api/voice-sample?voice=${encodeURIComponent(select.value)}`).play().catch(() => toast('The voice could not be played.')); } });
    const voiceRow = (lang, list, name) => {
      const voices = online(list, lang);
      const selects = Array.from({ length: s.maxVoices || 3 }, (_, i) => {
        const select = el('select', { class: 'select', dataset: { prepVoice: `${lang}${i}` }, 'aria-label': `${name} voice ${i + 1}` },
          i || (s.choice && !chosen.voices?.[lang]?.length) ? el('option', { value: '' }, '— none —') : null,
          ...voices.map((v) => el('option', { value: v.id }, `${v.name} · ${v.locale}${v.gender ? ` · ${v.gender}` : ''}`)));
        const id = chosen.voices?.[lang]?.[i] || '';
        if (s.choice && id && !voices.some((v) => v.id === id)) select.add(new Option(id, id));
        select.value = id;
        if (!s.choice && !i && !select.value && voices[0]) select.value = voices[0].id;
        return select;
      });
      return { lang, selects, node: el('div', { class: 'prep-voice-row' }, el('b', {}, name),
        ...selects.map((select, i) => el('span', { class: 'prep-voice' }, el('small', { class: 'hint' }, `Voice ${i + 1}`), select, hear(select)))) };
    };
    const rows = [voiceRow('en', enVoices, 'English'), ...(s.counts.chinese ? [voiceRow('zh', zhVoices, 'Chinese')] : [])];
    const check = (on, text, key) => { const input = el('input', { type: 'checkbox', checked: on, dataset: { prep: key } }); return { input, node: el('label', { class: 'check' }, input, ` ${text}`) }; };
    const sentences = check(chosen.sentences !== false, 'Every sentence', 'sentences');
    const words = check(chosen.words !== false, 'Every word', 'words');
    const readTr = check(!!chosen.readTranslations, 'Read the translations of the sentences aloud too', 'readTranslations');

    const choice = () => ({ langs: langBoxes.filter((b) => b.input.checked).map((b) => b.code),
      voices: Object.fromEntries(rows.map((r) => [r.lang, [...new Set(r.selects.map((x) => x.value).filter(Boolean))]])),
      sentences: sentences.input.checked, words: words.input.checked, readTranslations: readTr.input.checked });
    // About how much it is (as web/prepare.py estimates it).
    const guess = el('p', { class: 'hint prep-guess', 'aria-live': 'polite' });
    const estimate = () => {
      const c = choice(), k = s.counts, r = s.rates || {};
      const rounds = Math.max(0, ...rows.map((row) => c.voices[row.lang].length));
      let sounds = rounds * ((c.sentences ? k.sentences : 0) + (c.words ? k.words : 0));
      let kb = rounds * ((c.sentences ? k.sentences * r.sentenceKb : 0) + (c.words ? k.words * r.wordKb : 0));
      if (c.readTranslations && c.sentences) { sounds += c.langs.length * k.translations; kb += c.langs.length * k.translations * r.translationKb; }
      const hours = (sounds * r.secondsEach) / r.atOnce / 3600 + (c.langs.length * k.translations) / 4000;
      langCount.textContent = c.langs.length ? `(${c.langs.length} chosen)` : '(none chosen)';
      const mb = Math.round(kb / 1024), h = Math.round(hours);
      guess.textContent = `${c.langs.length} language${c.langs.length === 1 ? '' : 's'} to translate into; about ${n(sounds)} sounds `
        + `(${mb < 1 ? 'less than 1 MB' : `about ${n(mb)} MB`} on the server), `
        + `${hours < 1 ? 'less than an hour' : `about ${h} hour${h === 1 ? '' : 's'}`}. `
        + `Free space on the server: ${n(Math.round(s.freeMb / 1024))} GB.`;
    };
    box.addEventListener('change', estimate);

    // How far it is: a bar for each part.
    const say = el('p', { class: 'hint prep-say', role: 'status', 'aria-live': 'polite' });
    const bars = el('div', { class: 'prep-steps' });
    const kept = el('p', { class: 'hint' });
    const start = el('button', { class: 'btn primary', type: 'button', dataset: { act: 'prepare-start' } }, 'Start');
    const stopBtn = el('button', { class: 'btn', type: 'button', dataset: { act: 'prepare-stop' }, hidden: true }, 'Stop');
    const remove = el('button', { class: 'btn danger-btn', type: 'button', dataset: { act: 'prepare-remove' },
      title: 'Remove the voices of this book from the server (its translations stay)' }, 'Remove its voices from the server');
    const running = () => s.state === 'working' || s.state === 'waiting';
    const draw = () => {
      start.hidden = running();
      stopBtn.hidden = !running();
      start.textContent = s.state === 'stopped' ? 'Go on' : s.state === 'done' ? 'Start again (only what is missing)' : 'Start';
      remove.hidden = running() || !s.kept?.files;
      kept.textContent = s.kept?.files ? `On the server now: ${n(s.kept.files)} sounds of this book (${s.kept.mb} MB).` : '';
      say.textContent = s.error ? `${s.stage || ''} ${s.error}` : s.stage || 'Choose what to get ready, then press Start.';
      say.classList.toggle('form-msg', !!s.error);
      bars.replaceChildren(...(s.steps || []).map((st) => {
        const pending = running() && !st.done && !st.failed && st.total && s.kept?.files;
        const pct = st.total ? Math.min(100, Math.floor((st.done / st.total) * 100)) : 100;
        return el('div', { class: 'prep-step', dataset: { step: st.key } },
          el('div', { class: 'prep-step-head' }, el('span', {}, st.name),
            el('span', { class: 'hint' }, pending ? 'Awaiting saved count' : `${n(st.done)} of ${n(st.total)}${st.failed ? ` · ${n(st.failed)} not made` : ''}`)),
          pending ? null : el('div', { class: 'rec-progress' }, el('div', { style: `width:${pct}%` })),
          st.message && st.failed ? el('small', { class: 'hint' }, st.message) : null);
      }));
    };
    let timer = 0;
    const watch = () => {
      clearTimeout(timer);
      if (!running()) return;
      timer = setTimeout(async () => {
        if (!box.isConnected) return; // (the window was closed: it goes on, on the server)
        const before = s;
        try {
          const latest = await api('GET', url);
          if (s !== before) return;
          s = latest;
          draw();
        } catch {
          if (s !== before) return;
          say.textContent = 'Reconnecting to the server… Showing the last known progress.';
        }
        watch();
      }, 2000);
    };
    start.addEventListener('click', async () => {
      start.disabled = true;
      try { s = await api('POST', url, choice()); draw(); watch(); refreshQueue(); } catch (err) { say.textContent = err.message; say.classList.add('form-msg'); } finally { start.disabled = false; }
    });
    stopBtn.addEventListener('click', async () => { try { s = await api('POST', `${url}/stop`); draw(); watch(); refreshQueue(); } catch (err) { toast(err.message); } });
    remove.addEventListener('click', async () => {
      if (!confirm(`Remove the ${n(s.kept.files)} sounds of “${book.title}” from the server? Its translations stay.`)) return;
      try { s = await api('DELETE', url); draw(); refreshQueue(); toast('The voices of this book were removed from the server.'); } catch (err) { toast(err.message); }
    });

    const queueTitle = el('summary', {}, 'Preparation queue');
    const queueList = el('div', { class: 'prep-queue' });
    const queueNote = el('p', { class: 'hint' });
    const queue = el('details', { class: 'prep-part', open: true }, queueTitle,
      el('p', { class: 'hint' }, 'One book can translate while another generates audio. Times exclude waiting and provider delays.'),
      queueNote, queueList);
    let queueTimer, revision = 0;
    const refreshQueue = async () => {
      clearTimeout(queueTimer);
      const request = ++revision;
      try {
        const jobs = await api('GET', '/api/books/prepare-queue');
        if (request !== revision || !box.isConnected) return;
        // An admin may have resumed this book from a different tab.
        if (!running() && jobs.some((j) => j.id === book.id && ['working', 'waiting'].includes(j.state))) {
          const before = s;
          const latest = await api('GET', url);
          if (request !== revision || !box.isConnected) return;
          if (s === before) { s = latest; draw(); watch(); }
        }
        queueTitle.textContent = 'Preparation queue · ' + jobs.length;
        queueNote.textContent = jobs.length ? '' : 'No books running, waiting or paused.';
        queueNote.hidden = !!jobs.length;
        const active = document.activeElement;
        const focus = queueList.contains(active) && active.dataset.action;
        queueList.replaceChildren(...jobs.map((job) => {
          const paused = ['paused', 'error'].includes(job.state);
          const lane = job.lane === 'voice' ? 'Voices' : 'Translation';
          const label = job.position ? 'Waiting #' + job.position : ({
            working: 'Running', pausing: 'Pausing…', paused: 'Paused', error: 'Needs attention',
          })[job.state];
          const percent = job.total ? Math.min(100, Math.floor(job.done * 100 / job.total)) : 0;
          const mins = Math.max(1, Math.ceil(job.seconds / 60));
          const time = mins < 60 ? mins + ' min' : Math.floor(mins / 60) + ' h ' + mins % 60 + ' min';
          const action = (key, text) => el('button', { type: 'button', class: 'btn',
            dataset: { action: job.id + '-' + key }, 'aria-label': text + ' · ' + job.title,
            onclick: async (event) => {
              event.currentTarget.disabled = true;
              try {
                const result = await api('POST', '/api/books/' + job.id + '/prepare/' + key);
                if (job.id === book.id) { s = result; draw(); watch(); }
              } catch (err) { toast(err.message); }
              refreshQueue();
            } }, text);
          return el('div', { class: 'prep-job', dataset: { state: job.state } },
            el('div', { class: 'prep-job-head' }, el('strong', {}, job.title + (job.id === book.id ? ' · This book' : '')),
              el('span', {}, lane + ' · ' + label)),
            el('progress', { max: 100, value: percent, 'aria-label': job.title }),
            el('div', { class: 'hint' }, percent + '% · ' + n(job.done) + ' / ' + n(job.total) + ' items' +
              (job.seconds ? ' · About ' + time + ' left' : '')),
            !job.position && el('div', { class: 'hint' }, job.stage),
            job.state !== 'pausing' && el('div', { class: 'wizard-actions' },
              paused ? action('resume', 'Resume') : action('stop', 'Pause'),
              job.position > 1 && action('priority', 'Move to front')));
        }));
        if (focus) queueList.querySelector('[data-action="' + focus + '"]')?.focus({ preventScroll: true });
      } catch {
        if (request !== revision) return;
        queueNote.hidden = false;
        queueNote.textContent = 'Could not refresh the queue. Retrying…';
      }
      if (box.isConnected) queueTimer = setTimeout(refreshQueue, 5000);
    };
    const c = s.counts;
    box.replaceChildren(
      queue,
      el('p', { class: 'prep-book' }, `This book: ${n(c.pages)} pages with text, ${n(c.sentences)} sentences, ${n(c.words)} different words.`),
      el('details', { class: 'prep-part', open: true }, el('summary', {}, 'Translations ', langCount),
        find, langList),
      el('details', { class: 'prep-part', open: true }, el('summary', {}, 'Voices that read aloud'),
        ...rows.map((r) => r.node),
        el('p', { class: 'hint' }, 'Voice 1 is the one readers hear unless they choose another (Settings → Voice → Website voices). '
          + 'The voices are used where a device has no voice of its own, as on many phones.')),
      el('div', { class: 'prep-what' }, el('b', {}, 'For: '), sentences.node, words.node, readTr.node),
      guess,
      el('div', { class: 'wizard-actions' }, start, stopBtn, remove),
      say, bars, kept);
    estimate();
    draw();
    watch();
    refreshQueue();
  }

  /** Step 6: the book is ready. Finish opens it; the steps above stay open to change the layouts again. */
  wizardDone() {
    if (!this.wiz.filled(STEP.done)) {
      this.wiz.put(STEP.done, wizardPage({ title: 'Your book is ready',
        text: 'Press Finish to open the book. Changed your mind? Click “Check the pages” above to change the page layouts again: only the pages you change are made again.',
        back: () => this.wizardBack(STEP.done), next: () => this.wizardFinish(), nextLabel: 'Finish' }));
    }
    this.wiz.show(STEP.done);
  }

  /** The last step is done: the panel closes and the book opens. */
  async wizardFinish() {
    const book = this.wiz?.ctx?.book;
    closeDialog();
    if (!book || this.app.book?.id === book.id) return; // (opened from the book being read: back to it)
    this.scope = 'mine'; store.set('libScope', 'mine');
    this.app.forgetBook(book.id);
    await this.app.go(book.id, '1');
  }

  /** An unfinished book (PDF, photos): check its sample (or the one being made), or make one. */
  async resume(b) {
    const s = await api('GET', `/api/books/${b.id}/preview`).catch(() => null);
    if (s?.state === 'working') this.sample(b, b.importOptions, { start: false, openLayouts: true });
    else if (s?.state === 'ready') this.editLayouts(b, s.options || b.importOptions);
    else this.sample(b, b.importOptions, { openLayouts: true });
  }

  // ---------------------------------------------------------------- A book's settings, sharing it

  /** into(form): the form is put there (a page of the steps' panel), done() when it is closed; else it is a dialog. */
  async settings(b, { into = null, done = null } = {}) {
    const leave = () => { if (into) done?.(); else closeDialog(); };
    this.branchList ??= await api('GET', '/api/branches').catch(() => null); // (opened in a book, the library not seen yet)
    const lic = this.me.licenses || {};
    const f = (v) => el('input', { type: 'text', class: 'input', value: v || '', maxlength: 300 });
    const title = f(b.title), author = f(b.author), source = f(b.source);
    const about = el('textarea', { class: 'input', rows: 3, maxlength: 600 });
    about.value = b.about || '';
    const place = this.branchField(b.branch);
    const pub = el('input', { type: 'checkbox', checked: b.visibility === 'public', disabled: b.status !== 'ready' });
    const license = el('select', { class: 'select' }, el('option', { value: '' }, 'Choose the licence…'),
      ...Object.entries(lic).map(([k, name]) => el('option', { value: k, selected: k === b.license }, name)));
    const rights = el('input', { type: 'checkbox', checked: b.visibility === 'public' });
    const share = el('div', { class: 'share-box' },
      el('label', { class: 'field' }, el('span', {}, 'Licence'), license),
      el('label', { class: 'check' }, rights,
        ' I confirm that I may share this with everyone: it is my own work, in the public domain, or under a licence that allows sharing.'),
      el('label', { class: 'field' }, el('span', {}, 'Where it comes from (a link, for others to check the licence)'), source));
    const syncShare = () => { share.hidden = !pub.checked; };
    pub.addEventListener('change', syncShare);
    syncShare();
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const status = b.status === 'ready' ? null
      : el('p', { class: b.status === 'error' ? 'form-msg' : 'hint' }, b.status === 'error' ? `The pages could not be made: ${b.error}`
        : b.status === 'new' ? 'This book is not finished: its pages are not made yet.' : 'The pages are being made…');
    const form = el('form', { class: 'lib-form' },
      status,
      el('label', { class: 'field' }, el('span', {}, 'Title'), title),
      el('label', { class: 'field' }, el('span', {}, 'Author'), author),
      place.node,
      el('label', { class: 'field' }, el('span', {}, 'About this book (optional)'), about),
      b.status === 'ready' ? this.mediaBox(b) : null,
      b.status === 'ready' && b.kind === 'pdf' ? this.betterPdfBox(b) : null,
      el('label', { class: 'check share-toggle' }, pub, el('b', {}, ' Share with everyone'), ' — it appears in the public library'),
      share,
      b.hidden ? el('p', { class: 'form-msg' }, 'An admin has hidden this book after a report. Only you can see it.') : null,
      msg,
      el('div', { class: 'form-buttons' },
        el('button', { class: 'btn danger-btn', type: 'button', html: `${icon('trash')}Delete`, onclick: () => this.remove(b) }),
        b.status === 'ready' && (b.pdf || b.kind === 'images') ? el('button', { class: 'btn', type: 'button', onclick: () => this.editLayouts(b, b.importOptions) }, 'Edit page boxes and reprocess') : null,
        ['new', 'error'].includes(b.status) && b.kind !== 'text'  // change how they are made, with a sample
          ? el('button', { class: 'btn', type: 'button', onclick: () => this.resume(b) }, b.sample ? 'Edit page boxes' : 'Review page boxes') : null,
        b.status === 'error' && b.kind === 'text' ? el('button', { class: 'btn', type: 'button', onclick: () => this.makeAgain(b) }, 'Try again') : null,
        b.pdf ? el('a', { class: 'btn pdf-download', href: b.pdf, download: '', title: 'The book’s PDF, with the pictures you replaced' }, 'Download the PDF') : null,
        el('span', { class: 'push' }),
        el('button', { class: 'btn', type: 'button', onclick: leave }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'submit' }, 'Save')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = '';
      const body = { title: title.value, author: author.value, ...place.value(), about: about.value, source: source.value,
        visibility: pub.checked ? 'public' : 'private', license: pub.checked ? license.value : b.license };
      if (pub.checked) {
        if (!license.value) { msg.textContent = 'Choose the licence of the book.'; return; }
        if (!rights.checked) { msg.textContent = 'Please confirm that you may share it.'; return; }
        body.rights = true;
      }
      try {
        await api('PUT', `/api/books/${b.id}`, body);
      } catch (err) { msg.textContent = err.message; return; }
      leave();
      toast(pub.checked ? 'Saved. The book is in the public library.' : 'Saved.');
      this.changed(b.id);
    });
    if (into) into(form); else openDialog(`Settings: ${b.title}`, form);
  }

  /**
   * A finished book's PDF replaced by a better copy of the same book (a clearer scan, the same pages):
   * only the pictures of its pages are drawn again, as big as before — its text and corrections, play
   * buttons, scripts, layouts and the pictures replaced stay as they are (server: library.replace_pdf).
   * In the book's Settings, in its menu in My books (betterPdf: a dialog), and in step 1 of its steps.
   */
  betterPdf(b) {
    openDialog(`Replace the PDF: ${b.title}`, el('div', { class: 'lib-form better-pdf-dialog' },
      this.betterPdfBox(b, { done: () => { if (this.isOpen) this.render(); } })));
  }

  betterPdfBox(b, { done = null } = {}) {
    const input = el('input', { type: 'file', accept: 'application/pdf,.pdf', hidden: true });
    const bar = el('div', { class: 'rec-progress', hidden: true }, el('div'));
    const say = el('p', { class: 'hint', 'aria-live': 'polite' },
      'Have a clearer copy of the same PDF? Put it in place of this one: only the pictures of the pages change. '
      + 'The text and your corrections, the play buttons, the scripts and the page layouts stay as they are. It must have the same pages.');
    const go = el('button', { class: 'btn better-pdf', type: 'button', onclick: () => input.click() }, 'Replace the PDF with a better copy…');
    const at = (frac, text) => { bar.hidden = false; bar.firstChild.style.width = `${Math.round(frac * 100)}%`; say.textContent = text; };
    input.addEventListener('change', async () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      if (!confirm(`Put “${file.name}” in place of the PDF of “${b.title}”?

Every page’s picture is drawn again from it. Nothing else changes.`)) return;
      go.disabled = true; say.classList.remove('form-msg');
      try {
        const d = await upload(`/api/books/${b.id}/source/better-pdf`, file, (x) => at(x, `Sending the PDF: ${Math.round(x * 100)}%`));
        for (;;) {
          await new Promise((r) => { setTimeout(r, 800); });
          const j = await api('GET', `/api/books/${b.id}/job`);
          const job = j.job || {};
          if (job.state === 'error') throw new Error(job.error || 'The pages could not be drawn again.');
          if (job.state === 'done') {
            Object.assign(b, j.book || {});
            const link = go.closest('form')?.querySelector('.pdf-download');
            if (link && b.pdf) link.href = b.pdf;
            break;
          }
          at(job.total ? job.done / job.total : 0, job.stage || 'Drawing the pages again…');
        }
        bar.hidden = true;
        say.textContent = `Done: ${d.pages === 1 ? 'the page is' : `the ${d.pages} pages are`} drawn from the new PDF. Everything else is as it was.`;
        this.app.forgetBook(b.id);
        if (this.app.book?.id === b.id) this.app.reloadBook();
        done?.();
        toast('The new PDF is in the book.');
      } catch (err) {
        bar.hidden = true; say.classList.add('form-msg'); say.textContent = err.message;
      }
      go.disabled = false;
    });
    return el('div', { class: 'media-box better-pdf-box' }, el('h4', {}, 'The PDF'), say, bar, el('div', { class: 'form-buttons' }, go), input);
  }

  /**
   * A book's audio and video (web/tracks.py): a folder of them (or some files) added, each with a
   * play button where its number is printed on the pages ("⊙1.26" → …_1.26.mp3); taken out again.
   */
  mediaBox(b, onChanged = null) {
    const MEDIA = /\.(mp3|m4a|wav|ogg|mp4|webm)$/i;
    const state = el('p', { class: 'hint', 'aria-live': 'polite' }, '…');
    const bar = el('div', { class: 'rec-progress', hidden: true }, el('div'));
    const folder = el('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true });
    const files = el('input', { type: 'file', multiple: true, accept: 'audio/*,video/*,.mp3,.m4a,.wav,.ogg,.mp4,.webm', hidden: true });
    const buttons = [
      el('button', { class: 'btn media-add-folder', type: 'button', onclick: () => folder.click() }, 'Add a folder…'),
      el('button', { class: 'btn primary media-add-files', type: 'button', onclick: () => files.click() }, 'Add files…'),
      el('button', { class: 'btn danger-btn', type: 'button', hidden: true, onclick: () => removeAll() }, 'Take them all out'),
      el('button', { class: 'btn', type: 'button', hidden: true, title: 'Look again on every page for the number of each recording (⊙1.26, 15-4 beside a loudspeaker, or a word list’s 121 等到) and put its play button there',
        onclick: async (e) => {
          const button = e.currentTarget; button.disabled = true; state.textContent = 'Putting their buttons on the pages…';
          try { show(await api('POST', `/api/books/${b.id}/tracks/place`)); changed(); } catch (err) { state.textContent = err.message; }
          button.disabled = false;
        } }, 'Put their buttons on the pages again')];
    // Their scripts, written by speech recognition (transcription.py: ElevenLabs or this computer): every file's
    // state is shown; some or all can be written, paused, continued or cancelled.
    let items = [], canTranscribe = false, polling = null;
    const picked = new Set(); // (the files ticked: their file names)
    const LABEL = { done: 'Written', running: 'Writing…', queued: 'Waiting', paused: 'Paused', error: 'Failed', idle: 'Not written yet' };
    const sum = el('p', { class: 'media-script-sum', 'aria-live': 'polite' });
    const overallBar = el('div', { class: 'media-script-overall', role: 'progressbar', 'aria-label': 'Scripts written' }, el('div'));
    const list = el('ul', { class: 'media-script-list' });
    const selectAll = el('input', { type: 'checkbox', 'aria-label': 'Choose all the recordings' });
    const selectAllText = el('span', {}, 'Choose all');
    selectAll.addEventListener('change', () => { picked.clear(); if (selectAll.checked) items.forEach((i) => picked.add(i.file)); renderScripts(); });
    const goSel = el('button', { class: 'btn primary', type: 'button', onclick: () => transcribeSome([...picked]) }, 'Transcribe the chosen');
    const goAll = el('button', { class: 'btn', type: 'button', onclick: () => transcribeSome(null) }, 'Transcribe all not written');
    const pauseBtn = el('button', { class: 'btn', type: 'button', onclick: () => stopSome(true) }, 'Pause');
    const resumeBtn = el('button', { class: 'btn', type: 'button', onclick: () => transcribeSome(items.filter((i) => i.transcript?.state === 'paused' && (!picked.size || picked.has(i.file))).map((i) => i.file)) }, 'Continue');
    const cancelBtn = el('button', { class: 'btn danger-btn', type: 'button', onclick: () => stopSome(false) }, 'Cancel');
    const note = el('p', { class: 'hint media-script-note' });
    // Who writes the scripts (ElevenLabs, OpenAI or this computer): shown here, and asked before it starts. The settings open in this page, not in a window over it.
    const ENGINES = [['eleven', 'ElevenLabs', 'on the internet; each hour of sound costs some of your ElevenLabs credits'],
      ['openai', 'OpenAI Whisper', 'on the internet; it costs a few cents for each hour of sound'],
      ['local', 'This computer (Whisper)', 'free and without internet, but slow']];
    let speechInfo = null;
    const speechHere = el('div', { class: 'speech-here' });
    const engineSel = el('select', { class: 'select', 'aria-label': 'Who writes the scripts' }, ...ENGINES.map(([k, name]) => el('option', { value: k }, name)));
    const engineNote = el('span', { class: 'hint' });
    const engineRow = el('div', { class: 'media-engine' }, el('label', { class: 'media-engine-label' }, el('b', {}, 'Written by: '), engineSel), engineNote);
    const engineInfo = () => ENGINES.find(([k]) => k === (speechInfo?.engine || 'eleven')) || ENGINES[0];
    const drawEngine = () => {
      if (!speechInfo) return;
      engineSel.value = engineInfo()[0];
      engineSel.disabled = !speechInfo.owner;
      const missing = { eleven: !speechInfo.ready && 'no ElevenLabs key yet', openai: !speechInfo.openaiReady && 'no OpenAI key yet', local: !speechInfo.local && 'Whisper is not installed' }[engineInfo()[0]];
      engineNote.textContent = missing ? ` ${missing}: open Speech recognition settings below.` : ` ${engineInfo()[2]}.${speechInfo.owner ? ' You can choose another here.' : ' Only the owner of the website changes this.'}`;
    };
    engineSel.addEventListener('change', async () => {
      try { speechInfo = await api('PUT', '/api/speech-ai', { engine: engineSel.value }); } catch (err) { toast(err.message); }
      drawEngine();
    });
    api('GET', '/api/speech-ai').then((d) => { speechInfo = d; drawEngine(); }).catch(() => {});
    const scripts = el('section', { class: 'media-scripts', hidden: true },
      el('h4', {}, 'Scripts: the words of each recording'),
      sum, overallBar,
      el('label', { class: 'check media-script-all' }, selectAll, selectAllText),
      list,
      el('div', { class: 'form-buttons media-script-buttons' }, goSel, goAll, pauseBtn, resumeBtn, cancelBtn),
      engineRow, note,
      el('button', { class: 'link-btn', type: 'button', title: 'ElevenLabs, OpenAI or this computer: the key, and any file transcribed',
        onclick: () => { if (speechHere.childNodes.length) speechHere.replaceChildren(); else speechDialog(this.app, (d) => { speechInfo = d; drawEngine(); }, speechHere); } }, 'Speech recognition settings…'),
      speechHere);
    const stateOf = (i) => i.transcript?.state || 'idle';
    const renderScripts = () => {
      scripts.hidden = !items.length || !canTranscribe;
      if (scripts.hidden) return;
      for (const f of [...picked]) if (!items.some((i) => i.file === f)) picked.delete(f);
      const n = (st) => items.filter((i) => stateOf(i) === st).length;
      const done = n('done'), running = n('running'), queued = n('queued'), paused = n('paused'), failed = n('error'), idle = n('idle');
      const active = running + queued;
      sum.replaceChildren(
        el('b', {}, `${done} of ${items.length} written`),
        ` · ${running} being written · ${queued} waiting${paused ? ` · ${paused} paused` : ''}${failed ? ` · ${failed} failed` : ''} · ${idle} not started`);
      overallBar.firstChild.style.width = `${Math.round((done / Math.max(1, items.length)) * 100)}%`;
      overallBar.setAttribute('aria-valuenow', String(Math.round((done / Math.max(1, items.length)) * 100)));
      overallBar.classList.toggle('busy', active > 0);
      const keep = list.scrollTop;
      list.replaceChildren(...items.map((i) => {
        const st = stateOf(i), t = i.transcript || {};
        const box = el('input', { type: 'checkbox', checked: picked.has(i.file), 'aria-label': `Choose ${i.title || i.name}` });
        box.addEventListener('change', () => { if (box.checked) picked.add(i.file); else picked.delete(i.file); renderScripts(); });
        const pct = st === 'running' && Number.isFinite(t.progress) ? Math.round(t.progress) : null;
        return el('li', { class: `media-script-row ${st}`, title: st === 'error' ? t.error || 'It could not be written.' : '' },
          el('label', { class: 'check' }, box, el('span', { class: 'media-script-name' }, i.title || i.name)),
          el('span', { class: 'media-script-state' }, st === 'running' ? (t.message === 'Stopping…' ? 'Stopping…' : pct != null ? `Writing… ${pct}%` : 'Writing…') : LABEL[st] || st),
          st === 'running' ? el('div', { class: 'media-script-bar', role: 'progressbar', 'aria-label': `${i.title || i.name} progress` }, el('div', { style: pct != null ? `width:${pct}%` : 'width:35%', class: pct == null ? 'indeterminate' : '' })) : '');
      }));
      list.scrollTop = keep;
      selectAll.checked = items.length > 0 && picked.size === items.length;
      selectAll.indeterminate = picked.size > 0 && picked.size < items.length;
      selectAllText.textContent = picked.size ? `${picked.size} chosen` : 'Choose all';
      const pickedActive = [...picked].some((f) => ['running', 'queued'].includes(stateOf(items.find((i) => i.file === f) || {})));
      const todo = items.filter((i) => ['idle', 'error', 'paused'].includes(stateOf(i)) && picked.has(i.file)).length;
      goSel.textContent = picked.size ? `Transcribe the chosen (${todo})` : 'Transcribe the chosen';
      goSel.disabled = !todo;
      goAll.disabled = !idle && !failed && !paused;
      pauseBtn.disabled = picked.size ? !pickedActive : !active;
      cancelBtn.disabled = pauseBtn.disabled;
      resumeBtn.hidden = !paused;
      resumeBtn.disabled = !paused;
      note.textContent = active ? 'A recording being written by ElevenLabs is finished (it is paid already); the waiting ones can be paused or cancelled at once. On this computer, the one being written stops at its next step.'
        : '';
      clearTimeout(polling);
      if (active) {
        polling = setTimeout(() => { if (box_.isConnected) api('GET', `/api/books/${b.id}/tracks`).then(show).catch(() => {}); }, 1500);
      }
    };
    const show = (d) => {
      buttons[2].hidden = !d.files;
      buttons[3].hidden = !d.files;
      const lost = d.unplaced.length ? ` Not found on a page: ${d.unplaced.slice(0, 6).join(', ')}${d.unplaced.length > 6 ? ` and ${d.unplaced.length - 6} more` : ''}.` : '';
      state.textContent = d.files ? `${d.files} recording${d.files === 1 ? '' : 's'} (${Math.round(d.bytes / 2 ** 20)} MB): ${d.placed} with a play button on their page.${lost}`
        : 'None yet. Add the folder of the book’s audio (and video), for example its Student’s Book CD: a play button goes where each one’s number is printed on the pages (⊙1.26 → …_1.26.mp3). A word list’s recordings too, one for each word: beside its number and word (121 等到 → 121. 等到.mp3), in folders by unit or not.';
      if (Array.isArray(d.items)) items = d.items; else if (!d.files) items = [];
      canTranscribe = !!d.canTranscribe;
      renderScripts();
      // The numbers printed too small for the pages' OCR (02-1 beside a loudspeaker): the pages read again bigger, then the buttons put again.
      const scan = d.scan || {};
      clearTimeout(scanPoll);
      if (scan.state === 'working') {
        const pct = Math.round((scan.done / Math.max(1, scan.total)) * 100);
        state.append(el('br'), `Looking for their numbers printed small: reading the pages again, bigger (page ${scan.done} of ${scan.total}, ${pct}%). You can close this window: it goes on.`);
        bar.hidden = false; bar.firstChild.style.width = `${pct}%`;
        scanning = true;
        scanPoll = setTimeout(() => { if (box_.isConnected) api('GET', `/api/books/${b.id}/tracks`).then(show).catch(() => {}); }, 2500);
      } else if (scanning) { // (it is over: the buttons found are on the pages now)
        scanning = false; bar.hidden = true;
        if (scan.state === 'error') state.append(el('br'), 'The pages could not be read again.');
        changed();
      }
    };
    let scanning = false, scanPoll = null;
    const transcribeSome = async (files) => {
      try { speechInfo = await api('GET', '/api/speech-ai'); drawEngine(); } catch { /* the server says it when it starts */ }
      const [, name, cost] = engineInfo();
      if (!confirm(`Write down what is said in these recordings with ${name}?

${name}: ${cost}.
To use another, press Cancel and choose it in “Written by”. You can pause or cancel it while it works.`)) return;
      goSel.disabled = goAll.disabled = true;
      try {
        const d = await api('POST', `/api/books/${b.id}/tracks/transcribe`, files ? { files } : {});
        show(d);
        if (d.stopped) toast(d.stopped, 6000); // (an account's minutes of scripts ran out: the rest is not started)
      } catch (err) { toast(err.message); renderScripts(); }
    };
    const stopSome = async (pause) => {
      try {
        show(await api('POST', `/api/books/${b.id}/tracks/transcribe-stop`, { pause, ...(picked.size ? { files: [...picked] } : {}) }));
      } catch (err) { toast(err.message); }
    };
    const changed = () => { if (this.app.book?.id === b.id) this.app.reloadBook(); onChanged?.(); };
    // Adding: only the recordings the book has not got yet (one of the same name is in it already; one sent
    // only in part is sent again), so a folder with a few new units added sends only those. Stop: the file being
    // sent is not kept, those sent stay (adding the folder again sends the rest).
    let adding = null;
    const stopAdding = el('button', { class: 'btn', type: 'button', dataset: { role: 'media-stop' },
      title: 'Stop sending: the recordings sent so far stay in the book', onclick: () => adding?.abort() }, 'Stop');
    const add = async (list) => {
      const all = [...list].filter((f) => MEDIA.test(f.name)).sort((x, y) => naturally(x.name, y.name));
      folder.value = files.value = '';
      if (!all.length) { state.textContent = 'There is no audio or video in it (MP3, M4A, WAV, OGG, MP4, WebM).'; return; }
      if (adding) return;
      adding = new AbortController();
      buttons.forEach((x) => { x.disabled = true; });
      state.textContent = 'Checking which recordings the book has already…';
      try { show(await api('GET', `/api/books/${b.id}/tracks`)); } catch { /* (the list shown before) */ }
      const have = new Set(items.filter((i) => !i.missing).map((i) => i.name));
      const chosen = all.filter((f) => !have.has(f.name.slice(0, 200))); // (the server keeps a name's first 200 letters)
      const skipped = all.length - chosen.length;
      const failed = [];
      let sent = 0, stopped = false;
      if (chosen.length) {
        bar.hidden = false;
        buttons[1].after(stopAdding);
        const already = skipped ? ` (${skipped} already in the book: not sent again)` : '';
        for (const [k, f] of chosen.entries()) {
          const at = (x) => { bar.firstChild.style.width = `${Math.round(((k + x) / chosen.length) * 100)}%`; };
          state.textContent = `Adding ${k + 1} of ${chosen.length}${already}: ${f.name}`;
          try {
            await upload(`/api/books/${b.id}/tracks?name=${encodeURIComponent(f.name)}`, f, at, {}, adding.signal);
            sent++;
          } catch (err) {
            if (err.name === 'AbortError') { stopped = true; break; }
            failed.push(`${f.name}: ${err.message}`);
          }
        }
        stopAdding.remove();
        if (sent) {
          state.textContent = 'Putting their buttons on the pages…';
          try { show(await api('POST', `/api/books/${b.id}/tracks/place`)); } catch (err) { state.textContent = err.message; }
        } else {
          try { show(await api('GET', `/api/books/${b.id}/tracks`)); } catch { /* (the list shown before) */ }
        }
      }
      adding = null;
      const notes = [];
      if (!chosen.length) notes.push(`All ${all.length} recording${all.length === 1 ? ' is' : 's are'} in the book already: nothing was sent.`);
      else if (skipped) notes.push(`${sent} new recording${sent === 1 ? '' : 's'} added; ${skipped} ${skipped === 1 ? 'was' : 'were'} in the book already and ${skipped === 1 ? 'was' : 'were'} not sent again.`);
      if (stopped) notes.push(`Stopped: ${sent} of ${chosen.length} sent. To send the rest, add the folder again: those in the book are skipped.`);
      if (failed.length) notes.push(`${failed.length} could not be added: ${failed.slice(0, 3).join('; ')}`);
      for (const n of notes) state.append(el('br'), n);
      bar.hidden = !scanning;
      buttons.forEach((x) => { x.disabled = false; });
      if (sent) changed();
    };
    const removeAll = async () => {
      if (!confirm(`Take all the audio and video added to “${b.title}” out of it (with their buttons on the pages)?`)) return;
      try { show(await api('DELETE', `/api/books/${b.id}/tracks`)); } catch (err) { toast(err.message); return; }
      changed();
    };
    folder.addEventListener('change', () => add(folder.files));
    files.addEventListener('change', () => add(files.files));
    const box_ = el('div', { class: 'media-box' }, el('h4', {}, 'Audio and video'), state, bar, el('div', { class: 'form-buttons media-add' }, ...buttons), folder, files, scripts);
    api('GET', `/api/books/${b.id}/tracks`).then(show).catch(() => { state.textContent = ''; });
    return box_;
  }

  /**
   * A disc book's recordings and videos (any level's) that came without a script: their scripts,
   * written by speech recognition, all written (again) — with ElevenLabs better than the ones this
   * computer wrote before, with the speakers (server: disc_scripts). The disc's own scripts stay.
   */
  discScripts(b) {
    const url = `/api/disc-scripts/${encodeURIComponent(b.id)}`;
    const state = el('p', { class: 'hint', 'aria-live': 'polite' }, 'Counting its recordings…');
    const go = el('button', { class: 'btn primary', type: 'button', hidden: true }, 'Transcribe them all');
    let polling = null;
    const box = el('div', { class: 'lib-form disc-scripts' },
      el('p', {}, 'Its recordings and videos that have no script on the disc get one written by speech recognition. '
        + 'With ElevenLabs (Speech recognition…) they are written again, better, with the speakers told apart. '
        + 'The scripts that came on the disc stay as they are.'),
      state, el('div', { class: 'form-buttons' },
        el('button', { class: 'link-btn', type: 'button', onclick: () => speechDialog(this.app), title: 'ElevenLabs or this computer' }, 'Speech recognition…'),
        el('span', { class: 'push' }), go));
    const show = (d) => {
      const t = d.transcripts;
      state.textContent = !d.files ? 'All its recordings and videos have their scripts on the disc.'
        : `${d.files} of its recordings and videos have no script on the disc: ${t.done} of them written by `
          + `${d.engine === 'eleven' ? 'ElevenLabs' : d.engine === 'openai' ? 'OpenAI' : 'speech recognition'}${t.running ? `, ${t.running} being transcribed now…` : '.'}`
          + `${t.failed ? ` ${t.failed} could not be: Transcribe them all again to try them again.` : ''}`;
      go.hidden = !d.files || t.done >= d.files || t.running > 0;
      clearTimeout(polling);
      if (t.running) polling = setTimeout(() => { if (box.isConnected) api('GET', url).then(show).catch(() => {}); }, 3000);
    };
    go.addEventListener('click', async () => {
      if (!confirm(`Write the scripts of the recordings and videos of “${b.title}” that have none on the disc? `
        + 'With ElevenLabs each hour of sound costs some of your credits; on this computer it takes long.')) return;
      go.disabled = true;
      try { show(await api('POST', url)); } catch (err) { state.textContent = err.message; }
      go.disabled = false;
    });
    openDialog(`Scripts: ${b.title}`, box);
    api('GET', url).then(show).catch((err) => { state.textContent = err.message; });
  }

  async remove(b) {
    const copies = (this.books || []).some((x) => x.id === b.id && x.link) ? ' Its copies in other branches go too.' : '';
    if (!confirm(`Delete “${b.title}”? Its pages, corrections and settings are removed.${copies} This cannot be undone.`)) return;
    try { await api('DELETE', `/api/books/${b.id}`); } catch (err) { toast(err.message); return; }
    closeDialog();
    toast('Deleted.');
    if (this.app.book?.id === b.id) { this.app.goHome(); this.app.forgetBook(b.id); return; }
    this.changed(b.id);
  }

  async makeAgain(b) {
    try { await api('POST', `/api/books/${b.id}/make`, {}); } catch (err) { toast(err.message); return; }
    closeDialog();
    this.changed(b.id);
  }

  /** A book changed: forget it, and draw the library (or the open book's details) again. */
  changed(id) {
    this.app.forgetBook(id);
    if (this.isOpen) this.render();
    else if (this.app.book?.id === id) this.app.reloadBook();
  }

  // ---------------------------------------------------------------- Branches (admins)

  /** Make a branch in the branch `into` (the top: a main branch; another can be chosen). */
  branchDialog(into = null) {
    const name = el('input', { type: 'text', class: 'input', maxlength: 80, required: true, placeholder: 'For example: Learning English Courses' });
    const up = into?.id ?? null;
    const parent = el('select', { class: 'select' }, el('option', { value: '' }, 'None: it is a main branch (at the top)'),
      ...allBranches(bookTree([], this.branchList || [])).map((f) => el('option', { value: f.id, selected: f.id === up }, f.path.join(' › '))));
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const form = el('form', { class: 'lib-form' },
      el('label', { class: 'field' }, el('span', {}, 'Name'), name),
      el('label', { class: 'field' }, el('span', {}, 'In the branch'), parent),
      el('p', { class: 'hint' }, 'A main branch is at the top of the library; a sub-branch is in another branch. Then paste books or branches into it.'),
      msg,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'submit' }, 'Make the branch')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/branches', { name: name.value, parent: parent.value ? Number(parent.value) : null });
      } catch (err) { msg.textContent = err.message; return; }
      closeDialog();
      toast(`The branch “${name.value.trim()}” was made.`);
      this.branchesChanged();
    });
    openDialog(up !== null ? `New sub-branch in ${into.name}` : 'New main branch', form);
    name.focus();
  }

  async deleteBranch(b) {
    const above = b.up?.id != null ? `“${b.up.name}”` : 'the top of the library';
    const full = booksIn(b).length || b.folders.length || !b.empty;
    if (!confirm(`Delete the branch “${b.name}”?${full ? ` What is in it goes into ${above}. No book is deleted.` : ''}`)) return;
    try { await api('DELETE', `/api/branches/${b.id}`); } catch (err) { toast(err.message); return; }
    if (this.clip?.item.kind === 'branch' && this.clip.item.id === b.id) this.clip = null;
    toast('Deleted.');
    this.branchesChanged();
  }

  /** Branches changed: the library again, in the branch that was open (wherever it is now; deleted: the one above). */
  async branchesChanged() {
    const id = this.here?.id ?? null;
    this.branchList = await api('GET', '/api/branches').catch(() => this.branchList);
    const node = bookTree([], this.branchList || []).byId.get(id);
    if (node?.path) history.replaceState(null, '', folderHash(node.path));
    this.render();
  }

  // ---------------------------------------------------------------- Reports

  report(b) {
    const reasons = this.me.reasons || {};
    const radios = Object.entries(reasons).map(([k, name], i) =>
      el('label', { class: 'check' }, el('input', { type: 'radio', name: 'reason', value: k, checked: i === 0 }), ` ${name}`));
    const note = el('textarea', { class: 'input', rows: 3, maxlength: 1000, placeholder: 'What is wrong? For copyright: who owns it, and a link if you have one.' });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const form = el('form', { class: 'lib-form' },
      el('p', {}, 'Tell the admins about a problem with this book. They look at every report.'),
      ...radios,
      el('label', { class: 'field' }, el('span', {}, 'Details'), note),
      msg,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'submit' }, 'Send the report')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('POST', `/api/books/${b.id}/report`, { reason: form.reason.value, note: note.value });
      } catch (err) { msg.textContent = err.message; return; }
      closeDialog();
      toast('Thank you. The report was sent.');
    });
    openDialog(`Report: ${b.title}`, form);
  }

  // ---------------------------------------------------------------- About the open book (page list â†’ About)

  renderAbout(book) {
    const tab = $('#drawer [data-dtab="resources"][role=tab]');
    const box = $('#about-box');
    if (book.disc) {
      tab.textContent = 'Resources';
      $('#res-list').hidden = false;
      box.replaceChildren();
      return;
    }
    tab.textContent = 'About';
    $('#res-list').hidden = true;
    const rows = [
      ['Author', book.author], ['Shared by', !book.mine ? book.owner : ''],
      ['Licence', book.visibility === 'public' ? book.licenseName : 'Private (only you)'], ['About', book.about],
    ].filter(([, v]) => v);
    box.replaceChildren(
      el('h3', { class: 'about-title' }, book.title),
      el('dl', { class: 'about-list' }, ...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
      book.source ? el('p', {}, el('a', { href: book.source, target: '_blank', rel: 'noopener nofollow' }, 'Where it comes from')) : null,
      el('div', { class: 'about-actions' },
        book.canEdit ? el('button', { class: 'btn', html: `${icon('sliders')}Settings and sharing`, onclick: () => this.settings(book) }) : null,
        !book.mine && book.visibility === 'public' ? el('button', { class: 'btn', html: `${icon('flag')}Report a problem`, onclick: () => this.report(book) }) : null),
      el('p', { class: 'hint' }, el('a', { href: '/web/terms.html', target: '_blank' }, 'Terms and privacy')));
  }

  // ---------------------------------------------------------------- Accounts

  renderAccount() {
    const box = $('#lib-account');
    if (this.me.mode === 'local' && !this.me.student) { box.replaceChildren(); return; } // (a student's computer: the website's account)
    if (!this.user) {
      box.replaceChildren(...[
        el('button', { class: 'btn', onclick: () => this.accountDialog('login') }, this.me.student ? 'Log in to the website' : 'Log in'),
        this.me.student ? null : el('button', { class: 'btn primary', onclick: () => this.accountDialog('signup') }, 'Sign up')].filter(Boolean));
      return;
    }
    const account = el('button', { class: 'btn', html: `${icon('user')}<span>${this.user.name.replace(/[<&>]/g, '')}</span>`,
      title: this.user.email, onclick: () => this.accountMenu() });
    // `replaceChildren` converts a passed `null` into the literal text "null".
    // That was visible beside the account button for owners/admins (who do not
    // need a Plans button).  Build the children list explicitly instead.
    const children = [account];
    if (this.me.subscription?.required && !this.user.admin)
      children.push(el('button', { class: 'btn primary', id: 'lib-plans', onclick: () => this.plansDialog() }, 'Plans'));
    box.replaceChildren(...children);
  }

  accountMenu() {
    const u = this.user;
    const sub = this.me.subscription;
    const access = sub?.required ? (sub.admin ? 'Administrator access' : sub.active
      ? `Access until ${when(sub.expiresAt)}` : 'No active subscription') : '';
    const body = el('div', { class: 'lib-form' },
      el('p', {}, el('b', {}, u.name), el('br'), u.email, u.admin ? el('span', { class: 'badge' }, 'Admin') : null),
      access ? el('p', { class: 'hint' }, access) : null,
      u.googleConnected ? el('p', { class: 'hint google-connected' }, 'Google is connected to this account.') : null,
      el('div', { class: 'form-buttons' },
        sub?.required && !u.admin ? el('button', { class: 'btn', type: 'button', onclick: () => { closeDialog(); this.plansDialog(); } }, 'Plans') : null,
        sub?.required && !u.admin ? el('button', { class: 'btn', type: 'button', onclick: () => { closeDialog(); this.redeemDialog(); } }, 'Redeem an access code') : null,
        this.me.mode === 'public' ? el('button', { class: 'btn', type: 'button', onclick: () => this.passwordDialog() }, u.hasPassword === false ? 'Set a password' : 'Change the password') : null,
        el('button', { class: 'btn primary', type: 'button', onclick: () => this.logOut() }, 'Log out')));
    openDialog('Your account', body);
    if (this.me.mode === 'public' && !u.googleConnected) {
      const section = el('div', { class: 'google-auth-section', hidden: true },
        el('p', { class: 'google-auth-divider' }, 'Connect a Google account'),
        el('div', { class: 'google-auth-button' }),
        el('p', { class: 'form-msg', role: 'alert' }));
      body.append(section);
      const host = section.querySelector('.google-auth-button');
      const status = section.querySelector('.form-msg');
      mountGoogleButton(host, { endpoint: '/api/google-link', onError: (error) => { status.textContent = error.message; },
        onSuccess: async (result) => { await this.refreshMe(result.me); closeDialog(); toast('Google is connected to your account.'); } })
        .then((enabled) => { section.hidden = !enabled && !host.dataset.error; });
    }
  }

  async logOut() {
    await api('POST', '/api/logout', {}).catch(() => {});
    closeDialog();
    if (this.me.mode === 'lan') { location.href = '/web/login.html'; return; }
    await this.refreshMe();
    toast('Logged out.');
  }

  accountDialog(tab = 'login', why = '') {
    const email = el('input', { type: 'email', class: 'input', autocomplete: 'email', required: true });
    const name = el('input', { type: 'text', class: 'input', autocomplete: 'name', maxlength: 60 });
    const pw = el('input', { type: 'password', class: 'input', required: true, minlength: 8 });
    const setupCode = el('input', { type: 'password', class: 'input', autocomplete: 'off' });
    const trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'trap', 'aria-hidden': 'true' });
    const nameRow = el('label', { class: 'field' }, el('span', {}, 'Your name (others see it on books you share)'), name);
    const setupRow = el('label', { class: 'field' }, el('span', {}, 'Owner setup code (site owner only; leave blank otherwise)'), setupCode);
    const terms = el('p', { class: 'hint', html: 'By creating an account you agree to the <a href="/web/terms.html" target="_blank">terms and privacy rules</a>.' });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const googleStatus = el('p', { class: 'form-msg', role: 'alert' });
    const googleHost = el('div', { class: 'google-auth-button' });
    const googleSection = el('div', { class: 'google-auth-section', hidden: true },
      el('p', { class: 'google-auth-divider' }, 'Or continue with Google'), googleHost, googleStatus);
    const go = el('button', { class: 'btn primary', type: 'submit' });
    // ("Forgot password?": a code by e-mail, on the website only)
    const forgot = this.me.mode === 'public' && !this.me.student
      ? el('button', { class: 'link-btn forgot-link', type: 'button', title: 'Get a code by e-mail and choose a new password.',
        onclick: () => this.forgotDialog(email.value) }, 'Forgot password?') : null;
    const seg = el('div', { class: 'seg', role: 'radiogroup' },
      el('button', { type: 'button', role: 'radio', dataset: { t: 'login' }, onclick: () => set('login') }, 'Log in'),
      el('button', { type: 'button', role: 'radio', dataset: { t: 'signup' }, onclick: () => set('signup') }, 'Create an account'));
    const set = (t) => {
      tab = t;
      $$('button', seg).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.t === t)));
      nameRow.hidden = terms.hidden = t !== 'signup';
      pw.autocomplete = t === 'signup' ? 'new-password' : 'current-password';
      go.textContent = t === 'signup' ? 'Create the account' : 'Log in';
      if (forgot) forgot.hidden = t !== 'login';
      msg.textContent = '';
    };
    const form = el('form', { class: 'lib-form' },
      why ? el('p', {}, why) : null, seg,
      el('label', { class: 'field' }, el('span', {}, 'E-mail'), email), nameRow, setupRow,
      el('label', { class: 'field' }, el('span', {}, 'Password (at least 8 characters)'), pw), forgot, trap, terms, msg, googleSection,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'), go));
    set(tab);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      go.disabled = true;
      try {
        await api('POST', tab === 'signup' ? '/api/signup' : '/api/login',
          { email: email.value, name: name.value, password: pw.value, website: trap.value,
            adminSetupCode: setupCode.value, device: deviceId() });
      } catch (err) {
        msg.textContent = err.message;
        go.disabled = false;
        return;
      }
      closeDialog();
      await this.refreshMe();
      toast(tab === 'signup' ? `Welcome, ${this.user.name}!` : 'Logged in.');
    });
    openDialog(tab === 'signup' ? 'Create an account' : 'Log in', form);
    if (this.me.mode === 'public' && !this.me.student) {
      mountGoogleButton(googleHost, { setupCode: () => setupCode.value,
        onError: (error) => { googleStatus.textContent = error.message; },
        onSuccess: async (result) => {
          await this.refreshMe(result.me);
          closeDialog();
          toast(result.created ? `Welcome, ${this.user.name}!` : 'Logged in with Google.');
        } }).then((enabled) => { googleSection.hidden = !enabled && !googleHost.dataset.error; });
    }
    email.focus();
  }

  /**
   * "Forgot password?": the website e-mails an 8-digit code (it works for 30 minutes); the code and
   * a new password log the person in. A website without an e-mail account (Admin → API → E-mail)
   * says to ask the admin, who sets a new password in Admin → Users.
   */
  forgotDialog(start = '') {
    const back = el('button', { class: 'btn', type: 'button', onclick: () => this.accountDialog('login') }, 'Back');
    if (!this.me.resetByMail) {
      const contact = this.me.contact;
      openDialog('Forgot password', el('div', { class: 'lib-form forgot-form' },
        el('p', {}, 'This website cannot send e-mails yet, so it cannot send you a code.'),
        el('p', {}, 'Ask the website’s admin to set a new password for you', contact ? el('span', {}, ': ', el('a', { href: `mailto:${contact}` }, contact)) : null, '.'),
        el('p', { class: 'hint' }, 'The admin: Admin → Users → the account → Set the new password. The owner of the website: deploy/reset-password.sh on the server.'),
        el('div', { class: 'form-buttons' }, back)));
      return;
    }
    const email = el('input', { type: 'email', class: 'input', autocomplete: 'email', required: true, value: start });
    const code = el('input', { type: 'text', class: 'input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 12, required: true,
      placeholder: '12345678' });
    const pw = el('input', { type: 'password', class: 'input', autocomplete: 'new-password', minlength: 8, required: true });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const said = el('p', { 'aria-live': 'polite' });
    const sendBtn = el('button', { class: 'btn primary', type: 'submit' }, 'Send me a code');
    const saveBtn = el('button', { class: 'btn primary', type: 'submit' }, 'Save the new password');
    const again = el('button', { class: 'link-btn', type: 'button', title: 'The code did not come: send a new one (the old one stops working).' }, 'Send a new code');
    const ask = el('form', { class: 'lib-form forgot-form' },
      el('p', {}, 'Type the e-mail of your account. The website sends you a code to choose a new password.'),
      el('label', { class: 'field' }, el('span', {}, 'E-mail'), email), msg,
      el('div', { class: 'form-buttons' }, back, sendBtn));
    const msg2 = el('p', { class: 'form-msg', role: 'alert' });
    const set = el('form', { class: 'lib-form forgot-form' }, said,
      el('label', { class: 'field' }, el('span', {}, 'Code from the e-mail'), code),
      el('label', { class: 'field' }, el('span', {}, 'New password (at least 8 characters)'), pw), again, msg2,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'), saveBtn));
    const sendCode = async () => {
      const d = await api('POST', '/api/forgot', { email: email.value });
      said.textContent = `If ${email.value.trim()} has an account here, a code is on its way to it. It works for ${d.minutes || 30} minutes. Look in spam too.`;
    };
    ask.addEventListener('submit', async (e) => {
      e.preventDefault();
      sendBtn.disabled = true;
      try { await sendCode(); } catch (err) { msg.textContent = err.message; sendBtn.disabled = false; return; }
      openDialog('Forgot password', set);
      code.focus();
    });
    again.addEventListener('click', async () => {
      again.disabled = true;
      msg2.textContent = '';
      try { await sendCode(); toast('A new code is on its way.'); } catch (err) { msg2.textContent = err.message; }
      again.disabled = false;
    });
    set.addEventListener('submit', async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      try {
        await api('POST', '/api/reset', { email: email.value, code: code.value, password: pw.value, device: deviceId() });
      } catch (err) {
        msg2.textContent = err.message;
        saveBtn.disabled = false;
        return;
      }
      closeDialog();
      await this.refreshMe();
      toast('Your new password is saved. You are logged in.');
    });
    openDialog('Forgot password', ask);
    email.focus();
  }

  redeemDialog(initialCode = '') {
    if (!this.user) {
      this.accountDialog('signup', 'Create an account or log in first, then redeem your code.');
      return;
    }
    const code = el('input', { type: 'text', class: 'input', autocomplete: 'off', autocapitalize: 'characters',
      maxlength: 19, required: true, placeholder: 'ABCD-EFGH-JKLM-NPQR', value: initialCode });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const submit = el('button', { class: 'btn primary', type: 'submit' }, 'Redeem code');
    const form = el('form', { class: 'lib-form' },
      el('p', {}, 'Enter the access code your administrator gave you. Its subscription starts when you redeem it.'),
      el('label', { class: 'field' }, el('span', {}, 'Access code'), code), msg,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'), submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const result = await api('POST', '/api/redeem', { code: code.value });
        await this.refreshMe();
        closeDialog();
        toast(result.grant ? `Access is active until ${when(result.grant.expiresAt)}.` : 'Your administrator account has full access.');
        this.render();
      } catch (err) {
        msg.textContent = err.message;
        submit.disabled = false;
      }
    });
    openDialog('Redeem an access code', form);
    code.focus();
  }

  passwordDialog() {
    const needsOldPassword = this.user?.hasPassword !== false;
    const old = el('input', { type: 'password', class: 'input', autocomplete: 'current-password', required: needsOldPassword });
    const nw = el('input', { type: 'password', class: 'input', autocomplete: 'new-password', required: true, minlength: 8 });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const form = el('form', { class: 'lib-form' },
      needsOldPassword ? el('label', { class: 'field' }, el('span', {}, 'Current password'), old) : null,
      el('label', { class: 'field' }, el('span', {}, 'New password (at least 8 characters)'), nw),
      el('p', { class: 'hint' }, 'Other devices where you are logged in are logged out.'), msg,
      el('div', { class: 'form-buttons' }, el('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'submit' }, 'Change')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('POST', '/api/password', { old: old.value, new: nw.value }); } catch (err) { msg.textContent = err.message; return; }
      closeDialog();
      toast('The password was changed.');
    });
    openDialog('Change the password', form);
  }

  async refreshMe(confirmedMe = null) {
    this.app.me = confirmedMe || await api('GET', '/api/me');
    this.app.accountChanged();
    if (this.isOpen) this.render();
  }

  // ---------------------------------------------------------------- Admin

  /**
   * A student's computer (web/student.py): the books of the website the account may read, each
   * downloaded into this library (My books) with its audio, video and scripts.
   */
  async renderSite(gen) {
    const body = $('#lib-body');
    const st = this.me.student;
    const siteName = st.site.replace(/^https?:\/\//, '');
    if (!this.user) {
      body.replaceChildren(el('div', { class: 'lib-empty' }, el('h3', {}, 'Log in with your website account'),
        el('p', {}, `The books of ${siteName} that your plan allows are downloaded to this computer.`),
        el('button', { class: 'btn primary', onclick: () => this.accountDialog('login') }, 'Log in')));
      return;
    }
    let list;
    try { list = await api('GET', '/api/student/books'); } catch (e) {
      if (gen === this.gen) body.replaceChildren(el('div', { class: 'lib-empty' }, el('h3', {}, 'The website could not be reached'), el('p', {}, e.message),
        el('button', { class: 'btn', onclick: () => this.render() }, 'Try again')));
      return;
    }
    if (gen !== this.gen) return;
    const cards = list.map((b) => {
      const job = b.job;
      const working = job?.state === 'working';
      const act = b.here && !working ? el('button', { class: 'btn small', onclick: () => this.app.go(b.id, '1') }, 'Open')
        : working ? el('span', { class: 'hint' }, `${job.stage} ${job.total ? Math.round((job.done / job.total) * 100) : 0}%`)
          : el('button', { class: 'btn small primary', dataset: { download: b.id }, onclick: async () => {
            try { await api('POST', `/api/student/download/${b.id}`); } catch (e) { toast(e.message); return; }
            this.watchDownloads();
            this.render();
          } }, b.here ? 'Download again' : 'Download');
      return el('div', { class: 'site-book', dataset: { book: b.id } },
        b.cover ? el('img', { src: b.cover, alt: '', loading: 'lazy' }) : el('div', { class: 'site-cover' }),
        el('div', {}, el('b', {}, b.title), el('div', { class: 'hint' }, `${b.pageCount} pages${b.author ? ` · ${b.author}` : ''}${b.here ? ' · on this computer' : ''}`),
          job?.state === 'error' ? el('div', { class: 'form-msg' }, job.error) : null),
        act);
    });
    body.replaceChildren(el('div', { class: 'site-books' },
      el('p', { class: 'hint' }, `${st.online ? 'Connected to' : 'Not connected to'} ${siteName}. Downloaded books work without internet, for the time your plan allows.`),
      ...(cards.length ? cards : [el('div', { class: 'lib-empty' }, 'No books for your account yet.')])));
    if (list.some((b) => b.job?.state === 'working')) this.watchDownloads();
  }

  /** While a download runs: the Website page drawn again every second. */
  watchDownloads() {
    if (this.watching) return;
    this.watching = setTimeout(() => { this.watching = null; if (this.scope === 'site' && this.isOpen) this.render(); }, 1000);
  }

  /**
   * The Admin page, in parts: Users (js/admin-users.js), Books and reports, and Access codes
   * (when the website asks for them). The part last chosen opens again.
   */
  async renderAdmin(gen) {
    const body = $('#lib-body');
    const codes = Boolean(this.me.subscription?.required);
    const parts = [['users', 'Users'], ['permissions', 'Permissions'], ['processing', 'Processing Center'], ['books', 'Books and reports'], ['give', 'Give books'], ...(codes ? [['plans', 'Plans and payments'], ['codes', 'Access codes']] : []),
      ['stats', 'Statistics'], ...(this.user?.owner ? [['api', 'API']] : [])];
    let part = store.get('adminTab', 'users');
    if (!parts.some(([k]) => k === part)) part = 'users';
    const bar = el('div', { class: 'seg admin-tabs', role: 'radiogroup', 'aria-label': 'Admin' },
      ...parts.map(([k, label]) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(k === part), dataset: { adminTab: k },
        onclick: () => { store.set('adminTab', k); this.renderAdmin(this.gen); } }, label)));
    if (part === 'processing') {
      body.replaceChildren(el('div', { class: 'admin' }, bar, processingCenter(api, this.user?.owner)));
      return;
    }
    if (part === 'users') {
      body.replaceChildren(el('div', { class: 'admin' }, bar,
        usersAdmin({ me: this.me.user, plans: codes, openDialog: showDialog, closeDialog })));
      return;
    }
    if (part === 'permissions') {
      body.replaceChildren(el('div', { class: 'admin' }, bar, permissionsAdmin()));
      return;
    }
    if (part === 'give') {
      const data = await giveBooksLoad();
      if (gen !== this.gen) return;
      body.replaceChildren(el('div', { class: 'admin' }, bar, giveBooksPanel(data)));
      return;
    }
    if (part === 'api') {
      body.replaceChildren(el('div', { class: 'admin' }, bar, servicesAdmin()));
      return;
    }
    if (part === 'stats') {
      const users = (await api('GET', '/api/admin/users').catch(() => ({ users: [] }))).users;
      if (gen !== this.gen) return;
      body.replaceChildren(el('div', { class: 'admin' }, bar, statsAdmin({ users })));
      return;
    }
    let reports, books, access = null;
    try {
      [reports, books] = await Promise.all([api('GET', '/api/admin/reports'), api('GET', '/api/books?scope=all')]);
      if (gen !== this.gen) return;
      if (part === 'plans') {
        body.replaceChildren(el('div', { class: 'admin' }, bar, plansAdmin({ openDialog: showDialog, closeDialog,
          books: books.filter((b) => b.visibility === 'public' && b.status === 'ready' && !b.link) })));
        return;
      }
      if (part === 'codes') {
        access = await api('GET', '/api/admin/subscriptions');
        access.plans = (await api('GET', '/api/admin/plans').catch(() => ({ plans: [] }))).plans.filter((p) => p.active);
      }
    } catch (e) {
      body.replaceChildren(el('div', { class: 'admin' }, bar, el('div', { class: 'lib-empty' }, e.message)));
      return;
    }
    if (gen !== this.gen) return;
    const act = (id, action, label, cls = 'btn small') => el('button', { class: cls, onclick: () => this.moderate(id, action) }, label);
    const reportRows = reports.length ? reports.map((r) => el('tr', {},
      el('td', {}, el('button', { class: 'link-btn', onclick: () => this.app.go(r.book, '1') }, r.title), r.hidden ? el('span', { class: 'badge warn' }, 'Hidden') : null),
      el('td', {}, r.reasonName, r.note ? el('div', { class: 'hint' }, r.note) : null),
      el('td', {}, `${r.owner_name} (${r.owner_email})`),
      el('td', {}, when(r.created)),
      el('td', { class: 'admin-acts' }, r.hidden ? act(r.book, 'show', 'Show again') : act(r.book, 'hide', 'Hide'),
        act(r.book, 'dismiss', 'Nothing wrong'), act(r.book, 'delete', 'Delete', 'btn small danger-btn')))) : [el('tr', {}, el('td', { colspan: 5 }, 'No open reports.'))];
    const bookRows = books.map((b) => el('tr', {},
      el('td', {}, el('button', { class: 'link-btn', onclick: () => this.app.go(b.id, '1') }, b.title)),
      el('td', {}, b.owner), el('td', {}, b.licenseName), el('td', {}, when(b.updated)),
      el('td', { class: 'admin-acts' }, b.hidden ? act(b.id, 'show', 'Show again') : act(b.id, 'hide', 'Hide'), act(b.id, 'delete', 'Delete', 'btn small danger-btn'))));
    const table = (head, rows) => el('div', { class: 'table-scroll' }, el('table', { class: 'admin-table' },
      el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))), el('tbody', {}, ...rows)));
    const sections = access ? [this.subscriptionAdmin(access, books, table)] : [
      el('h3', {}, `Reports (${reports.length})`),
      el('p', { class: 'hint' }, 'A book reported by three different people is hidden at once, until you look at it.'),
      table(['Book', 'Reason', 'Shared by', 'Date', ''], reportRows),
      el('h3', {}, `All public books (${books.length})`),
      table(['Book', 'Shared by', 'Licence', 'Changed', ''], bookRows),
    ];
    body.replaceChildren(el('div', { class: 'admin' }, bar, ...sections));
  }

  subscriptionAdmin(access, books, table) {
    const published = books.filter((b) => b.visibility === 'public' && b.status === 'ready' && !b.link);
    const mode = el('select', { class: 'select' },
      el('option', { value: '*' }, 'All public books'),
      el('option', { value: 'selected' }, 'Selected public books'));
    const choose = el('select', { class: 'select', multiple: true, size: Math.min(7, Math.max(3, published.length)), hidden: true },
      ...published.map((b) => el('option', { value: b.id }, b.title)));
    mode.addEventListener('change', () => { choose.hidden = mode.value !== 'selected'; });
    const days = el('input', { class: 'input', type: 'number', min: 1, max: 3650, value: 30, required: true });
    const redeemDays = el('input', { class: 'input', type: 'number', min: 1, max: 3650, value: 90, required: true });
    const label = el('input', { class: 'input', type: 'text', maxlength: 80, placeholder: 'Optional note, e.g. Student 1' });
    // (a code of a plan: its days, books and offline time)
    const plan = el('select', { class: 'select', 'aria-label': 'Plan' }, el('option', { value: '' }, 'No plan: days and books chosen here'),
      ...(access.plans || []).map((p) => el('option', { value: p.id }, `${p.name} (${p.days} days)`)));
    plan.addEventListener('change', () => { days.disabled = mode.disabled = Boolean(plan.value); choose.hidden = Boolean(plan.value) || mode.value !== 'selected'; });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const submit = el('button', { class: 'btn primary', type: 'submit' }, 'Generate code and QR');
    const form = el('form', { class: 'lib-form subscription-code-form' },
      access.plans?.length ? el('label', { class: 'field' }, el('span', {}, 'A code of a plan'), plan) : null,
      el('div', { class: 'subscription-fields' },
        el('label', { class: 'field' }, el('span', {}, 'Subscription length (days)'), days),
        el('label', { class: 'field' }, el('span', {}, 'Code valid for (days)'), redeemDays)),
      el('label', { class: 'field' }, el('span', {}, 'Book access'), mode),
      el('label', { class: 'field' }, choose),
      el('label', { class: 'field' }, el('span', {}, 'Note for you'), label),
      el('p', { class: 'hint' }, 'Each code works once. Access begins when the user redeems it.'), msg, submit);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const selected = mode.value === '*' || plan.value ? '*' : [...choose.selectedOptions].map((o) => o.value);
      if (selected !== '*' && !selected.length) { msg.textContent = 'Choose at least one public book.'; return; }
      submit.disabled = true;
      msg.textContent = '';
      try {
        this.lastSubscriptionCode = await api('POST', '/api/admin/subscription-codes',
          { days: Number(days.value), redeemDays: Number(redeemDays.value), books: selected, label: label.value,
            ...(plan.value ? { plan: Number(plan.value) } : {}) });
        await this.renderAdmin(this.gen);
      } catch (error) {
        msg.textContent = error.message;
        submit.disabled = false;
      }
    });

    const generated = this.lastSubscriptionCode;
    const latest = generated ? el('section', { class: 'subscription-new-code' },
      el('h4', {}, 'New access code'),
      el('p', { class: 'hint' }, `Give this code to one user. It grants ${generated.days} days and can be redeemed until ${when(generated.redeemUntil)}.`),
      el('div', { class: 'subscription-new-row' },
        el('strong', { class: 'subscription-plain-code' }, generated.code),
        generated.qr ? el('img', { class: 'subscription-qr', src: generated.qr, alt: 'QR code for access activation' })
          : el('p', { class: 'hint' }, 'QR link unavailable: set the site HTTPS address in LB_PUBLIC_URL.')),
      generated.redeemUrl ? el('p', { class: 'hint subscription-url' }, generated.redeemUrl) : null,
      el('div', { class: 'form-buttons' },
        el('button', { class: 'btn', type: 'button', onclick: () => navigator.clipboard?.writeText(generated.code).then(() => toast('Code copied.')).catch(() => toast('Select and copy the code.')) }, 'Copy code'),
        generated.redeemUrl ? el('button', { class: 'btn', type: 'button', onclick: () => navigator.clipboard?.writeText(generated.redeemUrl).then(() => toast('Link copied.')).catch(() => toast('Select and copy the link.')) }, 'Copy link') : null)) : null;

    const cancelCode = async (id) => {
      try { await api('DELETE', `/api/admin/subscription-codes/${id}`); await this.renderAdmin(this.gen); }
      catch (error) { toast(error.message); }
    };
    const revoke = async (id) => {
      if (!confirm('Revoke this user’s access now?')) return;
      try { await api('DELETE', `/api/admin/subscriptions/${id}`); await this.renderAdmin(this.gen); }
      catch (error) { toast(error.message); }
    };
    const codeRows = access.codes.map((c) => el('tr', {},
      el('td', {}, c.label || `Code •••• ${c.code_hint}`),
      el('td', {}, `${c.duration_days} days`),
      el('td', {}, c.books.includes('*') ? 'All public books' : `${c.books.length} selected`),
      el('td', {}, c.status),
      el('td', {}, when(c.created)),
      el('td', { class: 'admin-acts' }, c.status === 'ready'
        ? el('button', { class: 'btn small danger-btn', onclick: () => cancelCode(c.id) }, 'Cancel') : null)));
    const grantRows = access.subscriptions.map((s) => el('tr', {},
      el('td', {}, el('b', {}, s.name), el('div', { class: 'hint' }, s.email)),
      el('td', {}, s.books.includes('*') ? 'All public books' : `${s.books.length} selected`),
      el('td', {}, when(s.starts_at)), el('td', {}, when(s.ends_at)), el('td', {}, s.status),
      el('td', { class: 'admin-acts' }, ['active', 'scheduled'].includes(s.status)
        ? el('button', { class: 'btn small danger-btn', onclick: () => revoke(s.id) }, 'Revoke') : null)));
    return el('section', { class: 'subscription-admin' },
      el('h3', {}, 'Subscriptions and access codes'),
      el('p', { class: 'hint' }, 'The site serves book files only while an account has an active grant. Codes are stored as hashes and shown only when first generated.'),
      form, latest,
      el('h4', {}, `Codes (${access.codes.length})`),
      table(['Note / code', 'Access', 'Books', 'Status', 'Created', ''], codeRows.length ? codeRows : [el('tr', {}, el('td', { colspan: 6 }, 'No access codes yet.'))]),
      el('h4', {}, `User subscriptions (${access.subscriptions.length})`),
      table(['User', 'Books', 'Starts', 'Ends', 'Status', ''], grantRows.length ? grantRows : [el('tr', {}, el('td', { colspan: 6 }, 'No subscriptions yet.'))]));
  }

  async moderate(id, action) {
    if (action === 'delete' && !confirm('Delete this book for good? Its owner loses it too.')) return;
    try { await api('POST', `/api/admin/books/${id}`, { action }); } catch (err) { toast(err.message); return; }
    this.app.forgetBook(id);
    this.render();
  }
}
