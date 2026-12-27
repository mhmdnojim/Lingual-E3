/*
 * The service worker of the website (js/offline-lock.js registers it when the account may use the
 * app offline). What was opened once is kept on the device: it opens at once, also without internet.
 *
 * - The app's files (/web/…): all of one version together in the cache "lingua-app-<build>"
 *   (/api/version names the build and lists its files), served from there: no waiting for the network.
 *   Each time the app is opened it asks in the background for a newer version; when all of its
 *   files are here, it takes the place of the old one and the open pages are told {type: 'updated'}
 *   (js/keep.js). Reloading the page (F5) asks first, so a new version shows at once.
 * - A book's pages and thumbnails (/lib/<id>/pages|thumbs/…?v=…): cached when first shown; the
 *   address has the version of the picture.
 * - Its text, its list of pages, the library's answers (/api/books…, /api/text/…, /api/me …): from
 *   the network when it is there, else the last answer. (The app shows the last answer at once by
 *   itself, then asks: js/keep.js.)
 * - Its audio (/lib/<id>/migration-media/…mp3|wav|ogg|m4a): the whole file is fetched and cached
 *   the first time it is played (it plays meanwhile), then served in pieces (Range) from the cache.
 *   Video: the network.
 * - /api/version is never cached: the app asks it to know whether the server can be reached.
 * - A message {type: 'clear'} empties every cache (offline use switched off for the account).
 */
const VERSION = 'lingua-books-1';   // the books (js/keep.js writes into it too)
const APP = 'lingua-app-';          // + the build: the app's own files
const VOICE = 'lingua-voice';       // sentences read by the website's voice (js/website-voice.js keeps them)
const CURRENT = '/web/kept-build';  // (in VERSION) the build that is complete and served
const AUDIO = /^\/lib\/L[0-9a-f]{10}\/migration-media\/[0-9a-f]{64}\.(?:mp3|wav|ogg|m4a)$/;
const SCRIPT = /^\/lib\/L[0-9a-f]{10}\/migration-media\/[0-9a-f]{64}\.json$/;
const PAGES = /^\/lib\/L[0-9a-f]{10}\/(?:pages|thumbs)\/\d{1,4}\.webp$/;
const API = /^\/api\/(?:me|books(?:\/L[0-9a-f]{10}(?:\/(?:tracks|contents))?)?|text\/L[0-9a-f]{10}\/p\d{1,4}|search\/L[0-9a-f]{10}|branches|tr-languages|transcript|plans|words|recordings|voices|speech-ai|picture-ai|layout-ai)$/;
const MOST_AUDIO = 60 * 2 ** 20;

self.addEventListener('install', (e) => {
  e.waitUntil(update().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== VOICE && !k.startsWith(APP)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// ---------- The app's own files ----------

let build = null; // the build served (null: not looked up yet, '': none is complete)

async function current() {
  if (build === null) {
    const r = await (await cache()).match(CURRENT);
    build = r ? await r.text() : '';
    if (build && !(await caches.has(APP + build))) build = '';
  }
  return build ? caches.open(APP + build) : null;
}

let updating = null, askedAt = 0;
/** Is there a newer version of the app? All of its files are fetched, then it is the one served. */
function update() {
  updating ||= (async () => {
    askedAt = Date.now();
    await current();
    const ask = () => fetch('/api/version?files=1', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null));
    const now = await ask();
    if (!now?.build || !now.files?.length || now.build === build) return;
    const name = APP + now.build, c = await caches.open(name);
    try {
      const todo = [...now.files];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let url = todo.shift(); url; url = todo.shift()) {
          const r = await fetch(url, { cache: 'no-cache' });
          if (!r.ok || r.redirected) throw new Error(url);
          await c.put(url, r);
        }
      }));
      if ((await ask())?.build !== now.build) throw new Error('changed meanwhile');
    } catch (err) {
      await caches.delete(name); // (the next time the app is opened)
      throw err;
    }
    const before = build;
    await (await cache()).put(CURRENT, new Response(now.build));
    build = now.build;
    for (const k of await caches.keys()) if (k.startsWith(APP) && k !== name) await caches.delete(k);
    if (before) for (const w of await self.clients.matchAll({ includeUncontrolled: true })) w.postMessage({ type: 'updated' });
  })().finally(() => { updating = null; });
  return updating;
}

/** One of the app's files: kept with its version, else from the network. */
async function appFile(req, path) {
  const c = await current();
  return (c && await c.match(path)) || networkFirst(req);
}

/** The app is opened: its page from here, and a look for a newer version. Reloaded (F5): the look first. */
async function openApp(req) {
  const late = new Promise((ok) => { setTimeout(ok, 6000); });
  if (req.cache === 'no-cache' || req.cache === 'reload') await Promise.race([update().catch(() => {}), late]);
  const r = await appFile(new Request('/web/index.html', { cache: 'no-cache' }), '/web/index.html');
  return r.ok ? r : (await caches.match('/web/index.html')) || r;
}

self.addEventListener('message', (e) => {
  if (e.data?.type === 'clear') build = null;
  if (e.data?.type === 'clear') e.waitUntil(caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))));
});

const cache = () => caches.open(VERSION);

/** From the network, the answer kept; without the network, the answer kept before (or `fallback`). */
async function networkFirst(req, fallback = null) {
  const c = await cache();
  try {
    const r = await fetch(req);
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch {
    return (await c.match(req, { ignoreSearch: req.url.includes('/api/me') })) || fallback || Response.error();
  }
}

/** From the cache, else fetched and kept. */
async function cacheFirst(req) {
  const c = await cache();
  const kept = await c.match(req);
  if (kept) return kept;
  const r = await fetch(req);
  if (r.ok) c.put(req, r.clone());
  return r;
}

/** A piece of a cached file (Range), as the browser asks for sound. */
function slice(full, rangeHeader) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || '');
  return full.arrayBuffer().then((buf) => {
    if (!m) return new Response(buf, { status: 200, headers: { 'Content-Type': full.headers.get('Content-Type') || 'audio/mpeg', 'Content-Length': String(buf.byteLength), 'Accept-Ranges': 'bytes' } });
    const size = buf.byteLength;
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(buf.slice(start, end + 1), { status: 206, headers: {
      'Content-Type': full.headers.get('Content-Type') || 'audio/mpeg', 'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' } });
  });
}

const coming = new Set(); // the sounds being fetched and kept now
/**
 * Audio. Kept: its pieces from the cache. Not yet: it plays while it arrives (no waiting for the
 * whole file), and is kept at the same time (when not too big). Another piece meanwhile: the network.
 */
async function audio(e, req) {
  const c = await cache(), range = req.headers.get('Range');
  const full = await c.match(new Request(req.url));
  if (full) return slice(full, range);
  if (coming.has(req.url) || (range && range !== 'bytes=0-')) {
    // (an iPhone asks for the first two bytes, then piece by piece: the whole file is kept beside it)
    if (range === 'bytes=0-1' && !coming.has(req.url)) {
      coming.add(req.url);
      e.waitUntil(fetch(new Request(req.url)).then((r) => (r.ok && Number(r.headers.get('Content-Length') || 0) <= MOST_AUDIO ? c.put(new Request(req.url), r) : r.body?.cancel()))
        .catch(() => {}).finally(() => coming.delete(req.url)));
    }
    return fetch(req);
  }
  const r = await fetch(new Request(req.url));
  const size = Number(r.headers.get('Content-Length') || 0);
  if (!r.ok || !size || size > MOST_AUDIO) {
    if (!range || !r.ok) return r;
    r.body?.cancel();
    return fetch(req);
  }
  coming.add(req.url);
  e.waitUntil(c.put(new Request(req.url), r.clone()).catch(() => {}).finally(() => coming.delete(req.url)));
  if (!range) return r;
  return new Response(r.body, { status: 206, headers: { 'Content-Type': r.headers.get('Content-Type') || 'audio/mpeg',
    'Content-Range': `bytes 0-${size - 1}/${size}`, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (p === '/api/me' && url.searchParams.get('auth') === '1') return; // login must confirm a live session
  if (p === '/api/version' || p.startsWith('/web/recordings/') || p.startsWith('/api/admin/')) return;
  if (p === '/web/' || p === '/web/index.html') {
    e.respondWith(openApp(req));
    if (Date.now() - askedAt > 20000) e.waitUntil(new Promise((ok) => { setTimeout(ok, 1500); }).then(update).catch(() => {})); // (after the book is on the screen)
  } else if (PAGES.test(p) || SCRIPT.test(p)) {
    e.respondWith(cacheFirst(req));
  } else if (AUDIO.test(p)) {
    e.respondWith(audio(e, req));
  } else if (API.test(p)) {
    e.respondWith(networkFirst(req));
  } else if (p.startsWith('/web/')) {
    e.respondWith(req.mode === 'navigate' ? networkFirst(req) : appFile(req, p));
  }
});
