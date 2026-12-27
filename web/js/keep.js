/**
 * What was opened is kept on this device, so it opens at once the next time, also without internet
 * (a website, for accounts that may use the app offline: offline-lock.js registers sw.js, which
 * keeps every answer in the cache "lingua-books-1").
 *
 * - kept: the last answer of the server for an address, at once; the app shows it, then asks the
 *   server and shows what changed. Also translations and other answers of POST requests (keepAs).
 * - Keeper: a book open for 10 seconds is downloaded in the background: the words of all its pages,
 *   their pictures, the translations (into the language chosen), and its sounds. Its work waits
 *   whenever the reader needs the connection (a page being opened, a sentence being fetched).
 *   Switched off in Settings → Screen. Videos are not kept (too big), nor anything when the
 *   device asks to save data; on a mobile connection the sounds wait for Wi-Fi.
 */
import { $, el, icon, store, toast } from './util.js';
import { PageText } from './pagetext.js';
import { speech } from './speech.js';

const CACHE = 'lingua-books-1'; // (VERSION in sw.js)
const VOICE = 'lingua-voice';
const AFTER = 10000;            // ms a book is open before it is downloaded
const ROOM = 150 * 2 ** 20;     // bytes left free on this device
const OLD = 45 * 86400000;      // a kept translation is asked for again after this time (ms)

/** A short name for a long text (two 32-bit hashes, and its length). */
function nameOf(text) {
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 2654435761) ^ (b >>> 15);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${text.length.toString(36)}`;
}

export const kept = {
  allowed: null, // (set by offline-lock.js: may this account keep things here?) null: not known yet

  /** May anything be read or written here? Before the account is known: only when the worker runs (it was allowed). */
  get on() { return (this.allowed ?? Boolean(navigator.serviceWorker?.controller)) && window.isSecureContext && 'caches' in window; },
  open() { return this.on ? caches.open(CACHE).catch(() => null) : Promise.resolve(null); },

  /** The last answer for this address (JSON), or null. */
  async json(url) {
    const r = await (await this.open())?.match(url).catch(() => null);
    return r ? r.json().catch(() => null) : null;
  },
  async has(url) { return Boolean(await (await this.open())?.match(url).catch(() => null)); },
  async put(url, value) {
    const c = await this.open();
    if (c) await c.put(url, value instanceof Response ? value : new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
  },
  async drop(url) { await (await this.open())?.delete(url).catch(() => {}); },

  /** An answer kept under a name made from what was asked: {at, value}. kind: 'tr', 'word'. */
  address(kind, question) { return `/web/kept/${kind}/${nameOf(JSON.stringify(question))}`; },
  async answer(kind, question) {
    const d = await this.json(this.address(kind, question));
    return d && (Date.now() - d.at < OLD || !navigator.onLine) ? d.value : null;
  },
  keep(kind, question, value) { return this.put(this.address(kind, question), { at: Date.now(), value }).catch(() => {}); },

  /** Everything of a book (except the ones in `stay`: addresses that are still right). */
  async dropBook(id, stay = null) {
    const c = await this.open();
    if (!c) return;
    const mine = new RegExp(`^/(?:lib|api/books|api/text|api/search)/${id}(?:/|$)`);
    for (const r of await c.keys()) {
      const u = new URL(r.url);
      if (mine.test(u.pathname) && !stay?.(u)) await c.delete(r);
    }
  },
};

export class Keeper {
  constructor(app) {
    this.app = app;
    this.timer = 0;
    this.run = 0;      // the download going on: another number, and it stops
    this.book = null;  // the book being downloaded
    this.paused = false;
    this.moved = 0;    // when a page was turned last
    navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'updated') this.updated(); });
    this.openedAt = Date.now();
    this.hadWorker = Boolean(navigator.serviceWorker?.controller);
    for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, () => { this.touched = true; }, { capture: true, once: true });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.waiting) this.opened(this.waiting); });
    this.bindSettings();
  }

  get wanted() { return store.get('keepBooks', true); }
  get list() { return store.get('keptBooks', {}); } // id -> {title, at, words, pictures, sounds, tr: {lang: version}, done}
  note(id, changes) { const all = this.list; all[id] = { ...all[id], ...changes }; store.set('keptBooks', all); }

  // ---------- When ----------

  /** A book is on the screen: after 10 seconds of it, it is downloaded. */
  opened(book) {
    clearTimeout(this.timer);
    this.waiting = null;
    if (!book?.library || !kept.on || !this.wanted || navigator.connection?.saveData) return;
    if (this.book?.id === book.id && !this.finished) return; // (being downloaded)
    this.timer = setTimeout(() => {
      if (this.app.book?.id !== book.id) return;
      if (document.hidden) { this.waiting = book; return; } // (looked at again: 10 seconds from then)
      this.start(this.app.book);
    }, AFTER);
  }

  /** A page was turned: the new one comes first. (Where the website's voice reads: its sentences, after 10 seconds on it.) */
  turned() {
    this.moved = Date.now();
    clearTimeout(this.voiceTimer);
    if (kept.on && this.wanted) this.voiceTimer = setTimeout(() => { if (!document.hidden) this.voices(this.run).catch(() => {}); }, AFTER);
  }

  /** Wait while the reader needs the connection; false: stop (another book, switched off). */
  async calm(mine) {
    for (;;) {
      if (mine !== this.run || !kept.on) return false;
      const a = this.app.audio?.audio;
      const busy = this.paused || !navigator.onLine || Date.now() - this.moved < 1500
        || (this.app.views || []).some((v) => !v.img.complete) || speech.fetching
        || (a && !a.paused && a.readyState < 3);
      if (!busy) return true;
      await new Promise((ok) => { setTimeout(ok, 400); });
    }
  }

  // ---------- What ----------

  async start(book) {
    const mine = ++this.run, id = book.id;
    this.book = book;
    this.finished = this.paused = this.told = false;
    try {
      if (!await this.room(id)) { this.finished = true; return; }
      navigator.storage?.persist?.().catch(() => {});
      const c = await kept.open();
      if (!c) { this.finished = true; return; }
      const was = this.list[id] || {};
      this.note(id, { title: book.title, at: Date.now() });
      const mobile = navigator.connection?.type === 'cellular';
      // From the page that is open to the end, then the ones before it.
      const here = Math.max(0, this.app.book?.id === id ? this.app.idx : 0);
      const pages = [...book.pages.slice(here), ...book.pages.slice(0, here)].filter((p) => !p.blank);
      const sounds = [...new Map(book.pages.flatMap((p) => p.a || []).filter((a) => a.t === 'audio' && a.src?.startsWith('/lib/')).map((a) => [a.src, a])).values()];
      const tr = this.app.translator, from = tr?.from, lang = this.app.me.features?.translation === false ? '' : tr?.lang || '';
      const trKey = lang && `${from}>${lang}`;
      const jobs = []; // [address or name, what to do]

      if (was.words !== book.textsVersion || !await kept.has(`/api/text/${id}/${pages[pages.length - 1]?.path}`)) {
        for (let at = 0; at < book.pages.length; at += 40) jobs.push(['words', () => this.words(book, at)]);
        jobs.push(['search', () => this.file(c, `/api/search/${id}`, true)], ['contents', () => this.file(c, `/api/books/${id}/contents`, true)]);
      }
      const words = jobs.length;
      // (the library's lists too: the way to the book without internet)
      for (const url of ['/api/branches', ...['public', 'mine'].map((scope) => `/api/books?scope=${scope}&q=`)]) {
        if (!await kept.has(url)) jobs.push(['script', () => this.file(c, url)]);
      }
      const pictures = pages.map((p) => p.img), small = pages.map((p) => p.thumb);
      for (const url of [...pictures, ...small].filter(Boolean)) jobs.push(['picture', () => this.file(c, url)]);
      if (lang && was.tr?.[trKey] !== book.textsVersion) for (const p of pages) if (p.txt !== false) jobs.push(['tr', () => this.translation(book, p, lang, from)]);
      if (!mobile) {
        for (const a of sounds) jobs.push(['sound', () => this.file(c, a.src)]);
        const again = Date.now() - (was.done ? was.at : 0) > 3 * 86400000; // (the lines of a sound may be written, or better, later)
        for (const a of sounds) jobs.push(['script', () => this.file(c, a.script || `/api/transcript?src=${encodeURIComponent(a.src)}&language=${encodeURIComponent(book.language || 'en')}`, !a.script && again)]);
      }
      this.total = jobs.length;
      this.done = this.fetched = 0;
      this.failed = new Set();
      this.noTranslations = false;
      // The words first, then three things at a time (sounds: one), in this order.
      for (const [, job] of jobs.slice(0, words)) if (!await this.one(mine, 'words', job)) return;
      if (this.failed.has('words')) { this.finished = true; this.show(''); return; } // (not reached: the next time the book is opened)
      if (words) this.note(id, { words: book.textsVersion });
      if (book.textsVersion && pictures.length) this.clean(book).catch(() => {});
      const rest = jobs.slice(words), line = async (take) => {
        for (let k = rest.findIndex(take); k >= 0; k = rest.findIndex(take)) {
          const [[kind, job]] = rest.splice(k, 1);
          if (!await this.one(mine, kind, job)) return;
        }
      };
      const quick = ([kind]) => kind === 'picture' || kind === 'script', tr1 = ([kind]) => kind === 'tr';
      await Promise.all([line(quick), line(quick), line(tr1)]);
      await line(() => true);
      if (mine !== this.run) return;
      if (lang && !this.failed.has('tr') && !this.noTranslations) this.note(id, { tr: { ...this.list[id]?.tr, [trKey]: book.textsVersion } });
      const all = !this.failed.size && !this.noTranslations;
      if (all && !mobile) this.app.recordings?.copyWholeBookVoice?.(book).catch(() => {});
      this.note(id, { done: all ? book.textsVersion : undefined, at: Date.now() });
      this.finished = true;
      this.show('');
      if (this.told) toast(all ? `✓ “${book.title}” is on this device now: it opens at once, also without internet.`
        : 'Some parts of the book could not be downloaded now. The rest comes the next time you open it.', 5000);
      this.showSettings();
    } catch (err) {
      if (mine !== this.run) return;
      this.finished = true;
      this.show('');
      if (err?.name === 'QuotaExceededError') toast('This device has no room to keep more of this book.', 5000);
    }
  }

  async one(mine, kind, job) {
    if (!await this.calm(mine)) return false;
    try { if (await job()) this.fetched++; } catch (err) {
      if (err?.name === 'QuotaExceededError') throw err;
      this.failed.add(kind);
    }
    if (mine !== this.run) return false;
    this.done++;
    if (this.fetched > 2) {
      if (!this.told) { this.told = true; toast('This book is being kept on your device while you read.', 3500); }
      this.show(`${Math.floor(this.done / this.total * 100)}%`);
    }
    return true;
  }

  /** One address kept (again: also when it is here already). true: it was fetched. */
  async file(c, url, again = false) {
    if (!again && await c.match(url)) return false;
    const r = await fetch(url, { priority: 'low' });
    if (!r.ok) { if (r.status === 404) return false; throw new Error(`${r.status}`); }
    if (navigator.serviceWorker?.controller) { // (the worker keeps it as it passes: only read to its end)
      const reader = r.body.getReader();
      while (!(await reader.read()).done) { /* … */ }
    } else await c.put(url, r);
    return true;
  }

  /** The words of 40 pages. */
  async words(book, at) {
    const r = await fetch(`/api/books/${book.id}/texts?from=${at}&count=40`, { priority: 'low' });
    if (!r.ok) throw new Error(`${r.status}`);
    for (const [path, doc] of Object.entries(await r.json())) await kept.put(`/api/text/${book.id}/${path}`, doc);
    return true;
  }

  /** The translation of a page's sentences (asked for exactly as the page asks for it). */
  async translation(book, page, lang, from) {
    const tr = this.app.translator;
    if (this.noTranslations) return false;
    const doc = await kept.json(`/api/text/${book.id}/${page.path}`);
    if (!doc?.words?.length) return false;
    const paragraphs = tr.paragraphs(new PageText(doc));
    if (!paragraphs.length || await tr.keptPage(book.slug, page.path, paragraphs, lang, from)) return false;
    try { await tr.request(book.slug, page.path, paragraphs, { keep: true, lang, from }); } catch (err) {
      if (err.busy || /too many/i.test(err.message)) this.noTranslations = true; // (enough for now: the next time)
      throw err;
    }
    return true;
  }

  /** Where the website's voice reads: the sentences of the pages on the screen, ready before a tap. */
  async voices(mine) {
    for (const view of this.app.views) {
      if (!view.text || !speech.byWebsite('', (this.app.book?.language || 'en').startsWith('zh') ? 'zh' : 'en')) return;
      for (let i = 0; i < view.text.count('sentence'); i++) {
        if (!await this.calm(mine) || !this.app.views.includes(view)) return;
        await speech.prepare(this.app.reader.sayable({ view, unit: view.text.unit('sentence', i) }).text);
      }
    }
  }

  // ---------- Room ----------

  /** Is there room? Books not opened for the longest time go first. */
  async room(id) {
    for (;;) {
      const e = await navigator.storage?.estimate?.().catch(() => null);
      if (!e?.quota || e.quota - e.usage > Math.min(ROOM, e.quota * 0.1)) return true;
      const oldest = Object.entries(this.list).filter(([k]) => k !== id).sort((a, b) => (a[1].at || 0) - (b[1].at || 0))[0];
      if (!oldest) return false;
      await this.forget(oldest[0]);
    }
  }

  async forget(id) {
    await kept.dropBook(id);
    const all = this.list;
    delete all[id];
    store.set('keptBooks', all);
  }

  /** Pictures that were made again have a new address: the old ones go. */
  async clean(book) {
    const right = new Set(book.pages.flatMap((p) => [p.img, p.thumb]));
    await kept.dropBook(book.id, (u) => !/^\/lib\/L[0-9a-f]{10}\/(pages|thumbs)\//.test(u.pathname) || right.has(u.pathname + u.search) || /\/thumbs\/1\.webp$/.test(u.pathname));
  }

  // ---------- Said ----------

  /** How far the download is: a small sign at the top right of the page (a tap holds it, or goes on). '' : nothing. */
  show(text) {
    let p = $('#keep-chip');
    if (!text) { if (p) p.hidden = true; return; }
    if (!p) {
      p = el('button', { class: 'keep-chip', id: 'keep-chip', type: 'button' });
      p.addEventListener('click', () => {
        this.paused = !this.paused;
        toast(this.paused ? 'The download of the book is held. Tap the sign again to go on.' : 'The book is downloaded while you read. Then it opens at once, also without internet.', 4000);
        this.show(this.percent);
      });
      $('.stage-wrap').append(p);
    }
    this.percent = text;
    p.innerHTML = `${icon(this.paused ? 'pause' : 'download')}<span>${text}</span>`;
    p.title = this.paused ? 'The download of this book is held. Tap to go on.' : 'This book is being kept on this device while you read. Tap to hold the download.';
    p.setAttribute('aria-label', `Keeping the book on this device: ${text}`);
    p.hidden = false;
  }

  /** Stop what is being downloaded (and what was about to be). */
  off() {
    clearTimeout(this.timer);
    clearTimeout(this.voiceTimer);
    this.run++;
    this.book = this.waiting = null;
    this.show('');
  }

  bindSettings() {
    const on = $('#keep-on');
    if (!on) return;
    on.checked = this.wanted;
    on.addEventListener('change', () => {
      store.set('keepBooks', on.checked);
      if (on.checked) this.opened(this.app.book);
      else this.off();
    });
    $('#keep-remove').addEventListener('click', async () => {
      this.off();
      for (const id of Object.keys(this.list)) await this.forget(id);
      await caches.delete(VOICE).catch(() => {});
      toast('The books kept on this device were removed. They are still in your library.');
      this.showSettings();
    });
    this.showSettings();
  }

  /** Settings → Screen: how many books are kept, and how big they are. */
  async showSettings() {
    const part = $('#keep-part');
    if (!part) return;
    part.hidden = !kept.on;
    if (!kept.on) return;
    const n = Object.keys(this.list).length, e = await navigator.storage?.estimate?.().catch(() => null);
    const mb = e?.usage ? Math.round(e.usage / 2 ** 20) : 0;
    $('#keep-info').textContent = n ? `${n} book${n === 1 ? '' : 's'} on this device${mb ? ` · ${mb < 1024 ? `${mb} MB` : `${(mb / 1024).toFixed(1)} GB`}` : ''}. Videos are not kept.`
      : 'Open a book for 10 seconds: its pages, sounds and translations are downloaded while you read. Videos are not kept.';
    $('#keep-remove').hidden = !n;
  }

  // ---------- A new version of the app ----------

  /** A newer version of the app is here (sw.js): shown at once when nothing was touched yet, else offered. */
  updated() {
    if (!this.hadWorker) return; // (this page came from the network: it is the new one)
    if (!this.touched && Date.now() - this.openedAt < 30000 && !this.app.reader?.busy) { location.reload(); return; }
    let b = $('#new-version');
    if (!b) {
      b = el('button', { class: 'new-version', id: 'new-version', type: 'button', title: 'Opens the new version, on this same page' }, 'A new version of the app is ready. Tap to open it.');
      b.addEventListener('click', async () => {
        this.app.editor?.flush();
        await new Promise((ok) => { setTimeout(ok, 300); });
        location.reload();
      });
      document.body.append(b);
    }
    b.hidden = false;
  }
}
