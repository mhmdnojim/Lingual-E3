// The website's own reading voice (POST /api/say), for browsers that cannot speak by themselves:
// browsers inside other apps, phones without voices. The server makes one sentence with a Natural
// voice, and it is played as ordinary sound, which every browser can do.
//
// - One <audio> for everything: an iPhone lets a page play a sound only from a touch, and an
//   <audio> that played once in a touch may play again later by itself (unlock()).
// - A sentence heard once is kept: in memory, and on this device (the cache "lingua-voice"), so it is
//   read at once the next time, also without internet.
const KEPT = 'lingua-voice';   // (sw.js leaves this cache alone; offline-lock.js empties it with the others)
const KEEP_MOST = 2500;        // sentences kept on this device (about 25 KB each)
const IN_MEMORY = 80;
const EVERY = 40;              // ms between two looks at where the sound is (for the word being said)

/** A very short silent sound (WAV), played in the first touch. */
function silence() {
  const n = 400, b = new DataView(new ArrayBuffer(44 + n));
  const put = (at, s) => [...s].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)));
  put(0, 'RIFF'); b.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, 8000, true); b.setUint32(28, 8000, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); put(36, 'data'); b.setUint32(40, n, true);
  for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' }));
}

let audio = null, unlocked = false, run = 0, timer = 0, playing = null, writes = 0;
const memory = new Map(); // key -> Promise of {info, url}

const keyOf = (parts, voices) => JSON.stringify([parts.map((p) => [p.lang, p.text]), [...new Set(parts.map((p) => p.lang))].map((l) => [l, voices[l] || ''])]);
const cacheUrl = (key) => `/web/say/?k=${encodeURIComponent(key)}`;
const store = () => (window.caches && window.isSecureContext ? caches.open(KEPT).catch(() => null) : Promise.resolve(null));

function element() {
  if (!audio) {
    audio = new Audio();
    audio.preload = 'auto';
    audio.setAttribute('playsinline', '');
  }
  return audio;
}

/** The server's answer in its parts: where every word is, and the sound. */
function opened(buffer) {
  const size = new DataView(buffer).getUint32(0);
  return { info: JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size))), url: URL.createObjectURL(new Blob([new Uint8Array(buffer, 4 + size)], { type: 'audio/mpeg' })) };
}

async function load(key, parts, voices) {
  const c = await store();
  const kept = await c?.match(cacheUrl(key)).catch(() => null);
  if (kept) return opened(await kept.arrayBuffer());
  const r = await fetch('/api/say', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parts, voices }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `The website answered ${r.status}.`);
  const buffer = await r.arrayBuffer(), out = opened(buffer);
  if (c) {
    c.put(cacheUrl(key), new Response(buffer, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {});
    if (++writes % 100 === 1) c.keys().then((all) => Promise.all(all.slice(0, Math.max(0, all.length - KEEP_MOST)).map((k) => c.delete(k)))).catch(() => {});
  }
  return out;
}

/** The sound of these parts ([{lang, text}]): asked for once, then kept. */
function sound(parts, voices) {
  const key = keyOf(parts, voices);
  let got = memory.get(key);
  if (got) memory.delete(key); // (put again at the end: the ones used least go first)
  else {
    got = load(key, parts, voices);
    got.catch(() => { if (memory.get(key) === got) memory.delete(key); });
  }
  memory.set(key, got);
  for (const [k, old] of memory) {
    if (memory.size <= IN_MEMORY) break;
    memory.delete(k);
    old.then((s) => { if (audio?.src !== s.url) URL.revokeObjectURL(s.url); }, () => {});
  }
  return got;
}

export const websiteVoice = {
  /** Can this browser play it at all? */
  possible: typeof window.Audio === 'function' && typeof window.fetch === 'function' && typeof window.TextDecoder === 'function',
  downUntil: 0, // the website's voice did not answer: not asked again before this time (ms)

  get ready() { return this.possible && Date.now() > this.downUntil; },
  get active() { return !!playing; },
  get begun() { return !!playing?.begun; },
  get paused() { return !!playing?.paused; },

  /** Call this inside a touch or click: from then on this page may play sounds by itself. */
  unlock() {
    if (unlocked || !this.possible || playing) return;
    unlocked = true;
    try {
      const a = element();
      a.src = silence();
      a.play()?.catch((e) => { if (e.name === 'NotAllowedError') unlocked = false; });
    } catch { /* (no sound here) */ }
  },

  /** Get a sentence ready before it is asked for. */
  prepare(parts, voices) { return this.ready && parts.length ? sound(parts, voices).then(() => true, () => false) : Promise.resolve(false); },

  /**
   * Read these parts. Callbacks: onWait() (it has to be fetched first), onStart(), onWord(part,
   * offset, length), onEnd(), onError({error, message}): error 'network' | 'touch' (the browser wants a
   * touch first) | 'sound'. rate: 0.5–2.
   */
  async play(parts, voices, { rate = 1, ownRate = false, onWait, onStart, onWord, onEnd, onError } = {}) {
    this.stop();
    const mine = ++run;
    const me = playing = { paused: false, ownRate };
    const slow = setTimeout(() => { if (mine === run) onWait?.(); }, 150);
    let got;
    try { got = await sound(parts, voices); } catch (e) {
      clearTimeout(slow);
      if (mine !== run) return;
      playing = null;
      this.downUntil = Date.now() + 20000;
      onError?.({ error: 'network', message: e.message });
      return;
    }
    clearTimeout(slow);
    if (mine !== run) return;
    const a = element(), words = got.info.words || [];
    let next = 0, over = false;
    const done = (fn, arg) => {
      if (mine !== run || over) return;
      over = true;
      clearInterval(timer);
      playing = null;
      fn?.(arg);
    };
    const look = () => {
      if (mine !== run || over) return;
      let said = null;
      while (next < words.length && words[next][0] <= a.currentTime + 0.03) said = words[next++];
      if (said) onWord?.(said[1], said[2], said[3]);
    };
    a.onended = () => { look(); done(onEnd); };
    a.onerror = () => done(onError, { error: 'sound', message: 'The sound could not be played.' });
    a.src = got.url;
    a.defaultPlaybackRate = a.playbackRate = Math.max(0.5, Math.min(2, Number(rate) || 1));
    me.start = () => {
      a.play().then(() => {
        if (mine !== run || over) return;
        if (me.paused) { a.pause(); return; }
        if (!me.begun) { me.begun = true; onStart?.(); }
        clearInterval(timer);
        timer = setInterval(look, EVERY);
        look();
      }, (e) => {
        if (mine !== run || me.paused) return; // (stopped or paused meanwhile)
        done(onError, e.name === 'NotAllowedError' ? { error: 'touch', message: 'Touch the sentence once more to hear it.' } : { error: 'sound', message: 'The sound could not be played.' });
      });
    };
    if (!me.paused) me.start();
  },

  /** Hold the sound where it is (true), to go on with resume(). */
  pause() {
    if (!playing || playing.paused) return false;
    playing.paused = true;
    clearInterval(timer);
    if (playing.start) element().pause();
    return true;
  },
  resume() {
    if (!playing?.paused) return false;
    playing.paused = false;
    playing.start?.();
    return true;
  },

  /** The speed changed in the settings while it reads. */
  setRate(rate) { if (playing && !playing.ownRate && audio) audio.playbackRate = Math.max(0.5, Math.min(2, Number(rate) || 1)); },

  stop() {
    run++;
    clearInterval(timer);
    if (!playing) return;
    playing = null;
    audio?.pause();
  },
};
