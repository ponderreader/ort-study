/* ORT Study 엔진 v1 — 책 데이터(book.enc.json)를 풀어 7개 섹션 학습 화면을 만든다.
   데이터 규칙: .claude/skills/ort-study/schema.md / 디자인: designs/3-ort-kids.md
   서버 없이 브라우저 안에서만 동작한다 (채점은 규칙 기반, 기록은 IndexedDB). */
(() => {
'use strict';

const SCRIPT = document.currentScript;
const BOOK_URL = (SCRIPT && SCRIPT.dataset.book) || 'book.enc.json';

// ───────────────────────── 작은 도구 ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let toastTimer;
function toast(msg) {
  let t = $('.toast');
  if (!t) { t = h('div', { class: 'toast' }); document.body.append(t); }
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2600);
}
function koBlock(text) { return text ? h('div', { class: 'ko' }, text) : null; }
// 영어 한 줄 + [해석] 버튼 + 숨은 해석
function enKo(enNode, ko, extra) {
  const koEl = koBlock(ko);
  const btn = ko ? h('button', { class: 'ko-btn', type: 'button', onclick: e => { e.stopPropagation(); koEl.classList.toggle('show'); } }, '해석') : null;
  return h('div', null, h('div', { class: 'en-line' }, extra || null, h('div', { class: 'grow' }, enNode), btn), koEl);
}

// ───────────────────────── 암호 풀기 ─────────────────────────
const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function decryptBook(enc, pw) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64d(enc.salt), iterations: enc.iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(enc.iv) }, key, b64d(enc.data));
  return JSON.parse(new TextDecoder().decode(buf));
}

// ───────────────────────── 저장소 ─────────────────────────
const DB = {
  db: null, mem: [], memId: 1,
  async open() {
    if (this.db || this.db === false) return this.db;
    try {
      this.db = await new Promise((res, rej) => {
        const r = indexedDB.open('ort-study', 1);
        r.onupgradeneeded = () => { const s = r.result.createObjectStore('items', { keyPath: 'id', autoIncrement: true }); s.createIndex('book', 'book'); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
    } catch { this.db = false; }
    return this.db;
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const tx = db.transaction('items', mode); const r = fn(tx.objectStore('items'));
      tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error);
    });
  },
  async add(item) {
    if (!(await this.open())) { item.id = this.memId++; this.mem.push(item); return item.id; }
    return this.run('readwrite', s => s.add(item));
  },
  async put(item) {
    if (!(await this.open())) { const i = this.mem.findIndex(x => x.id === item.id); if (i >= 0) this.mem[i] = item; return; }
    return this.run('readwrite', s => s.put(item));
  },
  async all(book) {
    if (!(await this.open())) return this.mem.filter(x => x.book === book);
    return this.run('readonly', s => s.index('book').getAll(book));
  },
  async clear(book) {
    const items = await this.all(book);
    if (!(await this.open())) { this.mem = this.mem.filter(x => x.book !== book); return; }
    await this.run('readwrite', s => { for (const it of items) s.delete(it.id); });
  },
};

// 입력한 답(글자)은 localStorage에 책별로
const State = {
  key: '', data: {}, timer: 0,
  load(bookId) { this.key = `ort:${bookId}:state`; try { this.data = JSON.parse(localStorage.getItem(this.key)) || {}; } catch { this.data = {}; } },
  get(group, id, fallback) { return (this.data[group] || {})[id] ?? fallback; },
  set(group, id, value) { (this.data[group] ||= {})[id] = value; clearTimeout(this.timer); this.timer = setTimeout(() => this.save(), 300); },
  save() { try { localStorage.setItem(this.key, JSON.stringify(this.data)); } catch {} },
  clear() { this.data = {}; localStorage.removeItem(this.key); },
};

// ───────────────────────── 음성 출력 (TTS) ─────────────────────────
const PRIORITY = {
  'en-GB': [/Libby.*Natural/i, /Sonia.*Natural/i, /Maisie.*Natural/i, /Ryan.*Natural/i, /Natural.*United Kingdom/i, /Google UK English Female/i, /Google UK English Male/i, /Serena|Kate|Daniel|Arthur|Martha/i],
  'en-US': [/Ana.*Natural/i, /Aria.*Natural/i, /Jenny.*Natural/i, /Emma.*Natural/i, /Guy.*Natural/i, /Natural.*United States/i, /Google US English/i, /Samantha|Alex|Ava|Allison/i],
};
const Voice = {
  accent: localStorage.getItem('ort:accent') || 'en-GB',
  rate: parseFloat(localStorage.getItem('ort:rate') || '0.8'),
  chosen: localStorage.getItem('ort:chosen') || '',
  list: [], cur: null, onchange: null,
  ok: 'speechSynthesis' in window,
  init() {
    if (!this.ok) return;
    const load = () => { this.list = speechSynthesis.getVoices().filter(v => /^en[-_]/i.test(v.lang)); this.onchange && this.onchange(); };
    load(); speechSynthesis.addEventListener?.('voiceschanged', load);
  },
  score(v) {
    const pats = PRIORITY[this.accent] || [];
    const i = pats.findIndex(p => p.test(v.name));
    let s = i >= 0 ? 100 - i * 5 : 0;
    if (v.lang.replace('_', '-').toLowerCase() === this.accent.toLowerCase()) s += 20;
    if (/Natural|Online|Neural/i.test(v.name)) s += 10;
    return s;
  },
  candidates() {
    const acc = this.accent.toLowerCase();
    const same = this.list.filter(v => v.lang.replace('_', '-').toLowerCase() === acc);
    return (same.length ? same : this.list).slice().sort((a, b) => this.score(b) - this.score(a));
  },
  best() {
    const c = this.candidates();
    return c.find(v => v.name === this.chosen) || c[0] || null;
  },
  set(k, v) {
    this[k] = v; localStorage.setItem('ort:' + k, String(v));
    if (k === 'accent') { this.chosen = ''; localStorage.removeItem('ort:chosen'); }
    this.onchange && this.onchange();
  },
  // AI 원어민 음성(OpenAI TTS, 중계 서버 /tts)을 먼저 쓴다. 목록에서 브라우저 목소리를 직접 고르면 그것을 쓴다
  useAI() { return !!TTS.url && Date.now() > TTS.coolUntil; }, // 앱 전체 읽어 주기는 AI 원어민 음성으로 통일 (브라우저 음성은 중계 오류 때만)
  // 다음에 읽을 글을 미리 받아 둔다 (전체듣기에서 문장 사이 기다림 줄이기)
  prefetch(text) { const say = String(text || '').replace(/\*\*/g, '').replace(/\s\/\s/g, ' ').trim(); if (say && this.useAI()) ttsAudio(say, TTS.voice[this.accent] || TTS.voice['en-GB']).catch(() => {}); },
  speak(text, opts = {}) {
    const say = String(text || '').replace(/\*\*/g, '').replace(/\s\/\s/g, ' ').trim();
    this.stop();
    if (!say) return Promise.resolve('none');
    const rate = opts.rate || this.rate;
    if (!this.useAI()) return this.speakBrowser(say, rate);
    const token = { ai: true }; this.cur = token;
    return new Promise(resolve => {
      const done = r => { if (this.cur === token) this.cur = null; resolve(r); };
      token._resolve = done;
      ttsAudio(say, TTS.voice[this.accent] || TTS.voice['en-GB']).then(url => {
        if (this.cur !== token) return; // 기다리는 사이에 멈추거나 다른 소리를 눌렀다
        const a = TTS.player;
        a.onended = () => done('end'); a.onerror = () => done('error');
        a.src = url; a.preservesPitch = true; a.defaultPlaybackRate = a.playbackRate = rate; // src를 바꾸면 속도가 되돌아가므로 뒤에 정한다
        a.play().catch(() => { if (this.cur === token) { this.cur = null; this.speakBrowser(say, rate).then(resolve); } });
      }).catch(() => {
        // 중계 서버 오류일 때만 브라우저 음성으로 대신 (30초 동안은 바로 브라우저 음성)
        TTS.coolUntil = Date.now() + 30000;
        if (this.cur !== token) return;
        this.cur = null; this.speakBrowser(say, rate).then(resolve);
      });
    });
  },
  speakBrowser(say, rate) {
    return new Promise(resolve => {
      if (!this.ok) return resolve('none');
      const u = new SpeechSynthesisUtterance(say);
      const v = this.best();
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = this.accent;
      u.rate = rate;
      const done = r => { if (this.cur === u) this.cur = null; resolve(r); };
      u.onend = () => done('end'); u.onerror = () => done('error');
      u._resolve = done; this.cur = u;
      speechSynthesis.speak(u);
    });
  },
  stop() {
    const u = this.cur; this.cur = null;
    try { TTS.player.pause(); } catch {}
    if (this.ok) speechSynthesis.cancel();
    if (u && u._resolve) u._resolve('stopped');
  },
};
// OpenAI TTS: POST { text, voice, speed } → audio/mpeg. 같은 글·목소리·속도는 메모리 → IndexedDB 순서로 찾고, 없을 때만 서버를 부른다
const TTS = {
  url: 'https://silent-brook-1cbb.byuseul2.workers.dev/tts',
  voice: { 'en-GB': 'fable', 'en-US': 'nova' },
  timeoutMs: 15000, coolUntil: 0, max: 120,
  cache: new Map(), // key → Promise<blob URL>
  player: typeof Audio !== 'undefined' ? new Audio() : { pause() {}, play: () => Promise.reject() },
};
// 받은 음성은 기기의 IndexedDB('ort-tts')에도 보관 → 새로고침·다시 열어도 서버를 다시 부르지 않는다.
// 학습 기록 DB('ort-study')와 따로 둔다. 최대 TTS_DB_MAX개, 넘으면 가장 오래 안 쓴 것부터 지운다
const TTS_DB_MAX = 400;
// 중계 서버의 모델·성우·말투를 바꾸면 이 번호를 올린다 (기기에 저장된 예전 음성을 다시 쓰지 않게)
const TTS_VER = 3;
const TtsDB = {
  db: null,
  open() {
    if (this.db) return this.db;
    this.db = new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('no idb'));
      const r = indexedDB.open('ort-tts', 1);
      r.onupgradeneeded = () => { const s = r.result.createObjectStore('audio', { keyPath: 'k' }); s.createIndex('t', 't'); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    this.db.catch(() => {});
    return this.db;
  },
  async get(k) {
    try {
      const db = await this.open();
      const rec = await new Promise((res, rej) => { const q = db.transaction('audio').objectStore('audio').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      if (!rec || !rec.blob || !rec.blob.size) return null;
      if (Date.now() - rec.t > 3600e3) { rec.t = Date.now(); db.transaction('audio', 'readwrite').objectStore('audio').put(rec); } // 최근에 쓴 것 표시 (자주 쓰지 않게 1시간 간격)
      return rec.blob;
    } catch { return null; }
  },
  async put(k, blob) {
    try {
      const db = await this.open();
      await new Promise((res, rej) => { const tx = db.transaction('audio', 'readwrite'); tx.objectStore('audio').put({ k, blob, t: Date.now() }); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
      const n = await new Promise(res => { const q = db.transaction('audio').objectStore('audio').count(); q.onsuccess = () => res(q.result); q.onerror = () => res(0); });
      if (n <= TTS_DB_MAX) return;
      const tx = db.transaction('audio', 'readwrite'); let drop = n - TTS_DB_MAX;
      tx.objectStore('audio').index('t').openCursor().onsuccess = e => { const c = e.target.result; if (!c || drop-- <= 0) return; c.delete(); c.continue(); };
    } catch {}
  },
};
function ttsAudio(text, voice) {
  const key = `v${TTS_VER}|${voice}|${text}`;
  const hit = TTS.cache.get(key);
  if (hit) { TTS.cache.delete(key); TTS.cache.set(key, hit); return hit; } // 최근에 쓴 것을 뒤로 (오래된 것부터 지운다)
  const p = (async () => {
    const saved = await TtsDB.get(key);
    if (saved) return URL.createObjectURL(saved);
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), TTS.timeoutMs);
    try {
      const res = await fetch(TTS.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice, speed: 1 }), signal: ctl.signal });
      if (!res.ok) throw new Error('tts ' + res.status);
      const blob = await res.blob();
      if (!blob.size || !/audio|mpeg|octet/.test(blob.type || 'audio/mpeg')) throw new Error('tts type ' + blob.type);
      TtsDB.put(key, blob);
      return URL.createObjectURL(blob);
    } finally { clearTimeout(tm); }
  })();
  p.catch(() => TTS.cache.delete(key)); // 실패한 것은 보관하지 않는다
  TTS.cache.set(key, p);
  while (TTS.cache.size > TTS.max) { const [k, old] = TTS.cache.entries().next().value; TTS.cache.delete(k); old.then(u => URL.revokeObjectURL(u), () => {}); }
  return p;
}
// iPhone 등: 첫 터치 때 오디오 재생기를 깨워 두어야 나중에 자동으로 소리를 낼 수 있다
function silentWav() { const n = 800, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0))); w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true); return URL.createObjectURL(new Blob([b], { type: 'audio/wav' })); }
document.addEventListener('pointerdown', () => { try { const a = TTS.player; if (!a.src) { a.src = silentWav(); a.play().catch(() => {}); } } catch {} }, { once: true, capture: true });

// ───────────────────────── 녹음 + 음성 인식 ─────────────────────────
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
let activeCapture = null;
// 아이폰·아이패드(사파리·홈 화면 앱): 브라우저 음성 인식(webkitSpeechRecognition)이 녹음(MediaRecorder)과 마이크를 다투어
// 녹음이 비거나 끊긴다 → 중계 서버(OpenAI)를 쓸 수 있으면 브라우저 인식은 끈다 (실시간 자막 대신 '듣고 있어요')
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// 소리 크기 분석용 AudioContext 하나를 같이 쓴다. iOS는 터치(사용자 동작) 안에서 만들거나 resume해야 '실행 중'이 되므로
// 첫 터치 때 미리 깨워 두고, 녹음할 때마다 다시 resume한다 (멈춘 채면 소리 크기가 모두 0 → 무음으로 잘못 막힘)
const MIC_AC_CLASS = window.AudioContext || window.webkitAudioContext;
let MIC_AC = null;
function micAudioContext() {
  if (!MIC_AC_CLASS) return null;
  if (!MIC_AC || MIC_AC.state === 'closed') { try { MIC_AC = new MIC_AC_CLASS(); } catch { MIC_AC = null; } }
  return MIC_AC;
}
document.addEventListener('pointerdown', () => { const ac = micAudioContext(); if (ac && ac.state !== 'running') ac.resume().catch(() => {}); }, { capture: true, passive: true });

// 녹음 파일 → Cloudflare Worker 중계 → OpenAI 음성 인식(gpt-4o-mini-transcribe). API 키는 중계 서버에만 있다.
// 오프라인이거나 중계가 실패하면 같은 녹음 동안 함께 돌린 브라우저 SpeechRecognition 결과로 대신한다.
const STT = { url: 'https://silent-brook-1cbb.byuseul2.workers.dev', model: 'gpt-4o-mini-transcribe', timeoutMs: 20000 };
const cloudSTT = () => !!(STT.url && canRecord && navigator.onLine !== false);
// 등장인물 이름: ORT 단골 인물 중 이 책에 나오는 이름 + 문장 가운데에 대문자로 나오는 낱말
const ORT_NAMES = ['Biff', 'Chip', 'Kipper', 'Floppy', 'Mum', 'Dad', 'Gran', 'Wilf', 'Wilma', 'Nadim', 'Anneena', 'Wilf\'s', 'Kipper\'s'];
let NAMES_CACHE = null;
function bookNames() {
  if (NAMES_CACHE) return NAMES_CACHE;
  // 책에서 정해 둔 이름(meta.sttNames)이 있으면 그것만 쓴다
  const fixed = BOOK && BOOK.meta && Array.isArray(BOOK.meta.sttNames) ? BOOK.meta.sttNames.filter(Boolean) : null;
  if (fixed && fixed.length) return (NAMES_CACHE = fixed);
  const set = new Set();
  const texts = (BOOK && BOOK.pages || []).flatMap(p => (p.sentences || []).map(s => s.text || ''));
  for (const t of texts) {
    for (const n of ORT_NAMES) if (!n.includes('\'') && new RegExp(`\\b${n}\\b`).test(t)) set.add(n);
    t.split(/(?<=[.!?]["']?)\s+/).forEach(sent => sent.split(/\s+/).slice(1).forEach(w => { const m = w.match(/^["'(]?([A-Z][a-z]+)/); if (m && m[1] !== 'I') set.add(m[1]); }));
  }
  return (NAMES_CACHE = [...set]);
}
// prompt 힌트: 등장인물 이름 + 대명사 + 읽을 원문(또는 질문). 고유명사·he/she를 바로 알아듣게 한다
// namesOnly(스피킹): 등장인물 이름만 — 대명사·문장을 넣지 않아 무음·잡음에 정답 문장을 지어내지 못하게
function sttPrompt(hint, namesOnly = false) {
  if (namesOnly) { const n = bookNames(); return n.length ? n.join(', ') + '.' : ''; }
  const names = bookNames();
  return [names.length ? `${names.join(', ')} (he, she, they).` : '', hint || ''].join(' ').replace(/\s+/g, ' ').trim().slice(0, 900);
}
async function cloudTranscribe(blob, hint, namesOnly = false) {
  const ext = /mp4|m4a|aac/.test(blob.type) ? 'mp4' : /ogg/.test(blob.type) ? 'ogg' : /wav/.test(blob.type) ? 'wav' : 'webm';
  const fd = new FormData();
  fd.append('file', blob, 'speech.' + ext);
  fd.append('model', STT.model);
  fd.append('language', 'en');
  fd.append('response_format', 'json');
  const prompt = sttPrompt(hint, namesOnly); if (prompt) fd.append('prompt', prompt);
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), STT.timeoutMs);
  try {
    const res = await fetch(STT.url, { method: 'POST', body: fd, signal: ctl.signal });
    if (!res.ok) throw new Error('relay ' + res.status);
    const j = await res.json();
    if (typeof j.text !== 'string') throw new Error('no text');
    return j.text.replace(/\s+/g, ' ').trim();
  } finally { clearTimeout(tm); }
}

// lang: 인식 언어 (유창성은 영국 원서라 en-GB 고정), alternatives: 후보 수, target: 읽어야 할 원문(후보 중 원문에 가장 가까운 것을 고른다)
// hint: 음성 인식 prompt에 넣을 글 (undefined면 target, ''면 이름·대명사만)
// autoStopMs: 말을 시작한 뒤 이만큼 조용하면 스스로 끝낸다 (스피킹용 VAD). 0이면 버튼으로만 끝낸다
async function startCapture({ onInterim, lang, alternatives = 1, target, hint, autoStopMs = 0, namesOnly = false } = {}) {
  const vad = { cb: null, fired: false, noise: null, run: 0, spoke: false, last: 0 };
  if (activeCapture) await activeCapture.stop();
  Voice.stop();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const chunks = [];
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.start(250);

  // 소리 크기(RMS)를 20ms마다 적어 둔다 → 쉼·강세 추정에 쓴다
  const ac = micAudioContext();
  let iv = 0, src = null; const frames = [], pitches = [];
  if (ac) {
    if (ac.state !== 'running') await Promise.race([ac.resume().catch(() => {}), sleep(600)]);
    // 20ms마다 소리 크기(RMS)와 음높이(Hz, 자기상관; 무성음·조용하면 0) → 쉼·강세·억양 분석
    src = ac.createMediaStreamSource(stream); const an = ac.createAnalyser();
    an.fftSize = 2048; src.connect(an); const buf = new Float32Array(an.fftSize); const sr = ac.sampleRate;
    iv = setInterval(() => {
      an.getFloatTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      const rms = Math.sqrt(s / buf.length);
      frames.push(rms); pitches.push(rms > 0.006 ? pitchOf(buf, sr) : 0); frameTimes.push(performance.now() - t0);
      if (autoStopMs) {
        // 배경 소리 크기는 조용한 순간에만 따라가고, 그 3배(최소 0.012)를 60ms 넘게 넘으면 말소리로 본다
        const t = performance.now() - t0;
        if (vad.noise == null) vad.noise = Math.min(rms, 0.02);
        const thr = Math.max(0.012, vad.noise * 3);
        if (rms > thr) { if (++vad.run >= 3) { vad.spoke = true; vad.last = t; } } else { vad.run = 0; vad.noise = vad.noise * 0.95 + rms * 0.05; }
        if (vad.spoke && !vad.fired && t - vad.last >= autoStopMs && vad.cb) { vad.fired = true; vad.cb(); }
      }
    }, 20);
  }
  const frameTimes = [], events = []; // events: 음성 인식 결과가 들어온 시각과 그때까지의 글 → 단어별 시각 추정

  // finals: 확정된 구간마다 후보 문장 목록 [[후보1, 후보2, 후보3], …]
  const finals = []; let interim = ''; let rec = null; let listening = !!SR; let recDone = Promise.resolve();
  const tw = target ? words(target) : null;
  const pick = alts => {
    if (!tw || alts.length < 2) return alts[0];
    // 원문 낱말과 맞는 개수가 가장 많고, 덧붙은 낱말이 적은 후보
    const score = a => { const ws = words(a); const { ops } = align(tw, ws, near); return ops.filter(o => o.op === 'eq').length * 2 - ops.filter(o => o.op === 'ins').length; };
    return alts.reduce((b, a) => (score(a) > score(b) ? a : b), alts[0]);
  };
  const finalText = () => finals.map(pick).join(' ').replace(/\s+/g, ' ').trim();
  let restarts = 0, lastStart = 0;
  if (IOS && cloudSTT()) listening = false;
  const startRec = () => {
    rec = new SR(); rec.lang = lang || Voice.accent; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = alternatives;
    let endResolve; recDone = new Promise(r => { endResolve = r; });
    rec.onresult = e => {
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finals.push([...r].map(a => a.transcript.trim()).filter(Boolean)); else interim += r[0].transcript;
      }
      const fin = finalText();
      events.push({ t: performance.now() - t0, text: (fin + ' ' + interim).trim() });
      onInterim && onInterim(fin, interim.trim());
    };
    rec.onerror = e => { if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) listening = false; };
    // 크롬은 조용하면 몇 초 뒤 인식을 스스로 끝낸다 → [말하기 완료]를 누를 때까지 다시 켠다 (너무 빨리 되풀이되면 잠깐 쉬었다가)
    rec.onend = () => {
      if (!listening || restarts > 60) return endResolve();
      restarts++;
      const wait = performance.now() - lastStart < 400 ? 300 : 0;
      setTimeout(() => { if (!listening) return endResolve(); try { startRec(); } catch { endResolve(); } }, wait);
    };
    lastStart = performance.now();
    try { rec.start(); } catch { endResolve(); }
  };
  if (SR && listening) startRec();
  const t0 = performance.now();

  const cap = {
    async stop() {
      if (cap.stopped) return cap.result;
      cap.stopped = true;
      listening = false;
      try { rec && rec.stop(); } catch {}
      await Promise.race([recDone, sleep(2000)]);
      if (interim.trim()) finals.push([interim.trim()]);
      const blob = await new Promise(res => {
        if (mr.state === 'inactive') return res(new Blob(chunks, { type: mr.mimeType || 'audio/webm' }));
        mr.onstop = () => res(new Blob(chunks, { type: mr.mimeType || 'audio/webm' }));
        mr.stop();
      });
      stream.getTracks().forEach(t => t.stop());
      clearInterval(iv); try { src && src.disconnect(); } catch {}
      // 분석기가 한 번도 돌지 못했으면(소리 크기가 모두 0 — iOS에서 AudioContext가 멈춘 채) 무음 검사·끊어 읽기 분석을 건너뛴다
      if (frames.length && frames.every(x => x === 0)) { frames.length = 0; pitches.length = 0; frameTimes.length = 0; }
      if (activeCapture === cap) activeCapture = null;
      const duration = (performance.now() - t0) / 1000;
      let transcript = finalText(), stt = 'browser', sttError = null, evs = events;
      // 말소리가 실제로 있을 때만 중계 서버로 보낸다 (무음에 prompt 글을 지어내는 것 방지 + 비용 절약)
      // 무음 사전 차단: 목소리가 없으면 음성 인식(OpenAI·브라우저 모두)을 쓰지 않는다 (무음 환각 방지)
      const vc = voiceCheck(frames);
      if (!vc.ok) {
        cap.result = { blob, transcript: '', silent: true, voice: vc, stt: 'none', sttError: null, alternatives: [], lang: lang || Voice.accent, frames, pitches, frameTimes, events: [], browserTranscript: finalText(), duration };
        return cap.result;
      }
      if (!cloudSTT()) sttError = navigator.onLine === false ? 'offline' : null;
      else if (blob.size > 2000) {
        cap.onPhase && cap.onPhase('cloud');
        try { transcript = await cloudTranscribe(blob, hint != null ? hint : target, namesOnly); stt = 'cloud'; evs = []; }
        catch (e) { sttError = e && e.name === 'AbortError' ? 'timeout' : String(e && e.message || e); }
      }
      cap.result = { blob, transcript, stt, sttError, alternatives: finals, lang: lang || Voice.accent, frames, pitches, frameTimes, events: evs, browserTranscript: finalText(), duration };
      return cap.result;
    },
  };
  cap.vad = vad;
  activeCapture = cap;
  return cap;
}

// 목소리 있는지 검사 (20ms 소리 크기 기록): 배경 소리(10% 지점)의 3배(가장 큰 소리의 1/4 이하)이면서 0.01을 넘는 프레임을 '유음'으로 본다.
// 유음이 모두 합쳐 0.25초 미만이거나 가장 큰 소리가 0.02 미만이면 무음 → 음성 인식을 부르지 않는다
const VOICE_MIN_MS = 250, VOICE_MIN_PEAK = 0.02;
function voiceCheck(frames) {
  if (!frames || frames.length < 5) return { ok: true, voicedMs: null, peak: null }; // 소리 크기를 못 재는 브라우저는 검사하지 않는다
  const sorted = [...frames].sort((a, b) => a - b), noise = sorted[Math.floor(sorted.length * 0.1)], peak = sorted[sorted.length - 1];
  const thr = Math.max(0.01, Math.min(noise * 3, peak * 0.25)); // 처음부터 끝까지 말한 녹음도 유음으로 잡히게 상한
  const voicedMs = frames.filter(x => x > thr).length * 20;
  return { ok: voicedMs >= VOICE_MIN_MS && peak >= VOICE_MIN_PEAK, voicedMs, peak: +peak.toFixed(4), noise: +noise.toFixed(4) };
}
// 녹음 버튼 묶음: [● 녹음 시작] → [■ 정지 및 제출]
// capture: startCapture 옵션 (lang, alternatives, target). caption: 큰 실시간 자막 칸 (AI 대화용)
function recorderUI({ startLabel = '● 녹음 시작', stopLabel = '■ 정지 및 제출', onResult, allowType = true, small = false, capture = {}, caption = false }) {
  const live = h('div', { class: caption ? 'live caption' : 'live' });
  const typed = h('input', { type: 'text', placeholder: '음성 인식이 안 되면 여기에 입력하고 Enter' });
  const startBtn = h('button', { class: 'btn berry' + (small ? ' small' : ''), type: 'button' }, startLabel);
  const stopBtn = h('button', { class: 'btn ink hidden' + (small ? ' small' : ''), type: 'button' }, stopLabel);
  let cap = null, busy = false;
  // 확정된 말은 진하게, 아직 듣는 중인 말은 흐리게
  const showLive = (fin, inter) => { live.innerHTML = ''; live.append(h('span', { class: 'fin' }, fin || ''), ' ', h('span', { class: 'inter' }, inter || '')); };
  const start = async () => {
    if (busy || cap && !cap.stopped) return;
    if (!canRecord) { toast('이 브라우저는 녹음을 지원하지 않아요. 아래 칸에 입력해 주세요.'); typedWrap.classList.remove('hidden'); return; }
    busy = true;
    try {
      cap = await startCapture({ ...capture, onInterim: showLive });
    } catch (e) {
      busy = false; toast(IOS ? '마이크를 쓸 수 없어요. 아이폰 설정 → Safari(또는 앱) → 마이크를 허용한 뒤 다시 눌러 주세요.' : '마이크를 쓸 수 없어요. 브라우저(주소창 자물쇠 → 사이트 설정)에서 마이크를 허용해 주세요.'); typedWrap.classList.remove('hidden'); return;
    }
    busy = false;
    cap.onPhase = () => { stopBtn.textContent = '알아듣는 중…'; };
    if (capture.autoStopMs) cap.vad.cb = () => stopBtn.onclick();
    live.textContent = SR || cloudSTT() ? (caption ? (capture.autoStopMs ? `🎙 듣고 있어요… 천천히 생각하며 말해도 돼요. 다 말하면 [말하기 완료]를 누르거나, ${capture.autoStopMs / 1000}초 동안 조용하면 자동으로 보내요.` : '🎙 듣고 있어요… 다 말하면 [말하기 완료]를 눌러요.') : '듣고 있어요…') : '녹음 중… (인터넷이 끊겨 있고 이 브라우저는 음성 인식이 없어 녹음만 돼요)';
    startBtn.classList.add('hidden'); stopBtn.classList.remove('hidden'); stopBtn.classList.add('recording');
    stopBtn.dataset.armedAt = String(Date.now());
  };
  startBtn.onclick = start;
  stopBtn.onclick = async () => {
    if (!cap || stopBtn.disabled) return;
    // 녹음 시작 직후 0.7초 안의 탭은 무시 (두 번 톡 눌러 바로 멈추는 오터치 방지; 자동 종료는 그대로)
    if (!cap.vad.fired && Date.now() - +(stopBtn.dataset.armedAt || 0) < 700) return;
    stopBtn.disabled = true; stopBtn.textContent = '정리하는 중…';
    const r = await cap.stop();
    stopBtn.disabled = false; stopBtn.textContent = stopLabel; stopBtn.classList.add('hidden'); stopBtn.classList.remove('recording'); startBtn.classList.remove('hidden');
    startBtn.textContent = '● 다시 녹음';
    if (r.silent) { live.innerHTML = ''; live.append(h('div', { class: 'silent-msg' }, '🎤 목소리가 들리지 않았어요. 마이크 가까이에서 다시 말해 보세요!')); return; }
    live.textContent = r.transcript ? `들린 말: “${r.transcript}”` : '말소리를 알아듣지 못했어요. 다시 녹음하거나 아래에 입력해 주세요.';
    if (r.stt === 'browser' && (r.sttError || (r.transcript && !cloudSTT()))) live.append(h('div', { class: 'small mute' }, '(인터넷 연결이나 음성 인식 서버 문제로 브라우저 음성 인식을 대신 썼어요)'));
    if (!r.transcript) typedWrap.classList.remove('hidden');
    onResult && onResult(r);
  };
  typed.onkeydown = e => {
    if (e.key === 'Enter' && typed.value.trim()) { onResult && onResult({ blob: null, transcript: typed.value.trim(), frames: [], duration: 0, typed: true }); typed.value = ''; }
  };
  const typedWrap = h('div', { class: allowType && ((!SR && !cloudSTT()) || !canRecord) ? '' : 'hidden', style: 'margin-top:8px;width:100%' }, typed);
  const el = h('div', null, h('div', { class: 'rec-row' }, startBtn, stopBtn), live, typedWrap);
  el.start = start; // 바깥에서 자동으로 듣기 시작 (AI 질문을 다 읽은 뒤)
  return el;
}
// 유창하게 읽기용 인식 설정: 영국 원서라 en-GB, 후보 3개 중 원문에 가장 가까운 것
// 음성 인식 prompt에는 원문을 넣지 않는다 (원문대로 고쳐 받아써서 빠뜨림·오독을 가리지 않게) → 등장인물 이름 + 대명사만
const FLUENCY_CAPTURE = target => ({ lang: 'en-GB', alternatives: 3, target, hint: '' });
// 스피킹(AI 대화) 자동 종료: 말을 시작한 뒤 4.5초 동안 조용하면 보낸다 (초등학생이 생각하느라 멈춰도 잘리지 않게, 최소 4초 이상)
const SPEAK_SILENCE_MS = 4500;
function audioEl(blob) { return blob ? h('audio', { controls: true, src: URL.createObjectURL(blob) }) : null; }

// ───────────────────────── 글자 비교 도구 ─────────────────────────
const NUMW = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const CONTR = [[/\bcan't\b/g, 'can not'], [/\bwon't\b/g, 'will not'], [/\bshan't\b/g, 'shall not'], [/n't\b/g, ' not'], [/'m\b/g, ' am'], [/'re\b/g, ' are'], [/'ll\b/g, ' will'], [/'ve\b/g, ' have'], [/\bcannot\b/g, 'can not']];
// 영국식·미국식 철자·어휘 동치: 두 쪽 모두 같은 '대표 형태'로 바꿔서 비교한다 (ORT는 영국 원서)
const UKUS_WORDS = {
  mum: 'mom', mummy: 'mom', mommy: 'mom', momma: 'mom', mama: 'mom', mam: 'mom', mums: 'moms', mummies: 'moms', mommies: 'moms',
  daddy: 'dad', dada: 'dad', daddies: 'dads',
  grey: 'gray', greys: 'grays', greyish: 'grayish',
  aeroplane: 'airplane', aeroplanes: 'airplanes', plane: 'plane',
  biscuit: 'cookie', biscuits: 'cookies', sweets: 'candy', jumper: 'sweater', jumpers: 'sweaters',
  holiday: 'vacation', holidays: 'vacations', rubbish: 'trash', bin: 'trashcan', dustbin: 'trashcan',
  lorry: 'truck', lorries: 'trucks', pavement: 'sidewalk', autumn: 'fall', football: 'soccer', maths: 'math',
  torch: 'flashlight', torches: 'flashlights', nappy: 'diaper', nappies: 'diapers', pram: 'stroller', prams: 'strollers',
  telly: 'tv', television: 'tv', film: 'movie', films: 'movies', shop: 'store', shops: 'stores', mobile: 'cellphone',
  pyjamas: 'pajamas', jewellery: 'jewelry', programme: 'program', programmes: 'programs', practise: 'practice', practised: 'practiced', practising: 'practicing',
  plough: 'plow', ploughed: 'plowed', mould: 'mold', moustache: 'mustache', cosy: 'cozy', doughnut: 'donut', doughnuts: 'donuts',
  tyre: 'tire', tyres: 'tires', kerb: 'curb', storey: 'story', cheque: 'check', sceptical: 'skeptical', defence: 'defense', offence: 'offense', licence: 'license',
  ok: 'okay', o: 'oh', mr: 'mister', mrs: 'missus',
};
function ukus(w) {
  if (UKUS_WORDS[w]) return UKUS_WORDS[w];
  let m;
  if ((m = w.match(/^(col|fav|neighb|harb|hon|flav|behavi|hum|lab|rum|arm|od|vap|val|savi|glam|parl|cand|ard|clam|vig|splend)our(s|ed|ing|ite|ites|ful|less|hood|able|ism)?$/))) return m[1] + 'or' + (m[2] || '');
  if ((m = w.match(/^(real|organ|recogn|apolog|memor|critic|emphas|summar|categor|special|familiar|personal|colon|civil|fertil|harmon|idol|legal|local|modern|norm|optim|popular|priorit|sympath|tranquil|visual|author|terror|vapor|agon|standard|energ|final|global|hospital|ideal|immun|jeopard|magnet|maxim|minim|mobil|neutral|patron|polar|real|social|stabil|steril|subsid|util)is(e|ed|es|ing|ation|ations|er|ers)$/))) return m[1] + 'iz' + m[2];
  if ((m = w.match(/^(cent|theat|met|lit|fib|spect|somb|calib|lust|sab|manoeuv)re(s|d)?$/))) return m[1] + 'er' + (m[2] || '');
  if ((m = w.match(/^(travel|cancel|label|model|level|fuel|quarrel|signal|tunnel|channel|counsel|dial|duel|equal|jewel|marvel|pedal|shovel|total|yodel|snorkel|sentinel|libel|grovel)l(ed|ing|er|ers|ous)$/))) return m[1] + m[2];
  if (w === 'manoeuvre') return 'maneuver';
  return w;
}
function clean(s) { return String(s ?? '').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/\*\*/g, '').replace(/\[\[|\]\]/g, ''); }
function words(s) {
  let t = clean(s).toLowerCase();
  for (const [re, rep] of CONTR) t = t.replace(re, rep);
  return t.replace(/\s\/\s/g, ' ').replace(/[^a-z0-9'\s-]/g, ' ').replace(/-/g, ' ').split(/\s+/)
    .map(w => w.replace(/^'+|'+$/g, '')).filter(Boolean).map(w => (/^\d+$/.test(w) && NUMW[+w]) || w)
    .map(w => (w.endsWith("'s") ? ukus(w.slice(0, -2)) + "'s" : ukus(w)));
}
const norm = s => words(s).join(' ');

const IRREG = { went: 'go', gone: 'go', saw: 'see', seen: 'see', ran: 'run', came: 'come', ate: 'eat', eaten: 'eat', had: 'have', got: 'get', made: 'make', said: 'say', took: 'take', taken: 'take', found: 'find', felt: 'feel', gave: 'give', given: 'give', told: 'tell', thought: 'think', began: 'begin', fell: 'fall', fallen: 'fall', flew: 'fly', flown: 'fly', knew: 'know', known: 'know', left: 'leave', lost: 'lose', met: 'meet', sat: 'sit', stood: 'stand', swam: 'swim', woke: 'wake', wrote: 'write', written: 'write', bought: 'buy', brought: 'bring', caught: 'catch', did: 'do', done: 'do', was: 'be', were: 'be', been: 'be', is: 'be', are: 'be', am: 'be', drew: 'draw', drove: 'drive', broke: 'break', broken: 'break', built: 'build', dug: 'dig', fed: 'feed', fought: 'fight', froze: 'freeze', grew: 'grow', hid: 'hide', held: 'hold', hurt: 'hurt', kept: 'keep', led: 'lead', let: 'let', lit: 'light', put: 'put', read: 'read', rode: 'ride', rang: 'ring', rose: 'rise', sang: 'sing', sent: 'send', shook: 'shake', shut: 'shut', slept: 'sleep', slid: 'slide', spoke: 'speak', spent: 'spend', stuck: 'stick', swung: 'swing', taught: 'teach', threw: 'throw', understood: 'understand', wore: 'wear', won: 'win', blew: 'blow', bit: 'bite', chose: 'choose', forgot: 'forget', heard: 'hear', meant: 'mean', paid: 'pay' };
const reEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function stem(w) {
  w = String(w).toLowerCase();
  if (IRREG[w]) return IRREG[w];
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ing')) { let b = w.slice(0, -3); if (/([b-df-hj-np-tv-z])\1$/.test(b)) b = b.slice(0, -1); return b; }
  if (w.length > 4 && w.endsWith('ied')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('ed')) { let b = w.slice(0, -2); if (/([b-df-hj-np-tv-z])\1$/.test(b)) b = b.slice(0, -1); return b; }
  if (w.length > 4 && /(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
// 'like'/'liked'처럼 e로 끝나는 동사 차이를 줄이려고 끝 e도 뗀다
const key = w => stem(w).replace(/e$/, '');
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
const near = (a, b) => a === b || key(a) === key(b) || (a.length >= 4 && b.length >= 4 && lev(a, b) <= 1);
// 단어 배열 정렬(맞음/바뀜/빠짐/더함)
function align(target, heard, eq = (a, b) => a === b) {
  const m = target.length, n = heard.length;
  const d = Array.from({ length: m + 1 }, (_, i) => { const r = new Array(n + 1).fill(0); r[0] = i; return r; });
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    const c = eq(target[i - 1], heard[j - 1]) ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
  }
  const ops = []; let i = m, j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (eq(target[i - 1], heard[j - 1]) ? 0 : 1)) {
      ops.unshift({ op: eq(target[i - 1], heard[j - 1]) ? 'eq' : 'sub', t: target[i - 1], w: heard[j - 1], ti: i - 1 }); i--; j--;
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) { ops.unshift({ op: 'del', t: target[i - 1], ti: i - 1 }); i--; }
    else { ops.unshift({ op: 'ins', w: heard[j - 1] }); j--; }
  }
  return { ops, dist: d[m][n] };
}
function lcs(a, b) {
  const m = a.length, n = b.length; const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = a[i - 1] === b[j - 1] ? d[i - 1][j - 1] + 1 : Math.max(d[i - 1][j], d[i][j - 1]);
  const out = []; let i = m, j = n;
  while (i > 0 && j > 0) { if (a[i - 1] === b[j - 1]) { out.unshift(a[i - 1]); i--; j--; } else if (d[i - 1][j] >= d[i][j - 1]) i--; else j--; }
  return out;
}
function containsPhrase(text, phrase) {
  const t = ' ' + words(text).map(key).join(' ') + ' ';
  const p = words(phrase).map(key).join(' ');
  return !!p && t.includes(' ' + p + ' ');
}
function keywordCheck(text, groups = [], minHits) {
  const hits = [], misses = [];
  for (const g of groups) (g.some(k => containsPhrase(text, k)) ? hits : misses).push(g);
  const need = minHits ?? Math.ceil(groups.length * 0.6);
  return { pass: hits.length >= need && words(text).length > 0, hits, misses, need };
}

// ───────────────────────── 기본 문법 규칙 ─────────────────────────
const BASE_VERBS = new Set(('go like want have do play run look see say make get come eat live love need know think feel help find take give read sing jump swim fly climb walk cry laugh sleep sit stand open close push pull try fix ride wish hope miss call shout smile wait watch work hide win lose catch throw build draw write ' +
  'pick kick drop pat put hit hop skip dig paint brush fetch lick chase dash twist bring keep wear wash cook clean carry turn stop start drink bake buy pay show tell ask answer learn listen hear move pass point pour plant shake share smell taste touch visit wave wake splash slide swing bounce roll fall grab hug kiss knock land lift mend paddle pack park pop rush scream sail search sniff spill spin step stick stir tidy trip tip wipe yell zoom').split(' '));
// 3인칭 단수 주어로 보는 낱말 (책 속 이름은 PROPER에서 더한다)
const SUBJ3 = new Set(['he', 'she', 'it', 'mom', 'mum', 'mummy', 'mommy', 'mama', 'dad', 'daddy', 'grandma', 'grandpa', 'gran', 'granny', 'grandad', 'grandmother', 'grandfather', 'everyone', 'everybody', 'nobody', 'someone', 'somebody']);
const CLAUSE_JOIN = new Set(['and', 'but', 'because', 'when', 'so', 'then', 'if', 'that', 'while']);
const AUX = new Set(['did', 'didn\'t', 'does', 'doesn\'t', 'do', 'don\'t', 'can', 'can\'t', 'cannot', 'will', 'won\'t', 'could', 'couldn\'t', 'should', 'would', 'must', 'to', 'let', 'not', 'may', 'might']);
const THIRD_EXC = { have: 'has', do: 'does', go: 'goes', be: 'is' };
function third(v) { if (THIRD_EXC[v]) return THIRD_EXC[v]; if (/(s|sh|ch|x|z|o)$/.test(v)) return v + 'es'; if (/[^aeiou]y$/.test(v)) return v.slice(0, -1) + 'ies'; return v + 's'; }
function toBase(w) {
  if (IRREG[w] && IRREG[w] !== 'be') return IRREG[w];
  if (/ied$/.test(w)) return w.slice(0, -3) + 'y';
  if (/ed$/.test(w)) {
    const a = w.slice(0, -1), b = w.slice(0, -2), c = w.slice(0, -3);
    if (BASE_VERBS.has(a)) return a; if (BASE_VERBS.has(b)) return b; if (/([b-df-hj-np-tv-z])\1ed$/.test(w) && BASE_VERBS.has(c)) return c;
    return b;
  }
  return null;
}
const isPast = w => (IRREG[w] && !['is', 'are', 'am', 'be'].includes(w) && !['read', 'put', 'let', 'hurt', 'shut'].includes(w)) || /[a-z]{2,}ed$/.test(w) || w === 'could' || w === 'didn\'t';
let PROPER = new Set();
function gtokens(s) { return clean(s).replace(/[^A-Za-z0-9'\s-]/g, ' ').split(/\s+/).filter(Boolean).map(w => w.toLowerCase()); }
function rebuild(toks, question) {
  const out = toks.map(w => (w === 'i' || w.startsWith("i'") ? 'I' + w.slice(1) : PROPER.has(w) ? w[0].toUpperCase() + w.slice(1) : w));
  if (!out.length) return '';
  out[0] = out[0][0].toUpperCase() + out[0].slice(1);
  return out.join(' ') + (question ? '?' : '.');
}
function grammarCheck(text, { spoken = false, tense = 'any' } = {}) {
  const raw = clean(text).trim();
  const issues = [], fixed = [], allToks = [];
  // 문장마다 따로 검사하고 따로 고친다
  for (const part of raw.match(/[^.!?]+[.!?]*/g) || []) {
    const toks = gtokens(part);
    if (!toks.length) continue;
    checkTokens(toks, issues);
    allToks.push(...toks);
    fixed.push(rebuild(toks, /\?\s*["']?\s*$/.test(part)).replace(/[.?]$/, m => (/!\s*$/.test(part) ? '!' : m)));
  }
  if (tense === 'past' && allToks.length > 1 && !allToks.some(isPast)) {
    // 과거를 묻는데 "Mum go"라고 하면 goes가 아니라 went가 답 → -s 조언은 빼고 시제만 알려 준다
    for (let k = issues.length - 1; k >= 0; k--) if (issues[k].agree && issues[k].form && /s$/.test(issues[k].form) && BASE_VERBS.has(issues[k].base)) issues.splice(k, 1);
    issues.push({ msg: '이미 일어난 일을 묻고 있어요. 과거형(예: was, went, played)으로 말해 보세요.', tense: true });
  }
  if (!spoken && raw) {
    if (/^[a-z]/.test(raw)) issues.push({ msg: '문장의 첫 글자는 대문자로 써요.', minor: true });
    if (!/[.!?]["']?$/.test(raw)) issues.push({ msg: '문장 끝에 마침표(.)나 물음표(?)를 찍어요.', minor: true });
    if (/(^|\s)i(\s|$|')/.test(raw)) issues.push({ msg: '나(I)는 항상 대문자로 써요.', minor: true });
  }
  const seen = new Set();
  return { issues: issues.filter(x => !seen.has(x.msg) && seen.add(x.msg)), corrected: fixed.join(' ') };
}
const DET = new Set(['a', 'an', 'the', 'this', 'that', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'one', 'every', 'each']);
const DET_PL = new Set(['these', 'those', 'two', 'three', 'four', 'five', 'many', 'some', 'all', 'both', 'few']);
const IRR_PL = new Set(['children', 'people', 'men', 'women', 'mice', 'feet', 'teeth', 'geese']);
const NOT_NOUN = new Set(['his', 'this', 'its', 'was', 'is', 'us', 'yes', 'has', 'does', 'goes', 'always', 'perhaps', 'across', 'less', 'unless', 'thus', 'plus', 'bus', 'gas', 'glass', 'grass', 'dress', 'class', 'boss', 'kiss', 'miss', 'princess', 'actress', 'chess']);
const isPluralNoun = w => IRR_PL.has(w) || (/[a-z]{2,}s$/.test(w) && !/(ss|us|is)$/.test(w) && !NOT_NOUN.has(w) && !/'s$/.test(w));
const isNounish = w => /^[a-z]{2,}$/.test(w) && !AUX.has(w) && !['he', 'she', 'it', 'they', 'we', 'you', 'i', 'and', 'but', 'very', 'so', 'not'].includes(w);
// 명사 주어와 동사의 수일치: the cat is / cats are, the cat plays / the cats play
function agreement(toks, issues) {
  for (let i = 1; i < toks.length; i++) {
    const v = toks[i], n = toks[i - 1], d = toks[i - 2];
    if (!isNounish(n) || (i >= 2 && ['of', 'with', 'and'].includes(toks[i - 2]))) continue;
    const pl = isPluralNoun(n) || DET_PL.has(d);
    const sg = !pl && DET.has(d);
    // 일반동사 규칙은 명사구가 문장(절)의 맨 앞일 때만 (Did the cat go? / let the dog run 같은 경우는 건드리지 않는다)
    const start = sg || DET_PL.has(d) ? i - 2 : i - 1;
    const clauseStart = start <= 0 || ['and', 'but', 'because', 'when', 'so', 'then', 'if', 'that'].includes(toks[start - 1]);
    if (!clauseStart && !['is', 'was', 'are', 'were'].includes(v)) continue;
    if (pl && (v === 'is' || v === 'was')) { const f = v === 'is' ? 'are' : 'were'; issues.push({ msg: `주어 ${n}가 여럿이면 ${f}를 써요: ${n} ${f}`, agree: true, base: v, form: f }); toks[i] = f; }
    else if (sg && (v === 'are' || v === 'were')) { const f = v === 'are' ? 'is' : 'was'; issues.push({ msg: `주어 ${d} ${n}가 하나면 ${f}를 써요: ${n} ${f}`, agree: true, base: v, form: f }); toks[i] = f; }
    else if (sg && BASE_VERBS.has(v) && !(toks[i + 1] && toks[i + 1] === 'to')) { issues.push({ msg: `주어가 하나(${d} ${n})면 동사 끝에 -s/-es를 붙여요: ${n} ${third(v)}`, agree: true, base: v, form: third(v) }); toks[i] = third(v); }
    else if (pl && /s$/.test(v) && BASE_VERBS.has(toBase3(v))) { const b = toBase3(v); issues.push({ msg: `주어가 여럿(${n})이면 동사에 -s를 붙이지 않아요: ${n} ${b}`, agree: true, base: v, form: b }); toks[i] = b; }
  }
}
function toBase3(v) { if (v === 'has') return 'have'; if (v === 'does') return 'do'; if (v === 'goes') return 'go'; if (/ies$/.test(v)) return v.slice(0, -3) + 'y'; if (/(sh|ch|x|z|ss)es$/.test(v)) return v.slice(0, -2); return v.replace(/s$/, ''); }
const showWord = w => (w === 'i' ? 'I' : PROPER.has(w) || ['mom', 'mum', 'mummy', 'mommy', 'dad', 'daddy'].includes(w) ? w[0].toUpperCase() + w.slice(1) : w);
// 3인칭 단수 주어인가: he/she/it, Mum·Dad, 책 속 이름. "Biff and Chip"처럼 and로 묶이면 여럿이다
function isSubj3(toks, i) {
  const w = toks[i];
  if (!(SUBJ3.has(w) || PROPER.has(w))) return false;
  if (toks[i + 1] === 'and' || toks[i - 1] === 'and' && (SUBJ3.has(toks[i - 2]) || PROPER.has(toks[i - 2]))) return false;
  if (['he', 'she', 'it'].includes(w)) return true;
  // 이름·가족 낱말은 절 맨 앞에서만 주어로 본다 (I like Mum. 같은 목적어는 건드리지 않음)
  return i === 0 || CLAUSE_JOIN.has(toks[i - 1]);
}
function checkTokens(toks, issues) {
  agreement(toks, issues);
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i], nx = toks[i + 1], pv = toks[i - 1];
    if (w === 'a' && nx && /^[aeiou]/.test(nx) && !/^(uni|use|one|once|eu|ur)/.test(nx)) { issues.push({ msg: `모음 소리 앞에서는 a 대신 an을 써요: an ${nx}` }); toks[i] = 'an'; }
    else if (w === 'an' && nx && /^[^aeiou]/.test(nx) && !/^(hour|honest|honou)/.test(nx)) { issues.push({ msg: `자음 소리 앞에서는 an 대신 a를 써요: a ${nx}` }); toks[i] = 'a'; }
    const s3 = isSubj3(toks, i), W = showWord(w);
    // "Biff and Chip likes" → 둘 이상이면 -s를 붙이지 않는다
    const nameLike = x => x && (PROPER.has(x) || SUBJ3.has(x) && !['he', 'she', 'it'].includes(x));
    if (w === 'and' && nameLike(pv) && nameLike(nx) && (i - 1 === 0 || CLAUSE_JOIN.has(toks[i - 2])) && toks[i + 2] && /[a-z]s$/.test(toks[i + 2]) && BASE_VERBS.has(toBase3(toks[i + 2]))) {
      const b = toBase3(toks[i + 2]); issues.push({ msg: `주어가 둘(${showWord(pv)} and ${showWord(nx)})이면 동사에 -s를 붙이지 않아요: ${b}`, agree: true, base: toks[i + 2], form: b }); toks[i + 2] = b;
    }
    if (w === 'and' && nameLike(pv) && nameLike(nx) && toks[i + 2] === 'is') { issues.push({ msg: `주어가 둘이면 is 대신 are를 써요.`, agree: true, base: 'is', form: 'are' }); toks[i + 2] = 'are'; }
    if (w === 'and' && nameLike(pv) && nameLike(nx) && toks[i + 2] === 'was') { issues.push({ msg: `주어가 둘이면 was 대신 were를 써요.`, agree: true, base: 'was', form: 'were' }); toks[i + 2] = 'were'; }
    // 3인칭 단수 -s/-es 빠짐 → '시제'가 아니라 '수 일치' 실수로 따로 알려 준다
    if (s3 && nx && BASE_VERBS.has(nx) && !(pv && AUX.has(pv))) { issues.push({ msg: `주어가 ${W}처럼 한 명(하나)이면 동사 끝에 -s/-es를 붙여요: ${W} ${third(nx)}`, agree: true, base: nx, form: third(nx) }); toks[i + 1] = third(nx); }
    if (s3 && nx === 'don\'t') { issues.push({ msg: `주어가 ${W}이면 don't 대신 doesn't를 써요.`, agree: true }); toks[i + 1] = 'doesn\'t'; }
    if (['i', 'you', 'we', 'they'].includes(w) && nx === 'doesn\'t') { issues.push({ msg: `주어가 ${w === 'i' ? 'I' : w}이면 doesn't 대신 don't를 써요.`, agree: true }); toks[i + 1] = 'don\'t'; }
    if (s3 && (nx === 'are' || nx === 'am')) { issues.push({ msg: `주어 ${W} 다음에는 is를 써요.`, agree: true, base: nx, form: 'is' }); toks[i + 1] = 'is'; }
    if (s3 && nx === 'were') { issues.push({ msg: `주어 ${W} 다음에는 were가 아니라 was를 써요.`, agree: true, base: nx, form: 'was' }); toks[i + 1] = 'was'; }
    if (w === 'i' && (nx === 'is' || nx === 'are')) { issues.push({ msg: 'I 다음에는 am을 써요.' }); toks[i + 1] = 'am'; }
    if (['we', 'they', 'you'].includes(w) && nx === 'is') { issues.push({ msg: `${w} 다음에는 are를 써요.` }); toks[i + 1] = 'are'; }
    if (['we', 'they', 'you'].includes(w) && nx === 'was') { issues.push({ msg: `${w} 다음에는 was가 아니라 were를 써요.` }); toks[i + 1] = 'were'; }
    if (AUX.has(w) && !['to', 'let', 'not'].includes(w) && nx) {
      const target = nx === 'not' ? i + 2 : i + 1;
      const v = toks[target];
      if (v && v !== 'not' && isPast(v) && !['could', 'didn\'t', 'was', 'were', 'had'].includes(v)) {
        const b = toBase(v);
        if (b && b !== v) { issues.push({ msg: `${w} 다음에는 동사원형을 써요: ${w}${nx === 'not' ? ' not' : ''} ${b}` }); toks[target] = b; }
      }
    }
    if (w === 'to' && nx && isPast(nx) && toBase(nx) && !['could'].includes(nx)) { issues.push({ msg: `to 다음에는 동사원형을 써요: to ${toBase(nx)}` }); toks[i + 1] = toBase(nx); }
  }
}

// ───────────────────────── 실수 기록 ─────────────────────────
let BOOK = null, BOOK_ID = '', MISTAKES = [];
async function loadMistakes() { MISTAKES = (await DB.all(BOOK_ID)).filter(x => x.kind === 'mistake'); }
async function addMistake(m) {
  if (m.type === 'fluency') { // 유창성은 문장마다 하나: 최근 결과로 갱신
    const cur = MISTAKES.find(x => x.type === 'fluency' && (x.ref === m.ref || norm(x.sentence || x.right) === norm(m.sentence || m.right)));
    if (cur) { Object.assign(cur, m, { fixed: false, ts: Date.now(), tries: (cur.tries || 1) + 1 }); await DB.put(cur); return; }
    m = { ...m, tries: 1 };
  }
  if (m.type === 'comprehension') { // 내용 이해는 문제마다 하나: 고쳐 쓰는 동안 틀린 답이 여러 개 쌓이지 않게 최근 답으로 갱신
    const cur = MISTAKES.find(x => x.type === m.type && x.ref === m.ref && !x.fixed);
    if (cur) { Object.assign(cur, m, { ts: Date.now() }); await DB.put(cur); return; }
  }
  const dup = MISTAKES.find(x => x.type === m.type && x.ref === m.ref && norm(x.wrong) === norm(m.wrong));
  if (dup) { if (dup.fixed) { dup.fixed = false; dup.ts = Date.now(); await DB.put(dup); } return; }
  const item = { book: BOOK_ID, kind: 'mistake', fixed: false, ts: Date.now(), ...m };
  item.id = await DB.add(item); MISTAKES.push(item);
}
async function markFixed(type, ref) {
  for (const x of MISTAKES.filter(x => x.type === type && x.ref === ref && !x.fixed)) { x.fixed = true; await DB.put(x); }
}
async function addLog(entry) { const item = { book: BOOK_ID, kind: 'log', ts: Date.now(), ...entry }; item.id = await DB.add(item); return item; }

// ───────────────────────── 화면 뼈대 ─────────────────────────
const SECTIONS = [
  { id: 's1', name: '표현 학습', render: renderS1 },
  { id: 's2', name: '듣고 읽기', render: renderS2 },
  { id: 's3', name: '내용 이해', render: renderS3 },
  { id: 's4', name: '내용 요약', render: renderS4 },
  { id: 's5', name: '딕테이션', render: renderS5 },
  { id: 's6', name: '스피킹', render: renderS6 },
  { id: 's7', name: '복습', render: renderS7 },
];
let current = null, cleanup = [];
// 로고 파일은 이 스크립트(ort-app/app.js) 옆에 있다
const LOGO_URL = new URL('logo-badge.svg', document.currentScript ? document.currentScript.src : location.href).href;
const allSentences = () => BOOK.pages.flatMap(p => p.sentences.map(s => ({ ...s, page: p.page })));

// 책장(홈)으로 돌아가는 버튼 — 머리띠 오른쪽 끝, 비밀번호 화면 오른쪽 위
function shelfLink() {
  const icon = h('span', { class: 'shelf-ico', 'aria-hidden': 'true' });
  icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16M9 4v16M14 5l5 15M2 21h20"/></svg>';
  return h('a', { class: 'shelf-btn', href: '../../', 'aria-label': '책장으로 돌아가기' }, icon, '책장');
}
// 작은 국기 (윈도우는 국기 이모지가 안 보여서 그림으로)
const FLAGS = {
  'en-GB': '<svg viewBox="0 0 60 36"><rect width="60" height="36" fill="#012169"/><path d="M0 0l60 36M60 0L0 36" stroke="#fff" stroke-width="7"/><path d="M0 0l60 36M60 0L0 36" stroke="#C8102E" stroke-width="3"/><path d="M30 0v36M0 18h60" stroke="#fff" stroke-width="12"/><path d="M30 0v36M0 18h60" stroke="#C8102E" stroke-width="7"/></svg>',
  'en-US': '<svg viewBox="0 0 60 36"><rect width="60" height="36" fill="#fff"/><path d="M0 2h60M0 7.6h60M0 13.2h60M0 18.8h60M0 24.4h60M0 30h60M0 34.6h60" stroke="#B22234" stroke-width="2.8"/><rect width="28" height="20" fill="#3C3B6E"/><path d="M4 5h22M4 10h22M4 15h22" stroke="#fff" stroke-width="2" stroke-dasharray="0.1 5" stroke-linecap="round"/></svg>',
};
function header() {
  const m = BOOK.meta;
  const accentSeg = h('div', { class: 'seg', title: '발음' },
    ...[['en-GB', 'UK', '영국식'], ['en-US', 'US', '미국식']].map(([v, l, ko]) => {
      const flag = h('span', { class: 'flag', 'aria-hidden': 'true' }); flag.innerHTML = FLAGS[v];
      return h('button', { type: 'button', class: Voice.accent === v ? 'on' : '', title: ko + ' 원어민 음성', 'aria-pressed': String(Voice.accent === v), onclick: () => { Voice.stop(); Voice.set('accent', v); refreshBar(); } }, flag, l);
    }));
  const rateSeg = h('div', { class: 'seg', title: '속도' },
    ...[0.5, 0.8, 1.0, 1.5].map(r => h('button', { type: 'button', class: Voice.rate === r ? 'on' : '', onclick: () => { Voice.set('rate', r); refreshBar(); } }, r.toFixed(1) + 'x')));
  // 목소리는 영국식/미국식 버튼으로만 정한다 (AI 원어민 음성: 영국식 fable · 미국식 nova)
  const sel = h('span', { class: 'voice-name mute small', title: '읽어 주는 목소리' }, `🔊 AI 원어민 음성 (${Voice.accent === 'en-US' ? '미국식' : '영국식'})`);
  const ko = h('input', { type: 'checkbox', checked: localStorage.getItem('ort:ko') === '1', onchange: e => { document.body.classList.toggle('show-ko', e.target.checked); localStorage.setItem('ort:ko', e.target.checked ? '1' : '0'); } });
  document.body.classList.toggle('show-ko', ko.checked);
  const bar = h('div', { class: 'voicebar' }, accentSeg, rateSeg, sel, h('label', { class: 'ko-switch' }, ko, '한국어 해석 보기'));
  function refreshBar() { $('.voicebar').replaceWith(header().querySelector('.voicebar')); }
  const nav = h('nav', { class: 'nav' }, ...SECTIONS.map((s, i) => h('button', { type: 'button', 'data-id': s.id, onclick: () => show(s.id) }, h('span', { class: 'n' }, i + 1), s.name)));
  return h('header', { class: 'top' },
    h('div', { class: 'top-row' },
      h('a', { class: 'home-logo', href: '../../', title: '책장으로', 'aria-label': 'PonderReader 책장으로' }, h('img', { src: LOGO_URL, alt: '' })),
      h('h1', { class: 'book-title' }, m.title, ' ', h('span', { class: 'pill' }, `ORT Stage ${m.stage}`), h('small', null, m.titleKo || '')),
      bar,
      shelfLink()),
    nav);
}

// 홈 화면 책장의 완료 하트·진행 N/7 표시용: 연 섹션을 책별로 적고, 7개를 모두 열면 완료 날짜를 남긴다
function markProgress(id) {
  if (!BOOK_ID || !SECTIONS.some(s => s.id === id)) return;
  const k = `ort:${BOOK_ID}:progress`;
  let p; try { p = JSON.parse(localStorage.getItem(k)) || {}; } catch { p = {}; }
  const visited = [...new Set([...(p.visited || []), id])];
  if (visited.length === (p.visited || []).length) return;
  p.visited = visited;
  if (!p.done && SECTIONS.every(s => visited.includes(s.id))) p.done = new Date().toISOString().slice(0, 10);
  try { localStorage.setItem(k, JSON.stringify(p)); } catch {}
}
function show(id) {
  Voice.stop(); if (activeCapture) activeCapture.stop();
  cleanup.forEach(f => { try { f(); } catch {} }); cleanup = [];
  current = id; location.hash = id;
  markProgress(id);
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.id === id));
  const sec = SECTIONS.find(s => s.id === id) || SECTIONS[0];
  const main = $('main'); main.innerHTML = '';
  const i = SECTIONS.indexOf(sec);
  main.append(h('div', { class: 'sec-head' }, h('h2', null, `${i + 1}. ${sec.name}`)));
  sec.render(main);
  window.scrollTo({ top: 0 });
}
function subTabs(container, tabs) {
  const bar = h('div', { class: 'subtabs' });
  const body = h('div');
  const open = idx => {
    Voice.stop(); if (activeCapture) activeCapture.stop();
    [...bar.children].forEach((b, j) => b.classList.toggle('on', j === idx));
    body.innerHTML = ''; tabs[idx].render(body);
  };
  tabs.forEach((t, j) => bar.append(h('button', { type: 'button', class: t.answer ? 'answer' : '', onclick: () => open(j) }, t.name)));
  container.append(bar, body); open(0);
  return open;
}
const playBtn = (text, label = '▶') => h('button', { class: 'play', type: 'button', title: '듣기', onclick: e => { e.stopPropagation(); Voice.speak(text); } }, label);

// ───────────────────────── 섹션 1: 표현 학습 ─────────────────────────
const TYPE_KO = { word: '단어', phrasal: '구동사', idiom: '숙어' };
function renderS1(root) {
  subTabs(root, [
    { name: '표현 알기', render: s1Know },
    { name: '표현 활용', render: s1Use },
  ]);
}
function s1Know(root) {
  root.append(h('p', { class: 'mute' }, '🔊 영영풀이를 먼저 듣고 읽으며 뜻을 짐작해 보세요. 그다음 [한글 뜻 보기]로 확인해요.'));
  for (const e of BOOK.expressions || []) {
    const koMean = h('span', { class: 'meaning-ko' }, e.ko);
    const koBtn = h('button', { class: 'btn small', type: 'button', onclick: () => { const open = koMean.classList.toggle('show'); koBtn.textContent = open ? '한글 뜻 숨기기' : '한글 뜻 보기'; } }, '한글 뜻 보기');
    // Stage 1~4: 선생님 워크시트 그림이 있으면 표현 카드에 크게 1장. Stage 5~9와 그림 없는 표현은 글 카드만
    const img = +BOOK.meta.stage <= 4 && (e.imageData || e.image);
    const info = h('div', { class: 'expr-info' },
      h('div', { class: 'expr-head' }, playBtn(e.say || e.expr), h('span', { class: 'expr-word' }, e.display || e.expr), h('span', { class: 'tag' }, TYPE_KO[e.type] || e.type), e.pos ? h('span', { class: 'mute small' }, e.pos) : null),
      h('dl', { class: 'meaning' },
        h('dt', null, '① 영영풀이'), h('dd', null, h('div', { class: 'row' }, h('button', { class: 'play', type: 'button', title: '영영풀이 듣기', onclick: () => Voice.speak(e.eng) }, '🔊'), h('span', { class: 'grow en' }, e.eng))),
        h('dt', null, '② 한글 뜻'), h('dd', null, h('div', { class: 'row' }, koBtn, koMean))),
      // 예문 2개 형식(① 원서 문장 ② 응용)이면 원서 문장이 예문 ①에 있으니 따로 보이지 않는다
      e.fromText && (e.examples || []).length !== 2 ? h('div', { class: 'from-text' }, h('span', { class: 'mute small' }, '책 속 문장  '), e.fromText) : null);
    root.append(h('div', { class: 'card' },
      img ? h('div', { class: 'expr-top' }, h('figure', { class: 'expr-pic' }, h('img', { src: img, alt: e.expr })), info) : info,
      h('div', { class: 'mute small' }, '③ 예문'),
      h('div', { class: 'examples' }, ...(e.examples || []).map((x, i, all) => h('div', { class: 'example text-card' },
        all.length === 2 ? h('div', { class: 'mute small' }, i || !e.fromText ? '응용 예문' : '📖 원서 속 문장') : null,
        enKo(h('span', { class: 'en' }, x.en), x.ko, playBtn(x.en)))))));
  }
}
const ARTICLES = new Set(['a', 'an', 'the', 'some']);
const composeAnswers = item => [item.answer, ...(item.acceptableAnswers || []), ...(item.answers || [])].filter(Boolean);
function composeKeyWords(item) {
  if (Array.isArray(item.keyWords)) return item.keyWords;
  const used = new Set((item.mustUse || []).flat().flatMap(f => words(f).map(key)));
  return (item.hints || []).filter(hn => !words(hn).every(w => used.has(key(w)))).map(hn => [hn]);
}
// 영작 채점: ①정답 목록 일치(영·미 철자 동일 취급) → ②필수 표현 ③핵심 명사(단수·복수 모두) ④시제 ⑤수일치·문법 ⑥어순
function analyzeCompose(item, text) {
  const t = norm(text);
  const answers = composeAnswers(item);
  const perfect = answers.some(a => norm(a) === t);
  const sk = words(text).map(key);
  // 가장 가까운 정답 (어간 기준이라 cat/cats, dog/dogs 차이는 거리 0)
  let best = answers[0] || '', bestD = Infinity;
  for (const a of answers) { const d = align(words(a).map(key), sk).dist; if (d < bestD) { bestD = d; best = a; } }
  // 잘한 점은 {msg, words}로 모았다가, 고칠 점과 겹치는 낱말이 있으면 빼 준다 (틀린 부분을 칭찬하지 않기)
  const goodC = [], fix = [], minor = [], fixWords = new Set();
  const g = grammarCheck(text, { spoken: false });
  // 과거형을 써야 하는 문제에서 "Mum go"는 -s가 아니라 시제(went) 실수 → 수 일치 조언(goes)은 빼고 시제로만 알려 준다
  const pastReq = item.tense && item.tense.forms && item.tense.forms.every(f => isPast(norm(f)));
  if (pastReq) g.issues = g.issues.filter(x => !(x.agree && x.form && /s$/.test(x.form) && BASE_VERBS.has(x.base)));
  const agree = g.issues.filter(x => x.agree);
  agree.forEach(x => { if (x.base) fixWords.add(key(x.base)); });
  const exprOk = (item.mustUse || []).every(gr => gr.some(f => containsPhrase(text, f)));
  if ((item.mustUse || []).length) {
    if (exprOk) goodC.push({ msg: '배운 표현을 잘 썼어요.', words: item.mustUse.flat().flatMap(f => words(f)) });
    else fix.push(`표현을 넣어 보세요: ${item.mustUse.map(gr => gr[0]).join(', ')}`);
  }
  const kw = composeKeyWords(item);
  const kc = keywordCheck(text, kw, kw.length);
  if (kw.length) {
    if (kc.pass) goodC.push({ msg: '꼭 필요한 낱말이 다 들어 있어요.', words: kw.flat().flatMap(f => words(f)) });
    else fix.push(`빠진 낱말이 있어요: ${kc.misses.map(gr => gr[0]).join(', ')}`);
  }
  // 시제: forms가 없더라도 같은 시제의 다른 수 형태(pick ↔ picks, is ↔ are)가 있으면 시제는 맞고 '수 일치'만 틀린 것
  let tenseOk = true;
  const tense = item.tense && item.tense.forms ? item.tense : null;
  if (tense) {
    const has = f => (' ' + t + ' ').includes(' ' + norm(f) + ' ');
    const BE = { is: ['are', 'am'], are: ['is', 'am'], am: ['is', 'are'], was: ['were'], were: ['was'], has: ['have'], have: ['has'], does: ['do'], do: ['does'] };
    const sibling = f => { const n = norm(f); return BE[n] || [toBase3(n), third(n)].filter(x => x !== n); };
    const exact = tense.forms.some(has);
    const agreeOnly = !exact && tense.forms.some(f => sibling(f).some(has));
    tenseOk = exact || agreeOnly;
    if (exact) goodC.push({ msg: `시제(${tense.label})가 맞아요.`, words: tense.forms.flatMap(f => [norm(f), ...sibling(f)]) });
    else if (agreeOnly) {
      // 주어가 여럿(Dad and Mum, the cats…)이면 pick이 맞는 모양이라 -s 조언을 하지 않는다
      const tk = gtokens(text), vi = tk.findIndex(w => tense.forms.some(f => sibling(f).includes(w)));
      const pluralSubj = vi > 0 && (tk.slice(0, vi).includes('and') || ['we', 'they', 'you', 'i'].includes(tk[vi - 1]) || isPluralNoun(tk[vi - 1]));
      if (!agree.length && !pluralSubj) {
        const f = tense.forms.find(x => sibling(x).some(has));
        fix.push(`시제(${tense.label})는 맞아요. 주어에 맞게 동사 모양을 바꿔요: ${f}`);
      }
      tense.forms.forEach(f => sibling(f).forEach(s => fixWords.add(key(s))));
    } else fix.push(`시제를 확인해요: ${tense.label}형을 써야 해요 (예: ${tense.forms.join(' / ')}).`);
  }
  for (const e of item.errors || []) {
    try {
      if (!new RegExp(e.re, 'i').test(clean(text))) continue;
      // 이미 수 일치로 알려 준 실수와 같은 내용이면 한 번만
      if (!agree.some(a => a.form && new RegExp('\\b' + reEsc(a.form) + '\\b', 'i').test(e.msg))) fix.push(e.msg);
      (clean(text).match(new RegExp(e.re, 'i'))[0] || '').split(/\s+/).forEach(w => fixWords.add(key(w.toLowerCase())));
    } catch {}
  }
  g.issues.forEach(x => (x.minor ? minor : fix).push(x.msg));
  // 주어: 우리말 문제의 주어(가장 가까운 정답의 첫 명사)와 다르면 알려 준다 (Dad and Mum… ↔ 엄마가…)
  const SKIP = new Set([...DET, ...DET_PL, 'some']);
  // 비교는 영·미 같은 모양(words)으로, 보여 줄 때는 정답에 쓴 그대로(gtokens)
  const subjOf = s => { const ws = words(s), raw = gtokens(s); const k = ws.findIndex(w => !SKIP.has(w)); return k < 0 ? null : { w: ws[k], two: ws[k + 1] === 'and', show: showWord(raw[k] || ws[k]) }; };
  const ms = subjOf(text), bs = subjOf(best);
  // he/she/it으로 바꿔 쓴 것은 같은 주어로 본다 (엄마가 → She …)
  const pronounOk = ms && bs && ['he', 'she', 'it'].includes(ms.w) && !bs.two && !['i', 'we', 'you', 'they'].includes(bs.w) && !isPluralNoun(bs.w);
  if (!perfect && ms && bs && !pronounOk && (key(ms.w) !== key(bs.w) || ms.two !== bs.two)) {
    fix.push(`주어를 확인해요: 이 문제의 주어 → ${bs.show}`);
    fixWords.add(key(ms.w));
  }
  if (!fix.length && sk.length > 2) goodC.push({ msg: '주어와 동사가 잘 어울려요.', words: [] });
  const good = goodC.filter(x => !x.words.some(w => fixWords.has(key(w)))).map(x => x.msg);
  // 어순: 같은 낱말(어간)인데 정답과 순서가 다른지
  const bk = words(best).map(key).filter(w => !ARTICLES.has(w));
  const sk2 = sk.filter(w => !ARTICLES.has(w));
  const common = sk2.filter(w => bk.includes(w)), commonB = bk.filter(w => sk2.includes(w));
  const orderOk = lcs(common, commonB).length >= Math.min(common.length, commonB.length);
  if (!orderOk && !perfect) fix.push('낱말 순서를 확인해요. 영어는 “누가 → 했다 → 무엇을 → 어디서/언제” 순서예요.');
  const missing = words(best).filter(w => !ARTICLES.has(w) && !sk.includes(key(w)));
  const level = perfect ? 'perfect' : (exprOk && kc.pass && tenseOk && orderOk && !fix.length) ? 'good' : 'retry';
  return { level, best, good: [...new Set(good)], fix: [...new Set(fix)], minor, missing, corrected: g.corrected };
}
function s1Use(root) {
  root.append(h('p', { class: 'mute' }, '우리말을 보고 영어로 써 보세요. 괄호 ( ) 안의 단어를 꼭 사용해요.'));
  (BOOK.compose || []).forEach((c, i) => {
    const ta = h('textarea', { placeholder: '영어 문장을 써 보세요', oninput: e => State.set('compose', c.id, e.target.value) }, State.get('compose', c.id, ''));
    const out = h('div');
    const tries = { n: 0 };
    const submit = async () => {
      const text = ta.value.trim(); out.innerHTML = '';
      if (!text) { out.append(h('div', { class: 'fb info' }, '먼저 문장을 써 주세요.')); return; }
      tries.n++;
      const r = analyzeCompose(c, text);
      const box = h('div', { class: 'fb ' + (r.level === 'retry' ? 'bad' : 'good') });
      if (r.level === 'perfect') box.append(h('div', { class: 'ok' }, '✓ 완벽해요!'));
      else if (r.level === 'good') box.append(h('div', { class: 'ok' }, '✓ 정답이에요! 모범 답안과 낱말이 조금 달라도 맞는 문장이에요.'));
      else box.append(h('div', { class: 'ng' }, '✗ 조금만 고쳐 볼까요?'));
      if (r.good.length) box.append(h('div', null, h('b', null, '잘한 점'), h('ul', null, ...r.good.map(x => h('li', null, x)))));
      if (r.fix.length) box.append(h('div', null, h('b', null, '고칠 점'), h('ul', null, ...r.fix.map(x => h('li', null, x)))));
      if (r.minor.length) box.append(h('div', { class: 'small' }, h('b', null, '작은 실수 '), r.minor.join(' ')));
      if (r.level === 'retry' && r.missing.length && tries.n >= 1) box.append(h('div', { class: 'small' }, '힌트: 빠진 단어가 있어요 → ', h('b', null, r.missing.slice(0, 4).join(', '))));
      if (r.level !== 'perfect' && (r.level === 'good' || tries.n >= 2)) box.append(h('div', { class: 'row', style: 'margin-top:6px' }, h('span', null, '모범 답안: '), h('b', null, r.best), playBtn(r.best)));
      out.append(box);
      if (r.level === 'retry') await addMistake({ sec: 1, type: 'compose', ref: c.id, wrong: text, right: r.best, note: r.fix[0] || '' });
      else await markFixed('compose', c.id);
    };
    root.append(h('div', { class: 'card stack' },
      h('div', null, h('span', { class: 'qnum' }, i + 1), h('b', null, c.ko), '  ', h('span', { class: 'hint-box' }, '(', ...(c.hints || []).map(x => h('span', null, x)), ')')),
      ta,
      h('div', { class: 'row' }, h('button', { class: 'btn ink', type: 'button', onclick: submit }, '제출하고 피드백 받기')),
      out));
  });
}

// ───────────────────────── 섹션 2: 듣고 읽기 ─────────────────────────
function renderS2(root) {
  subTabs(root, [
    { name: '전체듣기', render: s2All },
    { name: '문장듣기', render: s2Cards },
    { name: '유창하게 읽기', render: s2Fluency },
  ]);
}
function s2All(root) {
  const list = allSentences();
  const els = [];
  let idx = 0, playing = false, runId = 0;
  const btn = h('button', { class: 'btn sky', type: 'button' }, '▶ 처음부터 듣기');
  const status = h('span', { class: 'mute small' });
  const mark = i => els.forEach((e, j) => e.classList.toggle('now', j === i));
  async function playFrom(i) {
    const my = ++runId; playing = true; idx = i; btn.textContent = '❚❚ 일시정지';
    while (idx < list.length && runId === my) {
      mark(idx); els[idx].scrollIntoView({ block: 'center', behavior: 'smooth' });
      status.textContent = `${idx + 1} / ${list.length}`;
      if (list[idx + 1]) Voice.prefetch(list[idx + 1].text);
      const r = await Voice.speak(list[idx].text);
      if (runId !== my || r === 'stopped') return;
      idx++; await sleep(250);
    }
    if (runId === my) { playing = false; idx = 0; mark(-1); btn.textContent = '▶ 처음부터 듣기'; status.textContent = '끝까지 들었어요!'; }
  }
  function pause() { runId++; playing = false; Voice.stop(); btn.textContent = '▶ 이어서 듣기'; }
  btn.onclick = () => (playing ? pause() : playFrom(idx));
  const stopBtn = h('button', { class: 'btn', type: 'button', onclick: () => { pause(); idx = 0; mark(-1); btn.textContent = '▶ 처음부터 듣기'; status.textContent = ''; } }, '■ 처음으로');
  cleanup.push(() => { runId++; });
  root.append(h('div', { class: 'player' }, btn, stopBtn, status, h('span', { class: 'mute small' }, '문장을 누르면 거기서부터 읽어요.')));
  const card = h('div', { class: 'card' });
  let k = 0;
  for (const p of BOOK.pages) {
    const blk = h('div', { class: 'page-block' }, h('div', { class: 'page-no' }, `p.${p.page}`));
    for (const s of p.sentences) {
      const n = k++;
      const el = h('div', { class: 'sent', onclick: () => { Voice.stop(); playFrom(n); } }, enKo(h('span', { class: 'en' }, s.text), s.ko));
      els.push(el); blk.append(el);
    }
    card.append(blk);
  }
  root.append(card);
}
function s2Cards(root) {
  root.append(h('p', { class: 'mute' }, '카드를 누르면 그 문장만 읽어 줘요. 여러 번 듣고 따라 말해 보세요.'));
  const grid = h('div', { class: 'cards' });
  allSentences().forEach((s, i) => {
    const koEl = koBlock(s.ko);
    const c = h('div', { class: 'scard', role: 'button', tabindex: 0 },
      h('span', { class: 'play' }, '▶'),
      h('div', null, h('div', { class: 'num' }, `${i + 1} · p.${s.page}`), h('div', { class: 'en' }, s.text), koEl));
    const go = async () => { grid.querySelectorAll('.now').forEach(x => x.classList.remove('now')); c.classList.add('now'); await Voice.speak(s.text); c.classList.remove('now'); };
    c.onclick = go; c.onkeydown = e => { if (e.key === 'Enter') go(); };
    grid.append(c);
  });
  root.append(grid);
}
// "**Kipper** had / a **new kite**." → 단어 목록 {text, bold, slash, end}
function parseChunked(str) {
  const out = []; let bold = false, prefix = '', inQuote = false;
  const src = String(str || '').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"');
  for (const tok of src.replace(/\*\*/g, ' \u0001 ').split(/\s+/)) {
    if (!tok) continue;
    if (tok === '\u0001') { bold = !bold; continue; }
    if (tok === '/') { if (out.length) out[out.length - 1].slash = true; continue; }
    // 따옴표만 따로 떨어진 경우: 여는 것은 다음 단어에, 닫는 것은 앞 단어에 붙인다
    if (/^["']$/.test(tok)) { if (!inQuote) { prefix += tok; inQuote = true; } else if (out.length) { out[out.length - 1].text += tok; inQuote = false; } continue; }
    if (/^[(\[]+$/.test(tok)) { prefix += tok; continue; }
    if (/^[.,!?;:)\]]+["']?$/.test(tok) && out.length) { out[out.length - 1].text += tok; if (/["']$/.test(tok)) inQuote = false; continue; }
    if (/^"/.test(tok) && !/"[.,!?;:]*$/.test(tok.slice(1))) inQuote = true;
    else if (/"[.,!?;:]*$/.test(tok)) inQuote = false;
    out.push({ text: prefix + tok, bold, slash: false }); prefix = '';
  }
  for (const w of out) w.end = /[.!?]["')\]]*$/.test(w.text) || /[,;:]$/.test(w.text);
  return out;
}
function chunkHTML(tokens) {
  return tokens.map(w => (w.bold ? `<b>${esc(w.text)}</b>` : esc(w.text)) + (w.slash && !w.end ? '<span class="sl">/</span>' : '')).join(' ');
}
// 소리 크기 기록 → 말한 구간과 쉼(240ms 이상) 찾기
// ── 유창성 분석 ──
// 소리 크기 기록 → 말소리와 쉼(160ms 이상) 구간. 시각(ms) 포함
function voiceMap(frames, times) {
  if (!frames || frames.length < 25) return null;
  const ft = times && times.length === frames.length ? times : frames.map((_, i) => i * 20);
  const sorted = [...frames].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.15)], loud = sorted[Math.floor(sorted.length * 0.92)];
  if (loud < 0.008 || loud - noise < 0.004) return null;
  const thr = noise + (loud - noise) * 0.22;
  const v = frames.map(x => x > thr);
  for (let i = 0; i < v.length;) { // 100ms보다 짧은 틈은 말소리로 메운다 (자음 사이 끊김)
    if (!v[i]) { let j = i; while (j < v.length && !v[j]) j++; if (i > 0 && j < v.length && j - i < 5) for (let k = i; k < j; k++) v[k] = true; i = j; } else i++;
  }
  const first = v.indexOf(true), last = v.lastIndexOf(true);
  if (first < 0 || last - first < 15) return null;
  const pauses = [], speech = [];
  for (let i = first; i <= last;) {
    if (!v[i]) { let j = i; while (j <= last && !v[j]) j++; if (j - i >= 8) pauses.push({ i0: i, i1: j, s: ft[i], e: ft[j] }); else for (let k = i; k < j; k++) speech.push(k); i = j; }
    else { speech.push(i); i++; }
  }
  return { pauses, speech, frames, ft, onset: ft[first], end: ft[last] };
}
// 음성 인식 결과가 들어온 시각 → 들은 단어마다 '말이 끝난 시각' 추정
function wordEndTimes(heard, events, vm) {
  if (!events || !events.length || !vm || !heard.length) return null;
  const arrival = [];
  for (const ev of events) { const ws = words(ev.text); for (let k = 0; k < Math.min(ws.length, heard.length); k++) if (arrival[k] == null) arrival[k] = ev.t; }
  if (arrival.filter(x => x != null).length < heard.length * 0.6) return null;
  for (let k = 0; k < heard.length; k++) if (arrival[k] == null) arrival[k] = k ? arrival[k - 1] : vm.onset;
  for (let k = 1; k < heard.length; k++) if (arrival[k] < arrival[k - 1]) arrival[k] = arrival[k - 1];
  let n0 = 1; while (n0 < heard.length && arrival[n0] === arrival[0]) n0++;
  // 인식 지연 = 첫 묶음 도착 − 말 시작 − 첫 묶음을 말하는 데 든 시간(단어당 약 300ms)
  const L = Math.min(1200, Math.max(100, arrival[0] - vm.onset - 300 * n0));
  const out = new Array(heard.length);
  let i = 0, prevT = vm.onset + L;
  while (i < heard.length) { // 한꺼번에 들어온 단어 묶음은 앞 묶음 시각과의 사이에 글자 수 비율로 펼친다
    let j = i; while (j + 1 < heard.length && arrival[j + 1] === arrival[i]) j++;
    const tEnd = Math.max(arrival[i], prevT + 60 * (j - i + 1));
    const lens = heard.slice(i, j + 1).map(w => w.length + 1); const tot = lens.reduce((a, b) => a + b, 0);
    let acc = 0; for (let k = i; k <= j; k++) { acc += lens[k - i]; out[k] = prevT + (tEnd - prevT) * acc / tot - L; }
    prevT = tEnd; i = j + 1;
  }
  return out.map(t => Math.min(vm.end, Math.max(vm.onset, t)));
}
// 음높이(Hz): 2배로 줄인 신호의 정규화 자기상관. 70~500Hz(어른·아이 목소리), 또렷한 주기가 없으면 0
function pitchOf(buf, sr) {
  const n = buf.length >> 1, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (buf[2 * i] + buf[2 * i + 1]) * 0.5;
  const fs = sr / 2, minL = Math.max(2, Math.floor(fs / 500)), maxL = Math.min(Math.floor(n / 2), Math.ceil(fs / 70));
  const pre = new Float32Array(n + 1); for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + x[i] * x[i];
  if (pre[n] < 1e-6) return 0;
  const r = new Float32Array(maxL + 2); let best = 0;
  for (let L = minL; L <= maxL + 1; L++) {
    let s = 0; const m = n - L; for (let i = 0; i < m; i++) s += x[i] * x[i + L];
    r[L] = s / (Math.sqrt(pre[m] * (pre[n] - pre[L])) || 1); if (L <= maxL && r[L] > best) best = r[L];
  }
  if (best < 0.55) return 0;
  // 가장 높은 봉우리의 90%에 닿는 첫 봉우리 (한 옥타브 낮게 잘못 잡는 것 방지) + 포물선 보간
  for (let L = minL + 1; L <= maxL; L++) if (r[L] >= best * 0.9 && r[L] >= r[L - 1] && r[L] >= r[L + 1]) {
    const a = r[L - 1], b = r[L], c = r[L + 1], den = a - 2 * b + c, d = den ? (a - c) / (2 * den) : 0;
    return fs / (L + (Math.abs(d) < 1 ? d : 0));
  }
  return 0;
}
// 의문문 종류: Yes/No 질문(조동사·be동사로 시작)은 끝을 올리고, 의문사 질문·평서문은 끝을 내린다
const AUX_Q = new Set(['is', 'are', 'am', 'was', 'were', 'do', 'does', 'did', 'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'have', 'has', 'had', 'must', "isn't", "aren't", "don't", "doesn't", "didn't", "can't", "won't"]);
function sentenceKind(text) {
  const t = clean(text).trim();
  if (!/\?["')\]]*$/.test(t)) return 'statement';
  const first = (t.replace(/^["'(\s]+/, '').match(/^[A-Za-z']+/) || [''])[0].toLowerCase();
  return AUX_Q.has(first) ? 'yesno' : 'wh';
}
// 문장 끝 억양 + 내용어 강세 → 쉬운 말 1~2줄. tokens 안의 문장마다 마지막 단어의 음높이 흐름을 본다
function intonationOf(tokens, tokOf, heardOf, ends, vm, pitches) {
  if (!ends || !vm || !pitches || pitches.length !== vm.frames.length) return null;
  const voiced = []; for (let i = 0; i < pitches.length; i++) if (pitches[i] > 0) voiced.push(pitches[i]);
  if (voiced.length < 8) return null;
  const sorted = [...voiced].sort((a, b) => a - b), med = sorted[Math.floor(sorted.length / 2)];
  const st = f => 12 * Math.log2(f / med); // 반음 단위
  const spanP = (s, e) => { const o = []; for (let i = 0; i < vm.ft.length; i++) if (vm.ft[i] >= s && vm.ft[i] <= e && pitches[i] > 0) o.push(st(pitches[i])); return o; };
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const firstW = [], lastW = []; tokOf.forEach((ti, wi) => { if (firstW[ti] == null) firstW[ti] = wi; lastW[ti] = wi; });
  const items = []; let s0 = 0;
  tokens.forEach((t, i) => {
    if (!(/[.!?]["')\]]*$/.test(t.text) || i === tokens.length - 1)) return;
    const s1 = i, text = tokens.slice(s0, s1 + 1).map(x => x.text).join(' '); const kind = sentenceKind(text);
    const word = t.text.replace(/[^A-Za-z'-]/g, '');
    const k = lastW[s1] != null ? heardOf[lastW[s1]] : null, k0 = firstW[s0] != null ? heardOf[firstW[s0]] : null;
    s0 = i + 1;
    if (k == null || k0 == null || k < k0) { items.push({ ti: s1, kind, word, got: null }); return; }
    const ws = k ? ends[k - 1] : vm.onset, we = ends[k], bs = k0 ? ends[k0 - 1] : vm.onset;
    const last = spanP(ws, we + 40), body = spanP(bs, ws);
    if (last.length < 3) { items.push({ ti: s1, kind, word, got: null }); return; }
    const third = Math.max(1, Math.floor(last.length / 3));
    const slope = mean(last.slice(-third)) - mean(last.slice(0, third));
    const level = body.length >= 3 ? mean(last.slice(-third)) - mean(body) : slope;
    const score = slope * 0.6 + level * 0.4;
    items.push({ ti: s1, kind, word, got: score <= -0.8 ? 'fall' : score >= 0.8 ? 'rise' : 'flat' });
  });
  return { items, st, spanP };
}
// 연음(Linking) 포인트: 자음으로 끝나는 단어 + 모음으로 시작하는 단어(went‿on, look‿at, in‿a), 같은·비슷한 자음 겹침(went‿to)
// 표기는 영어로만: went‿on (wen-ton)
const LINK_BAD = /^(tit|shit|piss|fart|dick|cock|ass|arse|cum|fag|sex|poo|pee|bum|nig|crap|hell|damn|kill)/;
const LINK_SIMILAR = [['t', 'd'], ['p', 'b'], ['k', 'g', 'c'], ['f', 'v']];
function finalCons(w) {
  if (!w || /[aiouyw]$/.test(w) || /gh$/.test(w)) return null;
  let base = w;
  if (/e$/.test(w)) { if (w.length <= 3 && w !== 'are' || w === 'one' || !/[^aeiou]e$/.test(w)) return null; base = w.slice(0, -1); } // 끝의 묵음 e (horse → hors)
  const dg = (base.match(/(ck|sh|ch|th|ng|ph)$/) || [])[0];
  if (dg) return { base, cons: dg, move: dg === 'ck' ? 'k' : null, cut: dg.length };
  if (/x$/.test(base)) return { base, cons: 'x', move: null, cut: 1 };
  const c = base.slice(-1); if (!/[b-df-hj-np-tv-z]/.test(c)) return null;
  const dbl = base.length > 2 && base.slice(-2) === c + c;
  return { base, cons: c, move: /.ed$/.test(base) ? null : c, cut: dbl ? 2 : 1 }; // looked‿at 은 힌트 없이
}
const startsVowelSound = w => /^(hour|honest|hono)/.test(w) || (/^[aeio]/.test(w) && !/^(one|once|eu)/.test(w)) || (/^u/.test(w) && !/^(us[eiu]|uni|uk|ur[ae])/.test(w));
function linkingPoints(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 1 && out.length < 6; i++) {
    if (/[.,!?;:]["')\]]*$/.test(tokens[i].text)) continue; // 문장부호에서는 이어 읽지 않는다
    const A = tokens[i].text.replace(/[^A-Za-z'-]/g, ''), B = tokens[i + 1].text.replace(/[^A-Za-z'-]/g, '');
    if (!A || !B) continue;
    const a = A.toLowerCase().split('-').pop().replace(/'s$/, 's'), b = B.toLowerCase().split('-')[0];
    const f = finalCons(a); if (!f) continue;
    if (startsVowelSound(b)) {
      let hint = f.move ? `${a.slice(0, f.base.length - f.cut)}-${f.move}${b}` : '';
      if (LINK_BAD.test(hint.split('-')[1] || '') || hint.length > 14) hint = ''; // 어색한 낱말이 되거나 너무 길면 ‿ 표시만
      out.push({ a: A, b: B, kind: 'cv', hint });
    } else {
      const c0 = (b.match(/^(sh|ch|th)/) || [b[0]])[0];
      const same = c0 === f.cons || LINK_SIMILAR.some(g => g.includes(c0) && g.includes(f.cons) && !(c0 === 'c' && /^c[eiy]/.test(b)));
      if (same && /[b-df-hj-np-tv-z]/.test(c0)) out.push({ a: A, b: B, kind: 'cc', hint: `${a.slice(0, f.base.length - f.cut)}-${b}` });
    }
  }
  return out;
}
// 낱말 길이 = 음절 수 어림 (모음 묶음 수, 끝의 묵음 e 빼기)
function sylCount(w) {
  const s = w.toLowerCase().replace(/[^a-z]/g, '').replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, m => m[0]);
  const m = s.match(/[aeiouy]+/g); return Math.max(1, m ? m.length : 1);
}
// 단어 시각이 없는 인식 결과(OpenAI 음성 인식)용: 녹음 오디오의 무음 구간을 들은 단어 사이 경계에 맞춘 뒤,
// 쉼과 쉼 사이 말소리 시간을 음절 수 비율로 나눠 단어마다 '말이 끝난 시각'을 정한다.
// pauseAt[p] = 그 쉼이 들어간 경계(들은 단어 g 다음), 맞출 경계가 없으면 null
// prefer: 원문의 끊어 읽기(/·문장 끝) 경계에 해당하는 들은 단어 번호 → 위치가 애매하면(반 단어 이내) 그 경계 쪽으로 맞춘다
function wordEndsFromAudio(heard, vm, prefer = new Set()) {
  if (!vm || !heard.length || !vm.speech.length) return null;
  const n = heard.length, sp = vm.speech, S = sp.length;
  const cw = []; heard.map(w => sylCount(w) + 0.4).reduce((a, b, i) => (cw[i] = a + b), 0);
  const W = cw[n - 1], cwAt = k => (k < 0 ? 0 : cw[k]);
  const before = vm.pauses.map(p => { let c = 0; while (c < S && sp[c] < p.i0) c++; return c; });
  // 쉼 → 경계 맞추기 (순서 유지, 거리 합이 가장 작게: 동적 계획법, 경계 없는 쉼은 벌점 1음절)
  const P = vm.pauses.length, B = n - 1, INF = 1e9, SKIP = 1.0;
  const cost = (p, k) => Math.max(0, Math.abs(cw[k] - before[p] / S * W) - (prefer.has(k) ? 0.7 : 0));
  const dp = Array.from({ length: P + 1 }, () => new Array(B + 1).fill(INF)), how = Array.from({ length: P + 1 }, () => new Array(B + 1).fill(0));
  for (let k = 0; k <= B; k++) dp[0][k] = 0; // dp[p][k]: 쉼 p개를 경계 0..k-1 안에 놓은 최소 비용
  for (let p = 1; p <= P; p++) for (let k = 0; k <= B; k++) {
    let best = dp[p - 1][k] + SKIP, hw = 0; // 쉼 p-1을 버림
    if (k > 0 && dp[p][k - 1] < best) { best = dp[p][k - 1]; hw = 1; } // 경계 k-1을 비워 둠
    if (k > 0 && dp[p - 1][k - 1] + cost(p - 1, k - 1) < best) { best = dp[p - 1][k - 1] + cost(p - 1, k - 1); hw = 2; } // 쉼 p-1 → 경계 k-1
    dp[p][k] = best; how[p][k] = hw;
  }
  const pauseAt = new Array(P).fill(null);
  for (let p = P, k = B; p > 0;) { const hw = how[p][k]; if (hw === 0) p--; else if (hw === 1) k--; else { pauseAt[p - 1] = k - 1; p--; k--; } }
  const anchors = [{ k: -1, c: 0 }];
  pauseAt.forEach((k, p) => { if (k != null) anchors.push({ k, c: before[p], t: vm.pauses[p].s }); });
  anchors.push({ k: n - 1, c: S, t: vm.end });
  const timeAt = c => vm.ft[sp[Math.min(S - 1, Math.max(0, Math.round(c) - 1))]] + 20;
  const ends = new Array(n);
  for (let a = 0; a < anchors.length - 1; a++) {
    const A = anchors[a], Bn = anchors[a + 1], span = cwAt(Bn.k) - cwAt(A.k) || 1;
    for (let k = A.k + 1; k < Bn.k; k++) ends[k] = timeAt(A.c + (Bn.c - A.c) * (cwAt(k) - cwAt(A.k)) / span);
    ends[Bn.k] = Bn.t;
  }
  for (let k = 1; k < n; k++) if (ends[k] < ends[k - 1]) ends[k] = ends[k - 1];
  return { ends: ends.map(t => Math.min(vm.end, Math.max(vm.onset, t))), pauseAt };
}
function analyzeFluency(tokens, cap) {
  const tw = [], tokOf = [];
  tokens.forEach((t, ti) => words(t.text).forEach(w => { tw.push(w); tokOf.push(ti); }));
  // 붙여 쓴 인식 결과(seesaw ↔ see-saw)는 원문처럼 나눠 둔다
  let heard = words(cap.transcript);
  for (let i = 0; i < tw.length - 1; i++) { const j = tw[i] + tw[i + 1]; heard = heard.flatMap(w => (w === j ? [tw[i], tw[i + 1]] : [w])); }
  // 엄격 판정: 영국·미국식 표기 차이(words가 같은 꼴로 바꿈)만 같게 보고, go↔went · book↔books · like↔likes 같은 어형 차이는 모두 오답
  const { ops } = align(tw, heard);
  const tokState = tokens.map(() => ({ st: 'ok', heard: [], stress: null }));
  const heardOf = new Array(tw.length).fill(null);
  let hj = 0, eq = 0; const missing = [], wrong = [];
  for (const o of ops) {
    if (o.op === 'ins') { hj++; continue; }
    const ts = tokState[tokOf[o.ti]];
    if (o.op === 'del') { missing.push(o.t); ts.st = 'miss'; continue; }
    heardOf[o.ti] = hj;
    if (o.op === 'eq') eq++;
    else { wrong.push([o.t, o.w, false]); if (ts.st !== 'miss') ts.st = 'wrong'; ts.heard.push(o.w); }
    hj++;
  }
  const acc = tw.length ? Math.round(100 * eq / tw.length) : 0;
  const res = { acc, missing, wrong, heard: cap.transcript, tokState, gaps: tokens.map(() => null), rhythm: null, stress: null, method: null };
  const vm = voiceMap(cap.frames, cap.frameTimes);
  if (vm) {
    // Web Audio(AnalyserNode) 소리 크기로 잰 실제 무음 구간과 읽기 속도
    const spanMs = Math.max(1, vm.end - vm.onset);
    const pauseMs = vm.pauses.reduce((a, p) => a + (p.e - p.s), 0);
    const n = Math.min(tw.length, Math.max(heard.length, 1));
    const wpm = Math.round(n / (spanMs / 60000));
    const [lo, hi] = SPEED_RANGE(BOOK && BOOK.meta ? +BOOK.meta.stage : 1);
    res.silence = { totalMs: Math.round(pauseMs), longestMs: Math.round(Math.max(0, ...vm.pauses.map(p => p.e - p.s))), count: vm.pauses.length, lead: Math.round(vm.onset) };
    // 4단어 미만 문장은 빠르기를 판정하지 않고 측정값만 보여 준다
    res.speed = { wpm, spanMs: Math.round(spanMs), articWps: +(n / Math.max(0.3, (spanMs - pauseMs) / 1000)).toFixed(1), lo, hi, verdict: n < 4 ? 'short' : wpm < lo ? 'slow' : wpm > hi ? 'fast' : 'good' };
  }
  if (!vm || tokens.length < 2) return res;
  const lastW = []; tokOf.forEach((ti, wi) => { lastW[ti] = wi; });
  const firstW = []; tokOf.forEach((ti, wi) => { if (firstW[ti] == null) firstW[ti] = wi; });
  const isB = tokens.map((t, i) => (t.slash || t.end) && i < tokens.length - 1);
  const bIdx = isB.map((b, i) => (b ? i : -1)).filter(i => i >= 0);
  // 단어 시각: 브라우저 인식이면 결과가 들어온 시각으로, OpenAI 인식(시각 없음)이거나 그게 안 되면 무음 구간 분석으로
  let ends = cap.stt === 'cloud' ? null : wordEndTimes(heard, cap.events, vm), pauseAt = null, method = 'timestamps';
  if (!ends) { const a = wordEndsFromAudio(heard, vm, new Set(bIdx.map(i => heardOf[lastW[i]]).filter(x => x != null))); if (a) { ends = a.ends; pauseAt = a.pauseAt; method = 'audio'; } }
  const median = arr => { const s = arr.filter(x => x > 0).sort((a, b) => a - b); return s[Math.floor(s.length / 2)] || 1; };
  if (ends) {
    res.method = method;
    // 쉼을 들은 단어 사이에 배정 (gap g = 들은 단어 g 다음)
    const gapPause = new Array(heard.length).fill(0);
    vm.pauses.forEach((p, pi) => {
      let g;
      if (pauseAt) g = pauseAt[pi]; else { let k = 0; while (k < heard.length && ends[k] <= p.s + 150) k++; g = k - 1; }
      if (g != null && g >= 0 && g < heard.length - 1) gapPause[g] += p.e - p.s;
    });
    for (let i = 0; i < tokens.length - 1; i++) {
      const a = heardOf[lastW[i]], b = heardOf[firstW[i + 1]];
      if (a == null || b == null || b <= a) continue;
      let ms = 0; for (let g = a; g < b; g++) ms += gapPause[g];
      res.gaps[i] = Math.round(ms);
    }
    // 강세: 단어 구간의 평균 소리 크기와 (글자당) 길이를 문장 가운데값과 비교
    const stat = heard.map((w, k) => {
      const s = k ? ends[k - 1] : vm.onset, e = Math.max(ends[k], s + 60);
      let sum = 0, n = 0; for (let fi = 0; fi < vm.ft.length; fi++) { const t = vm.ft[fi]; if (t >= s && t <= e) { sum += vm.frames[fi]; n++; } }
      return { mean: n ? sum / n : 0, dur: (e - s) / Math.max(2, w.length) };
    });
    // 기준 = 강세 없는 단어(the, a, to…)의 가운데값. 강세 없는 단어가 안 들렸으면 문장 전체 가운데값
    const plain = []; tokens.forEach((t, ti) => { if (t.bold) return; for (let wi = firstW[ti]; wi <= lastW[ti]; wi++) { const k = heardOf[wi]; if (k != null) plain.push(stat[k]); } });
    const ref = plain.length ? plain : stat;
    const mE = median(ref.map(x => x.mean)), mD = median(ref.map(x => x.dur));
    // 억양(문장 끝 음높이 흐름) + 강세에 음높이도 더한다: 강세 단어는 보통 더 크고·길고·높다
    const into = intonationOf(tokens, tokOf, heardOf, ends, vm, cap.pitches);
    res.intonation = into ? into.items : null;
    const pitchOfWord = k => { if (!into) return null; const s = k ? ends[k - 1] : vm.onset, p = into.spanP(s, Math.max(ends[k], s + 60)); return p.length >= 2 ? p.reduce((a, b) => a + b, 0) / p.length : null; };
    // 음높이 기준 = 강세 없는 단어의 가운데값 (없으면 0 = 녹음 전체 가운데)
    const plainPitch = () => { const v = []; tokens.forEach((t, ti) => { if (t.bold) return; for (let wi = firstW[ti]; wi <= lastW[ti]; wi++) { const k = heardOf[wi]; if (k != null) { const p = pitchOfWord(k); if (p != null) v.push(p); } } }); return v.length ? v.sort((a, b) => a - b)[Math.floor(v.length / 2)] : 0; };
    const pRef = into ? plainPitch() : null;
    tokens.forEach((t, ti) => {
      if (!t.bold) return;
      const st = tokState[ti];
      if (st.st === 'miss' || st.st === 'wrong') { st.stress = 'miss'; return; }
      let best = 0, up = -99;
      for (let wi = firstW[ti]; wi <= lastW[ti]; wi++) { const k = heardOf[wi]; if (k == null) continue; best = Math.max(best, stat[k].mean / mE, (stat[k].dur / mD) * 0.92); const p = pitchOfWord(k); if (p != null && pRef != null) up = Math.max(up, p - pRef); }
      st.stress = best >= 1.08 || up >= 1.5 ? 'clear' : 'weak';
    });
  } else {
    // 시각 정보가 없으면(음성 인식 미지원 등) 글자 수 비율로 위치를 추정한다
    res.method = 'estimate';
    const lens = tokens.map(t => t.text.replace(/[^A-Za-z0-9']/g, '').length + 1);
    const total = lens.reduce((a, b) => a + b, 0);
    const cum = []; lens.reduce((a, b, i) => (cum[i] = (a + b) / total, a + b), 0);
    const S = vm.speech.length;
    for (const p of vm.pauses) {
      let c = 0; for (const f of vm.speech) { if (f >= p.i0) break; c++; }
      const f = c / S; let k = 0; while (k < cum.length - 1 && cum[k] < f) k++;
      if (k > 0 && Math.abs(cum[k - 1] - f) < Math.abs(cum[k] - f)) k--;
      const hit = [k, k - 1, k + 1].find(x => x >= 0 && x < tokens.length - 1 && isB[x] && res.gaps[x] == null);
      const at = hit != null ? hit : k;
      if (at < tokens.length - 1) res.gaps[at] = (res.gaps[at] || 0) + Math.round(p.e - p.s);
    }
    bIdx.forEach(i => { if (res.gaps[i] == null) res.gaps[i] = 0; });
    const energy = tokens.map((t, i) => { const a = Math.floor((i ? cum[i - 1] : 0) * S), b = Math.max(a + 1, Math.ceil(cum[i] * S)); const fr = vm.speech.slice(a, b).map(x => vm.frames[x]); return fr.length ? fr.reduce((x, y) => x + y, 0) / fr.length : 0; });
    const plainE = energy.filter((x, i) => !tokens[i].bold);
    const mE = median(plainE.length ? plainE : energy);
    tokens.forEach((t, ti) => { if (!t.bold) return; const st = tokState[ti]; st.stress = st.st === 'miss' || st.st === 'wrong' ? 'miss' : energy[ti] >= mE * 1.05 ? 'clear' : 'weak'; });
  }
  const measured = bIdx.filter(i => res.gaps[i] != null);
  res.rhythm = {
    expected: bIdx.length, measured: measured.length,
    matched: measured.filter(i => res.gaps[i] >= 150).length,
    runOn: measured.filter(i => res.gaps[i] < 150).map(i => `${tokens[i].text} / ${tokens[i + 1].text}`),
    midPauses: tokens.map((t, i) => i).filter(i => i < tokens.length - 1 && !isB[i] && res.gaps[i] >= 300).map(i => `${tokens[i].text} ${tokens[i + 1].text}`),
  };
  const bold = tokens.map((t, i) => i).filter(i => tokens[i].bold);
  res.stress = { total: bold.length, strong: bold.filter(i => tokState[i].stress === 'clear').map(i => tokens[i].text.replace(/[.,!?;:"']+$/, '')), weak: bold.filter(i => tokState[i].stress !== 'clear').map(i => tokens[i].text.replace(/[.,!?;:"']+$/, '')) };
  return res;
}
// Stage별 알맞은 소리 내어 읽기 속도 (분당 단어 수)
// 짧은 문장은 분당 단어 수가 크게 나오므로 넉넉하게 잡는다 (원어민 0.8배속 낭독 ≈ 120~170)
const SPEED_RANGE = st => (st <= 2 ? [40, 175] : st <= 4 ? [55, 185] : st <= 7 ? [70, 195] : [80, 205]);
// 원문 위에 결과 표시: 빠뜨림·잘못 읽음·비슷함, 청크 경계의 실제 쉼, 강세 명료도
function fluencyMarkup(tokens, r) {
  const sec = ms => (ms / 1000).toFixed(1) + '초';
  return tokens.map((t, i) => {
    const s = r.tokState[i];
    const cls = ['w', s.st !== 'ok' ? s.st : '', t.bold && s.stress ? (s.stress === 'clear' ? 'clear' : 'weak') : ''].filter(Boolean).join(' ');
    const title = s.st === 'miss' ? '빠뜨렸어요' : s.heard.length ? `들린 말: ${s.heard.join(' ')}` : t.bold && s.stress === 'weak' ? '더 힘주어 읽어요' : '';
    let out = `<span class="${cls}"${title ? ` title="${esc(title)}"` : ''}>${t.bold ? `<b>${esc(t.text)}</b>` : esc(t.text)}</span>`;
    const g = r.gaps[i], b = (t.slash || t.end) && i < tokens.length - 1;
    if (b) out += g == null ? (t.slash ? '<span class="sl">/</span>' : '') : g >= 150 ? `<span class="gap ok">${t.slash ? '/ ' : ''}${sec(g)}</span>` : `<span class="gap run">${t.slash ? '/ ' : ''}이어 읽음</span>`;
    else if (g != null && g >= 300) out += `<span class="gap mid">멈춤 ${sec(g)}</span>`;
    return out;
  }).join(' ');
}
// 억양 피드백 1~2줄: ① 문장 끝 억양(평서문·의문사 질문 ↘, Yes/No 질문 ↗) ② 내용어(굵은 단어) 강세
function intonationLines(r) {
  const lines = [];
  const q = w => `‘${w}’`;
  const its = (r.intonation || []).filter(x => x.got);
  if (its.length) {
    const exp = x => (x.kind === 'yesno' ? 'rise' : 'fall');
    const bad = its.filter(x => x.got !== exp(x));
    if (!bad.length) {
      const x = its[its.length - 1];
      lines.push(x.kind === 'yesno' ? `↗ 질문 끝 ${q(x.word)}에서 목소리를 올려 읽어 자연스러웠어요.`
        : x.kind === 'wh' ? `↘ 의문사(Where·What…) 질문의 끝 ${q(x.word)}를 자연스럽게 내려 읽었어요.`
        : its.length > 1 ? `↘ ${its.length}문장 모두 끝을 자연스럽게 내려 읽었어요.` : `↘ 문장 끝 ${q(x.word)}에서 목소리를 자연스럽게 내려 읽었어요.`);
    } else {
      const x = bad[0];
      lines.push(x.kind === 'yesno' ? `↗ ‘예/아니요’로 답하는 질문이에요. 끝 ${q(x.word)}에서 목소리를 살짝 올려 보세요.`
        : x.kind === 'wh' ? `↘ 의문사(Where·What…) 질문은 끝을 내려 읽어요. ${q(x.word)}에서 목소리를 내려 보세요.`
        : x.got === 'rise' ? `↘ 끝이 올라가서 질문처럼 들려요. 마침표 문장은 ${q(x.word)}에서 목소리를 내려 읽어요.`
        : `↘ 마침표 문장은 끝을 내려 읽어요. ${q(x.word)}에서 목소리를 살짝 내려 보세요.`);
    }
  } else lines.push('녹음이 짧거나 작아서 문장 끝 억양은 재지 못했어요. 조금 더 크게 읽어 보세요.');
  const s = r.stress;
  if (s && s.total) {
    if (!s.weak.length) lines.push(`★ 중요한 단어 ${s.strong.slice(0, 4).join(', ')}를 또렷하게 힘주어 읽었어요.`);
    else lines.push(`★ ${s.weak.slice(0, 4).join(', ')}를 조금 더 크고 높게, 힘주어 읽어 보세요.`);
  }
  return lines.slice(0, 2);
}
// 결과 카드: ① 발음 정확도 + 억양 피드백 ② 틀리거나 빠뜨린 단어 교정(있을 때만) ③ 연음 포인트(있을 때만)
function fluencyFeedback(tokens, r) {
  const box = h('div', { class: 'fb fl-card ' + (r.acc >= 85 ? 'good' : r.acc >= 60 ? 'info' : 'bad') });
  box.append(
    h('div', { class: 'fl-acc' }, h('span', { class: 'fl-acc-label' }, '발음 정확도'), h('span', { class: 'fl-acc-num' }, `${r.acc}%`)),
    h('div', { class: 'meter' }, h('i', { style: `width:${r.acc}%` })),
    h('div', { class: 'fl-into' }, ...intonationLines(r).map(t => h('div', null, t))));
  const fixes = [];
  tokens.forEach((t, i) => {
    const s = r.tokState[i], w = t.text.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (s.st === 'miss') fixes.push(h('li', null, h('b', null, w), h('span', { class: 'arrow' }, ' → '), h('span', { class: 'miss' }, '빠뜨렸어요')));
    else if (s.st === 'wrong') fixes.push(h('li', null, h('b', null, w), h('span', { class: 'arrow' }, ' → '), h('span', { class: 'heard' }, `“${s.heard.join(' ')}”`)));
  });
  if (fixes.length) box.append(h('div', { class: 'fl-fix' }, h('div', { class: 'fl-sub' }, '틀리거나 빠뜨린 단어'), h('ul', null, ...fixes.slice(0, 12))));
  else box.append(h('div', { class: 'ok fl-allok' }, '✓ 모든 단어를 정확하게 읽었어요!'));
  const links = linkingPoints(tokens);
  if (links.length) box.append(h('div', { class: 'fl-link' }, h('div', { class: 'fl-sub' }, '연음 포인트 — 이어서 읽어요'),
    ...links.map(l => h('div', { class: 'fl-link-row' },
      h('span', { class: 'en fl-link-w' }, `${l.a}‿${l.b}`), l.hint ? h('span', { class: 'en mute fl-link-h' }, `(${l.hint})`) : null,
      h('button', { class: 'btn small sky', type: 'button', onclick: () => Voice.speak(`${l.a} ${l.b}`, { rate: Math.min(Voice.rate, 0.9) }) }, '▶ 듣기')))));
  return box;
}
// 문장별 문제점 → 복습(섹션 7)으로. 문제없이 읽은 문장은 '다시 해서 맞음' 처리
async function recordFluency(sents, sentOfTok, tokens, r) {
  for (const [si, s] of sents.entries()) {
    const idx = tokens.map((t, i) => i).filter(i => sentOfTok[i] === si);
    const miss = idx.filter(i => r.tokState[i].st === 'miss').map(i => tokens[i].text);
    const wrongT = idx.filter(i => r.tokState[i].st === 'wrong').map(i => `${tokens[i].text}→${r.tokState[i].heard.join(' ')}`);
    const weak = idx.filter(i => tokens[i].bold && r.tokState[i].stress === 'weak').map(i => tokens[i].text);
    // 이 문장의 끝 억양 (intonation은 tokens 안 문장 순서대로)
    const it = (r.intonation || []).filter(x => idx.includes(x.ti)).pop();
    const badInto = it && it.got && it.got !== (it.kind === 'yesno' ? 'rise' : 'fall');
    const notes = [];
    if (miss.length) notes.push(`빠뜨림: ${miss.join(', ')}`);
    if (wrongT.length) notes.push(`다르게 읽음: ${wrongT.join(', ')}`);
    if (badInto) notes.push(`억양: 끝 '${it.word}'에서 ${it.kind === 'yesno' ? '올려' : '내려'} 읽기`);
    if (weak.length >= 2) notes.push(`강세 약함: ${weak.join(', ')}`);
    if (notes.length) await addMistake({ sec: 2, type: 'fluency', ref: 's:' + s.id, wrong: notes.join(' / '), right: s.text, note: notes.join(' / '), sentence: s.text, chunked: s.chunked || s.text });
    else await markFixed('fluency', 's:' + s.id);
  }
}
// 통과: 단어를 모두 정확히(어형까지) 읽고, 문장 끝 억양이 맞을 때 (억양을 못 잰 경우는 단어만으로)
const fluencyPass = r => r.acc >= 90 && !r.missing.length && !r.wrong.length && !(r.intonation || []).some(x => x.got && x.got !== (x.kind === 'yesno' ? 'rise' : 'fall'));
function s2Fluency(root) {
  if (Array.isArray(BOOK.fluency) && BOOK.fluency.length) return s2FluencyPicked(root);
  root.append(h('p', { class: 'mute' }, h('span', { style: 'color:var(--sky);font-weight:600' }, '/'), ' 에서 살짝 쉬고, ', h('b', null, '굵은 단어'), '는 힘주어 읽어요. 문장마다 따로 녹음하거나, 맨 아래에서 쪽 전체를 한 번에 녹음할 수 있어요.'));
  for (const p of BOOK.pages) {
    const sents = p.sentences.filter(s => s.text);
    if (!sents.length) continue;
    const sentOfTok = [], tokens = [];
    sents.forEach((s, si) => parseChunked(s.chunked || s.text).forEach(t => { tokens.push(t); sentOfTok.push(si); }));
    const plain = sents.map(s => s.text).join(' ');
    const rows = sents.map(s => {
      const tk = parseChunked(s.chunked || s.text);
      const out = h('div');
      const rec = recorderUI({ small: true, startLabel: '● 이 문장 녹음', stopLabel: '■ 정지 및 제출', capture: FLUENCY_CAPTURE(s.text), onResult: async cap => {
        out.innerHTML = ''; if (!cap.transcript) return;
        const r = analyzeFluency(tk, cap);
        out.append(h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { class: 'small' }, '내 녹음'), audioEl(cap.blob)), fluencyFeedback(tk, r));
        await recordFluency([s], tk.map(() => 0), tk, r);
      } });
      return h('div', { class: 'sent-row' },
        h('div', { class: 'row' }, playBtn(s.text), h('div', { class: 'chunked grow', html: chunkHTML(tk) })),
        koBlock(s.ko), rec, out);
    });
    const outAll = h('div');
    const recAll = recorderUI({ startLabel: '● 쪽 전체 녹음', stopLabel: '■ 정지 및 제출', capture: FLUENCY_CAPTURE(plain), onResult: async cap => {
      outAll.innerHTML = ''; if (!cap.transcript) return;
      const r = analyzeFluency(tokens, cap);
      outAll.append(h('div', { class: 'row', style: 'margin-top:8px' }, h('b', null, '내 녹음 다시 듣기'), audioEl(cap.blob)), fluencyFeedback(tokens, r));
      await recordFluency(sents, sentOfTok, tokens, r);
    } });
    root.append(h('div', { class: 'card' },
      h('div', { class: 'row' }, h('div', { class: 'page-no grow' }, `p.${p.page}`), h('button', { class: 'btn small sky', type: 'button', onclick: () => Voice.speak(plain) }, '▶ 쪽 전체 듣기')),
      ...rows,
      h('div', { class: 'sent-row' }, h('div', { class: 'small mute' }, '쪽 전체 통녹음'), recAll, outAll)));
  }
}

// 책에서 골라 둔 문장(BOOK.fluency: 연음·약화·복문 중심 10개 안팎)만 문장별로 연습한다
function s2FluencyPicked(root) {
  const byId = new Map(BOOK.pages.flatMap(p => p.sentences.map(s => [s.id, { ...s, page: p.page }])));
  root.append(h('p', { class: 'mute' }, '연음·약하게 읽는 소리·이어진 문장을 연습하는 핵심 문장 ', h('b', null, `${BOOK.fluency.length}개`), '예요. ',
    h('span', { style: 'color:var(--sky);font-weight:600' }, '/'), ' 에서 살짝 쉬고, ', h('b', null, '굵은 단어'), '는 힘주어 읽어요.'));
  const card = h('div', { class: 'card' });
  BOOK.fluency.forEach((f, i) => {
    const s = byId.get(f.id); if (!s || !s.text) return;
    const tk = parseChunked(s.chunked || s.text);
    const out = h('div');
    const rec = recorderUI({ small: true, startLabel: '● 이 문장 녹음', stopLabel: '■ 정지 및 제출', capture: FLUENCY_CAPTURE(s.text), onResult: async cap => {
      out.innerHTML = ''; if (!cap.transcript) return;
      const r = analyzeFluency(tk, cap);
      out.append(h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { class: 'small' }, '내 녹음'), audioEl(cap.blob)), fluencyFeedback(tk, r));
      await recordFluency([s], tk.map(() => 0), tk, r);
    } });
    card.append(h('div', { class: 'sent-row' },
      h('div', { class: 'row' }, h('span', { class: 'qnum' }, i + 1), f.focus ? h('span', { class: 'qtype' }, f.focus) : null, h('span', { class: 'mute small' }, `p.${s.page}`)),
      h('div', { class: 'row' }, playBtn(s.text), h('div', { class: 'chunked grow', html: chunkHTML(tk) })),
      koBlock(s.ko), rec, out));
  });
  root.append(card);
}

// ───────────────────────── 섹션 3: 내용 이해 ─────────────────────────
const QTYPE_KO = { fact: '사실 확인', detail: '세부 정보 파악', feeling: '기분·감정', sequence: '내용 흐름', cause: '원인과 결과', problem: '문제와 해결', inference: '내용 추론', conflict: '갈등 구조', theme: '주제·생각', grammar: '어법' };
function renderS3(root) {
  const qs = BOOK.comprehension || [];
  subTabs(root, [
    { name: '문제 풀기', render: r => s3Questions(r, qs) },
    { name: '예시 정답 및 근거 문장 보기', answer: true, render: r => s3Answers(r, qs) },
  ]);
}
// ── 서술형 정밀 채점 (2026-12-30): ① 형식·철자·기초 문법 ② 질문에 맞는 내용·완전한 문장. 둘 다 맞아야 통과 ──
// 낱말 모음: 여기나 책에 없는 낱말이 정답 낱말과 비슷하면 철자 실수로 본다. 아무것과도 비슷하지 않으면 막지 않고 알려만 준다
// (war, road처럼 진짜 낱말이지만 아이들이 자주 헷갈리는 것은 CONFUSE에서 따로 본다)
const KID_WORDS = `a an the this that these those i you he she it we they me him her us them my your his its our their mine yours hers ours theirs myself himself herself itself themselves who what where when why how which whose
am is are was were be been being do does did done have has had can could will would shall should may might must not no yes don't didn't doesn't can't couldn't won't wouldn't isn't aren't wasn't weren't haven't hasn't hadn't shouldn't i'm he's she's it's that's there's let's i've i'll he'll she'll they're we're you're they'll we'll
and or but because so if then than when while until after before as of to in on at by for from with without into onto out off up down over under around through across along behind beside between near next above below inside outside against about during toward towards away back again also too very really quite just only even still already soon now later today yesterday tomorrow always never often sometimes once twice here there everywhere somewhere everyone everybody everything someone somebody something nobody nothing anyone anything all some any many much more most few little lot lots every each both other another same different own such else maybe together alone asleep awake alive ahead apart almost enough instead first second third last finally suddenly quickly slowly loudly quietly carefully happily sadly
one two three four five six seven eight nine ten eleven twelve twenty hundred
red blue green yellow orange pink purple black white brown grey gray gold silver big small little large huge tiny tall short long high low fat thin thick wide new old young good bad best better worse worst nice kind great fine happy sad angry cross mad scared afraid frightened worried surprised excited tired hungry thirsty sleepy bored shy brave proud sorry sick ill well hurt hot cold warm cool wet dry dirty muddy clean messy tidy loud noisy quiet soft hard strong weak heavy light dark bright fast slow quick easy difficult funny silly clever smart naughty lazy busy ready late early right wrong true real full empty open closed safe dangerous beautiful pretty ugly lovely favourite favorite special magic lost broken stuck alone sunny rainy windy cloudy snowy sweet sour yummy delicious round flat sharp striped spotty whole
man woman boy girl child children baby people person family mum mom mummy mommy dad daddy mother father parents brother sister son grandma grandpa gran granny grandad grandmother grandfather uncle aunt cousin friend friends teacher doctor nurse driver policeman policewoman police farmer king queen pirate witch wizard giant monster dinosaur ghost dragon robot clown
head hair face eye eyes ear ears nose mouth tooth teeth neck arm arms hand hands finger fingers leg legs knee knees foot feet toe toes back tummy body
dog cat puppy kitten bird duck hen chicken cow horse pig sheep goat rabbit mouse mice rat fish goldfish frog snake spider bear lion tiger elephant monkey bee butterfly animal animals pet tail wing wings paw
house home room kitchen bathroom bedroom garden yard shed garage door window wall floor roof fence gate stairs step table chair bed sofa box bag bin basket bucket bottle cup plate bowl pan pot spoon fork knife lid tin can rope string net ladder hose tap towel soap brush broom mop paint paper pen pencil book picture card map photo letter newspaper diary story toy toys doll ball bat kite balloon drum trumpet guitar recorder music song game race party present gift birthday cake sweets candy chocolate chocolates ice cream sandwich pizza bread jam butter cheese milk water juice tea apple banana grapes strawberry strawberries lemon orange egg eggs food lunch dinner breakfast picnic
hat cap helmet coat jacket jumper sweater shirt t-shirt vest dress skirt shorts trousers pants jeans sock socks shoe shoes boot boots glove gloves scarf glasses costume clothes
car bus van lorry truck train plane aeroplane airplane boat ship bike bicycle tractor rocket wheel wheels road street path bridge
park school shop store market zoo farm beach sea seaside pool hospital fair funfair forest wood woods tree trees plant plants flower flowers grass leaf leaves branch twig log bush hill mountain river lake sky sun moon star stars rain snow wind cloud sand mud puddle rock stone hole ground land place side top bottom middle end corner front edge slide swing seesaw see-saw roundabout ramp bump saddle seat
day night morning afternoon evening week weekend month year time hour minute monday tuesday wednesday thursday friday saturday sunday spring summer autumn winter christmas halloween
thing things way name noise sound word question answer idea plan trick trouble problem mess rubbish trash fun joke turn go bit piece colour color shape number bath walk ride run dream bone lead nap bunch team goal goalkeeper football soccer kick shorts treasure key hide seek seeker monster land
going doing having making playing looking trying getting coming running riding wearing eating drinking sleeping hiding drawing painting washing skipping jumping swimming singing crying laughing shouting barking digging throwing kicking falling holding carrying walking talking sitting standing reading writing cooking helping pulling pushing chasing counting watching waiting smiling dancing climbing flying driving fighting shopping raining snowing swinging sliding fishing hitting putting taking giving telling saying asking thinking feeling seeing finding opening closing cleaning using
jumped played looked wanted liked loved helped walked talked asked answered called shouted cried laughed smiled danced painted washed cleaned cooked opened closed pushed pulled picked kicked dropped tripped slipped splashed chased climbed skipped hopped counted watched waited started stopped tried used needed lived moved turned dressed covered carried finished followed barked licked hugged kissed pointed poured mixed hated thought bought brought caught
bark count dance cry use need start finish follow hate point pour mix cover dress shout smile laugh live stay stayed hook hooked guess guessed rescue save saved escape escaped lie lay laid tie tied wait borrow happen happened become became believe remember remembered decide decided`.split(/\s+/);
// 과거형 표: IRREG에 없는 것까지 (원형 → 과거형)
const PAST_OF = { ...Object.fromEntries(Object.entries(IRREG).filter(([p, b]) => b !== 'be' && !['gone', 'seen', 'eaten', 'taken', 'given', 'fallen', 'flown', 'known', 'written', 'done', 'broken', 'spoken'].includes(p)).reverse().map(([p, b]) => [b, p])),
  creep: 'crept', drink: 'drank', sell: 'sold', steal: 'stole', tear: 'tore', shine: 'shone', sweep: 'swept', weep: 'wept', kneel: 'knelt', sink: 'sank', lay: 'laid', become: 'became', hang: 'hung', spin: 'spun', leap: 'leapt', wake: 'woke', hide: 'hid', hold: 'held', fall: 'fell', win: 'won', set: 'set', hit: 'hit', cut: 'cut', put: 'put', let: 'let', hurt: 'hurt', shut: 'shut', read: 'read', stand: 'stood', understand: 'understood', blow: 'blew', grow: 'grew', throw: 'threw', draw: 'drew' };
const SAME_PAST = new Set(Object.entries(PAST_OF).filter(([b, p]) => b === p).map(([b]) => b));
const PAST_BASE = Object.fromEntries(Object.entries(PAST_OF).map(([b, p]) => [p, b]));
// was/were 뒤에도, a/the 뒤에도 올 수 없는 과거형 (과거분사로 쓰지 않는 것)
const PURE_PAST = new Set(['went', 'saw', 'ran', 'came', 'ate', 'took', 'gave', 'wore', 'threw', 'fell', 'wrote', 'rode', 'drove', 'drew', 'sang', 'swam', 'flew', 'knew', 'grew', 'blew', 'spoke', 'chose', 'drank', 'began', 'shook', 'became', 'crept']);
function pastOf(b) {
  if (PAST_OF[b]) return PAST_OF[b];
  if (/e$/.test(b)) return b + 'd';
  if (/[^aeiou]y$/.test(b)) return b.slice(0, -1) + 'ied';
  if (/^[^aeiou]*[aeiou][bdgklmnprt]$/.test(b)) return b + b.slice(-1) + 'ed';
  return b + 'ed';
}
// 소리나 모양이 비슷해 자주 바꿔 쓰는 진짜 낱말: 쓴 낱말 → [[바른 낱말, 쓴 낱말의 뜻]]
const CONFUSE = { war: [['wore', '전쟁']], were: [['wore', '~였다/있었다'], ['where', '~였다/있었다']], where: [['wore', '어디'], ['were', '어디']], ware: [['wore', ''], ['wear', '']], road: [['rode', '길']], eight: [['ate', '숫자 8']], see: [['sea', '보다']], sea: [['see', '바다']], son: [['sun', '아들']], sun: [['son', '해']], one: [['won', '하나']], new: [['knew', '새로운']], through: [['threw', '~을 지나서']], blue: [['blew', '파란색']], hole: [['whole', '구멍']], tale: [['tail', '이야기']], bare: [['bear', '맨-']], flour: [['flower', '밀가루']], meat: [['meet', '고기']], want: [['went', '원하다']], hat: [['had', '모자']], fail: [['fell', '실패하다']], feel: [['fell', '느끼다']], cot: [['got', '아기 침대'], ['coat', '아기 침대']], bed: [['bad', '침대']], bad: [['bed', '나쁜']], pan: [['pen', '프라이팬']], pen: [['pan', '펜']], bat: [['bath', '방망이']], tried: [['tired', '노력했다']], tied: [['tired', '묶었다']], hid: [['head', '숨었다'], ['his', '숨었다']], hit: [['his', '치다']], pull: [['pool', '당기다']], sad: [['said', '슬픈']], tree: [['three', '나무']], three: [['tree', '셋']], bin: [['been', '쓰레기통']], cat: [['cut', '고양이']], then: [['than', '그러고 나서']] };
const TYPO = { didnt: "didn't", dont: "don't", doesnt: "doesn't", cant: "can't", couldnt: "couldn't", wasnt: "wasn't", werent: "weren't", isnt: "isn't", wont: "won't", im: "I'm", becuase: 'because', becouse: 'because', becaus: 'because', beacuse: 'because', cuz: 'because', thier: 'their', teh: 'the', hte: 'the', wnet: 'went', whit: 'with', wiht: 'with', hes: "he's", shes: "she's", saied: 'said', sayed: 'said', sed: 'said', wos: 'was', wuz: 'was', thay: 'they', thru: 'through', freind: 'friend', childrens: 'children', mens: 'men', foots: 'feet', tooths: 'teeth', mouses: 'mice' };
const LINK_WORDS = ['the', 'his', 'her', 'was', 'were', 'because', 'they', 'their', 'with', 'there', 'said', 'went', 'into', 'under', 'and'];
const SAY = new Set(['said', 'shouted', 'asked', 'told', 'called', 'cried', 'yelled', 'answered', 'say', 'says']);
const BE_PAST = { is: 'was', am: 'was', are: 'were' };
// -ed로 끝나지만 동사가 아닌 기분 낱말: 앞에 was/were가 있어야 한다 (Kipper bored. → Kipper was bored.)
const FEEL_ED = new Set(['bored', 'tired', 'scared', 'frightened', 'excited', 'worried', 'surprised']);
const PREP = new Set(['on', 'in', 'at', 'to', 'into', 'onto', 'under', 'over', 'with', 'behind', 'beside', 'near', 'by', 'from', 'off', 'up', 'down', 'around', 'after', 'of', 'through', 'like', 'as', 'about', 'for']);
const NOUN_BEFORE = new Set([...DET, ...DET_PL, 'some', 'any', 'no', 'big', 'little', 'red']);
const BE_OK = new Set(['open', 'clean', 'close', 'like', 'hit', 'put', 'hurt', 'cook', 'work', 'shut', 'cross', 'drink', 'dress', 'lost', 'set', 'let', 'read', 'cut', 'sleep', 'back', 'dry', 'cool', 'warm', 'last']);
// ‘깡통’ can: 뒤에 동사나 not이 오지 않으면 조동사가 아니다
const canNoun = (t, i) => t[i] === 'can' && !(t[i + 1] && (t[i + 1] === 'not' || t[i + 1] === 'be' || BASE_VERBS.has(t[i + 1]) || PAST_OF[t[i + 1]]));
// 우리말 받침에 따라 이에요/예요
const eyo = s => { const c = String(s).match(/[가-힣](?=[^가-힣]*$)/); return c && (c[0].charCodeAt(0) - 0xAC00) % 28 ? '이에요' : '예요'; };
const hangul = s => /[가-힣]/.test(s || '');
const stripQuotes = s => s.replace(/"[^"]*("|$)/g, ' " ');
let VOCAB = null, VOCAB_ID = null;
function vocab() {
  if (VOCAB && VOCAB_ID === BOOK_ID) return VOCAB;
  const v = new Set(), add = s => gtokens(String(s || '')).forEach(w => w.split('-').concat(w, w.replace(/'s$/, '')).forEach(x => x && v.add(x)));
  KID_WORDS.forEach(w => add(w));
  for (const b of BASE_VERBS) { v.add(b); v.add(third(b)); v.add(pastOf(b)); v.add(/ie$/.test(b) ? b.slice(0, -2) + 'ying' : (/[^e]e$/.test(b) ? b.slice(0, -1) : /^[^aeiou]*[aeiou][bdgklmnprt]$/.test(b) ? b + b.slice(-1) : b) + 'ing'); }
  Object.entries({ ...IRREG, ...PAST_BASE }).forEach(([a, b]) => { v.add(a); v.add(b); });
  Object.entries(UKUS_WORDS).forEach(([a, b]) => { v.add(a); v.add(b); });
  allSentences().forEach(s => add(s.text));
  (BOOK.expressions || []).forEach(e => { add(e.expr); add(e.display); add(e.say); (e.examples || []).forEach(x => add(x.en)); });
  (BOOK.compose || []).forEach(c => { add(c.answer); (c.acceptableAnswers || []).forEach(add); });
  (BOOK.comprehension || []).forEach(q => { add(q.q); add(q.answer); add(q.evidence); (q.keywords || []).flat().forEach(add); });
  (BOOK.speaking || []).forEach(q => add(q.answer));
  bookNames().forEach(add);
  Object.keys(TYPO).concat('war', 'ware').forEach(w => v.delete(w));
  VOCAB = v; VOCAB_ID = BOOK_ID; return v;
}
const inVocab = w => { const v = vocab(), b = w.replace(/'s?$/, ''); return /^\d/.test(w) || v.has(w) || v.has(b) || v.has(ukus(b)) || (/s$/.test(b) && v.has(toBase3(b)) && !IRREG[toBase3(b)] && !AUX.has(toBase3(b))) || w.split('-').length > 1 && w.split('-').every(x => v.has(x)) || /^(.)\1*$|^(ha|ho|hee|gr+|br+|o+h+|a+h+|u+g+h*|wo+w|yu+m|ye+s|no+)+$/.test(w); };
const showName = w => (w === 'i' ? 'I' : properCase(w) || w);
let NAME_SET = null, NAME_ID = null;
// 대문자로 써야 하는 이름: 책 인물 + 요일. (따옴표 속 첫 낱말이 이름으로 잡히지 않게 ORT 인물과 요약의 등장인물만)
function properCase(w) {
  if (!NAME_SET || NAME_ID !== BOOK_ID) {
    NAME_ID = BOOK_ID; NAME_SET = new Map();
    const who = ((BOOK.summary && BOOK.summary.fields) || []).filter(f => f.key === 'characters').map(f => f.example).join(' ').match(/\b[A-Z][a-z]+\b/g) || [];
    [...ORT_NAMES.filter(n => !n.includes("'")), ...((BOOK.meta && BOOK.meta.sttNames) || []), ...who.filter(n => !['The', 'A', 'An', 'And', 'His', 'Her', 'Their', 'My', 'Mr', 'Mrs', 'In', 'Some', 'Two', 'Three'].includes(n)), 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
      .filter(n => /^[A-Z][a-z]+$/.test(n)).forEach(n => NAME_SET.set(n.toLowerCase(), n));
  }
  return NAME_SET.get(w);
}
const FAMILY = new Set(['mum', 'dad', 'gran', 'mom', 'mummy', 'daddy', 'granny', 'grandpa', 'grandma']);
const verbKo = b => { const e = (BOOK.expressions || []).find(x => x.expr === b && x.ko && x.ko.length <= 12); return e ? e.ko.replace(/[,;(·/].*/, '').trim() : ''; };
const isPastTok = w => (isPast(w) && !['be'].includes(w)) || SAME_PAST.has(w) || !!PAST_BASE[w] || ['was', 'were', "wasn't", "weren't", "couldn't", "hadn't", 'would'].includes(w);
const presBase = w => { // 현재형 일반동사면 원형을 돌려준다 (put처럼 과거와 모양이 같은 원형은 제외)
  if (SAME_PAST.has(w) || PAST_BASE[w] || IRREG[w]) return null;
  if (BASE_VERBS.has(w) || PAST_OF[w]) return w;
  const b = /s$/.test(w) ? toBase3(w) : null, c = /es$/.test(w) ? w.slice(0, -1) : null;
  return b && (BASE_VERBS.has(b) || PAST_OF[b]) ? b : c && (BASE_VERBS.has(c) || PAST_OF[c]) ? c : null;
};
// 전치사: ① 물건의 한 부분 + for → of (the seat for the bike) ② 모범 답안·원문과 같은 명사 앞에 뜻이 다른 전치사 (on the box ↔ in the box)
const PART_NOUN = new Set(['seat', 'saddle', 'top', 'bottom', 'back', 'front', 'side', 'middle', 'end', 'edge', 'corner', 'inside', 'outside', 'wheel', 'wheels', 'roof', 'handle', 'handlebars', 'pedal', 'pedals', 'colour', 'color', 'name', 'part', 'piece', 'leg', 'legs', 'head', 'tail']);
const PLACE_PREP = { in: 'in', inside: 'in', on: 'on', at: 'at', under: 'under', below: 'under', behind: 'behind', of: 'of', for: 'for', with: 'with' };
// 토큰에서 [전치사, 명사, 전치사 위치] 짝을 뽑는다: on the big seat → [on, seat]
function prepPairs(toks) {
  const out = [];
  toks.forEach((p, i) => {
    if (!PLACE_PREP[p] || !(DET.has(toks[i + 1]) || /'s$/.test(toks[i + 1] || ''))) return;
    let j = i + 2; while (toks[j + 1] && !PREP.has(toks[j + 1]) && !['inside', 'below', 'next', 'yesterday', 'today', 'again', 'too', 'there', 'then'].includes(toks[j + 1]) && !CLAUSE_JOIN.has(toks[j + 1]) && !isPastTok(toks[j + 1]) && !BE_PAST[toks[j + 1]]) j++;
    if (toks[j]) out.push([p, toks[j], i]);
  });
  return out;
}
function prepIssues(q, toks) {
  const out = [], pairs = prepPairs(toks);
  const known = [q.answer, q.evidence, q.q, ...allSentences().map(s => s.text)].flatMap(s => prepPairs(gtokens(s || '')));
  const model = prepPairs(gtokens(q.answer));
  for (const [p, n, i] of pairs) {
    const phrase = toks.slice(i + 1, toks.indexOf(n, i + 1) + 1).join(' '), before = toks[i - 1];
    if (p === 'for' && PART_NOUN.has(before) && DET.has(toks[i - 2]) && !['a', 'an'].includes(toks[i + 1])) { out.push(`전치사: ‘~의’라는 뜻일 때는 for가 아니라 of를 써요. (${before} for ${phrase} → ${before} of ${phrase})`); continue; }
    // 이유를 묻는 문제는 다른 장면을 말할 수 있고, bed·team은 in/on을 둘 다 쓴다
    const m = model.find(x => x[1] === n); if (!m || ['cause', 'inference'].includes(q.type) || ['bed', 'team'].includes(n) || ['on', 'in', 'at'].includes(p) && before === 'top') continue;
    const same = x => PLACE_PREP[x] === PLACE_PREP[p] || PLACE_PREP[x] === 'at' && PLACE_PREP[p] === 'in' && !['beach', 'seaside', 'fair', 'window'].includes(n) || PLACE_PREP[x] === 'in' && p === 'at';
    if (['of', 'with', 'for'].includes(m[0]) || p === 'with' || known.some(x => x[1] === n && same(x[0]))) continue;
    // Where 문제는 전치사가 곧 답이라 바른 말을 바로 알려 주지 않는다
    out.push(/^where\b/i.test(q.q) ? { where: `어디인지 나타내는 말(${p})이 맞나요? 책${q.page ? ` p.${q.page}` : ''} 그림을 다시 보고 고쳐 보세요.` } : `전치사: 알맞은 말로 바꿔요. (${p} ${phrase} → ${m[0]} ${phrase})`);
  }
  return out;
}
// 서술형 답 하나를 채점한다 → { pass, formOk, contentOk, form: [고칠 점], content: [고칠 점], notes: [참고] }
function gradeAnswer(q, text) {
  const raw = clean(text).replace(/\s+/g, ' ').trim(), form = [], content = [], notes = [];
  const add = (list, msg) => { if (!list.includes(msg)) list.push(msg); };
  if (!raw) return null;
  // 우리말로 설명하는 문항(어법)은 핵심어로만 본다
  if (q.type === 'grammar' || hangul(q.answer)) { const ok = keywordCheck(raw, q.keywords, q.minHits).pass; return { pass: ok, formOk: true, contentOk: ok, form, content: ok ? [] : ['핵심 내용이 빠졌어요. 책을 다시 읽고 고쳐 써 보세요.'], notes }; }
  if (hangul(raw)) return { pass: false, formOk: false, contentOk: false, form: ['영어 문장으로 써 보세요.'], content, notes };
  const model = clean(q.answer), mOut = stripQuotes(model), quoteOnly = !/[a-z]/i.test(mOut);
  const mTok = gtokens(mOut), qTok = gtokens(q.q), past = quoteOnly ? false : mTok.some(isPastTok);
  const expected = [...new Set([...gtokens(model), ...(q.keywords || []).flat().flatMap(k => gtokens(k)), ...qTok])];
  const orig = gtokens(raw);

  // ① 철자
  const fixMap = {};
  for (const w of new Set(orig)) {
    if (TYPO[w] && !expected.includes(w)) { fixMap[w] = TYPO[w].toLowerCase(); add(form, `철자: ‘${w}’ → ‘${TYPO[w]}’`); continue; }
    const mixed = (CONFUSE[w] || []).find(([r]) => !expected.includes(w) && !orig.includes(r) && gtokens(model).includes(r));
    if (mixed) {
      const [r, mean] = mixed, base = PAST_BASE[r], ko = base && verbKo(base);
      fixMap[w] = r; add(form, `철자: ${w} → ${r}${base && base !== r ? ` (${base}${ko ? ` ‘${ko}’` : ''}의 과거형)` : ''}${mean ? ` · ‘${w}’의 뜻은 ‘${mean}’${eyo(mean)}.` : ''}`); continue;
    }
    // weared, goed처럼 규칙대로 -ed를 붙인 불규칙 동사
    const reg = /ed$/.test(w) && !inVocabPlain(w) && [w.slice(0, -2), w.slice(0, -1), w.slice(0, -3)].find(b => PAST_OF[b]);
    if (reg) { fixMap[w] = PAST_OF[reg]; add(form, `과거형: ${reg}의 과거형은 모양이 특별해요. (${w} → ${PAST_OF[reg]})`); continue; }
    if (inVocab(w)) continue;
    const cand = pool => { let best = null; for (const c of pool) { if (c.length < 3 || c === w) continue; const d = lev(w, c), max = Math.max(w.length, c.length) >= 6 ? 2 : (w[0] === c[0] && w.length >= 4 ? 2 : 1); if (d <= max && d < Math.max(w.length, c.length) / 2 && (!best || d < best[1])) best = [c, d]; } return best; };
    const swap = expected.find(c => c !== w && c.length === w.length && [...c].sort().join('') === [...w].sort().join(''));
    const hit = swap ? [swap, 1] : cand(expected) || (() => { const b = cand(allSentences().flatMap(s => gtokens(s.text))); return b && b[1] === 1 && w.length >= 4 ? b : null; })() || (() => { const b = cand(LINK_WORDS); return b && b[1] === 1 ? b : null; })();
    if (hit) { fixMap[w] = hit[0]; add(form, `철자: ‘${w}’ → ‘${showName(hit[0])}’`); }
    else add(notes, `‘${w}’의 철자가 맞는지 한 번 더 확인해 보세요.`);
  }
  // 철자를 고친 문장으로 문법과 내용을 본다 (철자 하나 때문에 내용까지 틀렸다고 하지 않게)
  const fixedRaw = raw.replace(/[A-Za-z][A-Za-z'-]*/g, w => fixMap[w.toLowerCase()] || w);

  // ② 시제·문법 (따옴표 속 말은 빼고 본다. 따옴표 없이 쓴 말도 said 뒤는 뺀다)
  let hasSubj = false, hasVerb = false, sVerbs = [], first = null;
  const outside = stripQuotes(fixedRaw), parts = (outside.match(/[^.!?]+/g) || []).map(gtokens).filter(t => t.length);
  parts.forEach((toks, pi) => {
    const say = toks.findIndex(w => SAY.has(w)); let t = say >= 0 ? toks.slice(0, say + 1) : toks.slice();
    if (pi === 0 && ['yes', 'no', 'oh'].includes(t[0]) && t.length > 1) t = t.slice(1);
    const vIdx = [];
    t.forEach((w, i) => {
      const pv = t[i - 1], nounSlot = pv && (NOUN_BEFORE.has(pv) || PREP.has(pv) && pv !== 'to' || /'s$/.test(pv)), pb = presBase(w);
      const be = w in BE_PAST || ['was', 'were', "wasn't", "weren't", "isn't", "aren't"].includes(w), aux = (AUX.has(w) || /n't$/.test(w)) && !['to', 'not', 'let'].includes(w) && !canNoun(t, i);
      const finite = be || aux || PURE_PAST.has(w) && w !== 'saw' || !(nounSlot && !['all', 'both'].includes(pv)) && pv !== 'to' && (isPastTok(w) || pb && (i > 0 ? !PREP.has(pv) : true));
      if (finite) vIdx.push(i);
      if (!past) return;
      const auxBefore = [pv, t[i - 2]].some(x => AUX.has(x) && x !== 'not' && x !== 'let') || pv === 'to' || [pv, t[i - 2], t[i - 3]].some(x => ['was', 'were', 'is', 'are'].includes(x)) && /ing$/.test(w);
      if (w in BE_PAST) { const f = BE_PAST[w]; add(form, `시제: 이미 일어난 일이니 ‘${w}’ 대신 ‘${f}’를 써요.`); t[i] = f; }
      else if (["isn't", "aren't"].includes(w)) { const f = w === "isn't" ? "wasn't" : "weren't"; add(form, `시제: 이미 일어난 일이니 ‘${w}’ 대신 ‘${f}’를 써요.`); t[i] = f; }
      else if (["don't", "doesn't", 'does'].includes(w) || w === 'do' && (t[i + 1] === 'not')) { const f = w.includes("'") ? "didn't" : 'did'; add(form, `시제: 이미 일어난 일이니 ‘${w}’ 대신 ‘${f}’를 써요.`); t[i] = f; }
      else if (["can't", 'can', 'cannot', 'will', "won't"].includes(w) && !canNoun(t, i)) { const f = { can: 'could', "can't": "couldn't", cannot: 'could not', will: 'would', "won't": "wouldn't" }[w]; add(form, `시제: 이미 일어난 일이니 ‘${w}’ 대신 ‘${f}’를 써요.`); t[i] = f.split(' ')[0]; }
      else if (['has', 'have'].includes(w) && !auxBefore) { add(form, `시제: 이미 일어난 일이니 ‘${w}’ 대신 ‘had’를 써요.`); t[i] = 'had'; }
      else if (finite && pb && !auxBefore && i > 0) {
        // 주어 바로 뒤(또는 and 뒤)에 온 현재형 동사
        const subjBefore = ['he', 'she', 'it', 'they', 'we', 'i', 'you', 'everyone', 'who'].includes(pv) || !!properCase(pv) || FAMILY.has(pv) || !t.slice(0, i).some(isPastTok) && !vIdx.slice(0, -1).length;
        if (subjBefore) { const p = pastOf(pb), ko = verbKo(pb); add(form, `시제: 이미 일어난 일이니 과거형으로 써요. (${w}${ko ? ` ‘${ko}’` : ''} → ${p})`); t[i] = p; }
      }
      if (['was', 'were'].includes(t[i]) && t[i + 1]) {
        const n = t[i + 1], nb = presBase(n);
        if (PURE_PAST.has(n)) add(form, `문법: 과거형 앞에 ${t[i]}를 또 쓰지 않아요. (${t[i]} ${n} → ${n})`);
        else if (nb && nb === n && !BE_OK.has(n) && !/ing$/.test(n)) add(form, `문법: ${t[i]} 뒤에는 동사를 그대로 쓰지 않아요. (${t[i]} ${n} → ${pastOf(n)})`);
      }
      if (w === 'there' && t[i + 1] === 'were' && !t.slice(i + 2, i + 7).some(x => isPluralNoun(x) || DET_PL.has(x) && x !== 'some' || ['lot', 'lots', 'no'].includes(x))) add(form, '문법: 하나이거나 셀 수 없는 것에는 There was를 써요.');
      if (['their', "they're"].includes(w) && ['was', 'were'].includes(t[i + 1])) add(form, `철자: ‘${w}’ → ‘there’ (there was = ~이 있었다)`);
      if (FEEL_ED.has(w) && i > 0 && !NOUN_BEFORE.has(pv) && !PREP.has(pv) && !t.slice(0, i).some(x => isPastTok(x) && !FEEL_ED.has(x) || AUX.has(x)) && (!t[i + 1] || PREP.has(t[i + 1]) || CLAUSE_JOIN.has(t[i + 1]) || t[i + 1] === 'and')) {
        const be = ['they', 'we', 'you'].includes(pv) || isPluralNoun(pv) || t.slice(0, i).includes('and') ? 'were' : 'was'; add(form, `문법: ‘${w}’ 앞에 ${be}를 넣어요. (${pv} ${w} → ${pv} ${be} ${w})`);
      }
      if (['a', 'an', 'the'].includes(w) && w === t[i + 1]) add(form, `문법: ‘${w}’가 두 번 들어갔어요.`);
      if (['a', 'an', 'the'].includes(w) && PURE_PAST.has(t[i + 1]) && !['saw'].includes(t[i + 1])) add(form, `문법: ‘${w}’ 뒤에는 이름을 나타내는 말(명사)이 와야 해요.`);
    });
    const g = []; checkTokens(t.filter((w, i) => !(['a', 'an', 'the'].includes(w) && w === t[i + 1])), g);
    g.filter(x => !(past && x.agree && !['was', 'were'].includes(x.form))).forEach(x => add(form, `문법: ${x.msg}`));
    prepIssues(q, t).forEach(x => (x.where ? add(content, x.where) : add(form, x)));
    // 주어와 동사
    const v0 = vIdx.find(i => i > 0 && t.slice(0, i).some(w => !PREP.has(w) && !CLAUSE_JOIN.has(w) && !['very', 'not'].includes(w)) || i === 0 && false);
    if (vIdx.length) hasVerb = true;
    if (v0 != null) { hasSubj = true; if (!first) first = t.slice(0, v0); }
    vIdx.forEach(i => sVerbs.push(t[i]));
    // 관사 빠짐: 모범 답안에서 a/an/the가 붙은 명사를 동사·전치사 바로 뒤에 맨몸으로 썼을 때
    mTok.forEach((n, k) => {
      const d = ['a', 'an', 'the'].includes(mTok[k - 1]) ? mTok[k - 1] : null; if (!d || !/^[a-z]{2,}$/.test(n) || isPluralNoun(n)) return;
      let hd = k; while (mTok[hd + 1] && !PREP.has(mTok[hd + 1]) && !CLAUSE_JOIN.has(mTok[hd + 1]) && !isPastTok(mTok[hd + 1])) hd++;
      if (isPluralNoun(mTok[hd]) || isPluralNoun(mTok[k + 1] || '')) return;
      t.forEach((w, i) => {
        if (w !== n || !i) return; const pv = t[i - 1];
        if (properCase(w) || pv === 'of' || pv === 'to' && presBase(w) && mTok[k - 2] !== 'to' || hd > k && t[i + 1] !== mTok[k + 1] || t[i + 1] && !PREP.has(t[i + 1]) && !CLAUSE_JOIN.has(t[i + 1]) && mTok[k + 1] !== t[i + 1]) return;
        if (PREP.has(pv) || (isPastTok(pv) && !SAY.has(pv) && (!['was', 'were'].includes(pv) || ['was', 'were'].includes(mTok[k - 2]))) || (/ing$/.test(pv) || BASE_VERBS.has(pv) && (AUX.has(t[i - 2]) || t[i - 2] === 'to')) && mTok[k - 2] === pv) add(form, `문법: ‘${n}’ 앞에 ‘${d}’를 넣어요. → ${pv} ${d} ${n}`);
      });
    });
  });

  // ③ 대문자·문장부호
  const firstLetter = raw.match(/[A-Za-z]/);
  if (firstLetter && /[a-z]/.test(firstLetter[0])) add(form, `대문자: 문장의 첫 글자는 대문자로 써요. (${raw.match(/[A-Za-z][A-Za-z']*/)[0]} → ${(w => w[0].toUpperCase() + w.slice(1))(fixMap[orig[0]] || raw.match(/[A-Za-z][A-Za-z']*/)[0])})`);
  if (/[.!?]["']?\s+[a-z]/.test(raw.replace(/"[^"]*"/g, m => m.replace(/[.!?](?=")/g, '')))) add(form, '대문자: 새 문장이 시작될 때마다 첫 글자를 대문자로 써요.');
  fixedRaw.split(/\s+/).forEach((w, i, arr) => {
    const bare = w.replace(/[^A-Za-z']/g, '').replace(/'s$/, ''); if (!bare || !/^[a-z]/.test(bare) || !i) return;
    const N = properCase(bare);
    if (N && !(FAMILY.has(bare) && /^(my|your|his|her|our|their|the|a)$/i.test(arr[i - 1])) && !(bare === 'chip' && /^(a|the)$/i.test(arr[i - 1]))) add(form, `대문자: 이름은 대문자로 시작해요. (${bare} → ${N})`);
  });
  if (/(^|\s)i(\s|$|')/.test(raw)) add(form, '대문자: 나(I)는 항상 대문자로 써요.');
  if (!/[.!?]["']?$/.test(raw)) add(form, '문장부호: 문장 끝에 마침표(.)를 찍어요.');

  // ④ 질문에 맞는 완전한 문장인지
  const k = keywordCheck(fixedRaw + (/\basleep\b/i.test(fixedRaw) ? ' sleep' : ''), q.keywords || [], q.minHits); // fell asleep = slept
  if (!k.pass) add(content, `핵심 내용이 빠졌어요. 책${q.page ? ` p.${q.page}` : ''} 장면을 다시 보고 질문에 맞게 써 보세요.`);
  if (!quoteOnly) {
    if (!hasVerb) add(content, /\b\w+ing\b/.test(outside) ? '완전한 문장: -ing 앞에 was나 were가 필요해요.' : '완전한 문장: 동사가 없어요. ‘누가 + 했다’가 들어간 문장으로 써 보세요.');
    else if (!hasSubj) add(content, '완전한 문장: ‘누가’ 했는지가 없어요. He, She나 이름으로 시작해 보세요.');
  }
  const asked = qTok.join(' ').match(/^(?:what|where|which|who)\b.*?\bdid (.+)$/);
  const others = parts.flat().some(w => CLAUSE_JOIN.has(w));
  if (k.pass && first && !['cause', 'inference', 'problem', 'conflict', 'theme', 'feeling'].includes(q.type)) {
    // 다른 사람을 주어로 썼을 때 (Chip에 대해 물었는데 Biff wore …)
    const mv = mTok.findIndex(isPastTok), mSub = mTok.slice(0, mv < 0 ? 0 : mv).filter(w => properCase(w)), mine = first.filter(w => properCase(w));
    const keys = gtokens((q.keywords || []).flat().join(' ')).map(ukus);
    if (mSub.length && mine.length && !mine.some(w => mSub.map(ukus).includes(ukus(w)) || keys.includes(ukus(w))) && !orig.some(w => mSub.map(ukus).includes(ukus(w)))) add(content, `누가 했는지 다시 확인해 보세요. 질문은 ${/^who\b/i.test(q.q) ? '누가 했는지' : `${mSub.map(showName).join(', ')}에 대해`} 묻고 있어요.`);
  }
  if (k.pass && !['cause', 'inference', 'problem', 'conflict', 'theme', 'feeling'].includes(q.type) && !others && parts.length === 1 && !expected.some(w => ['hate', 'hated'].includes(w)) && !gtokens(model).some(w => /n't$|^(not|never|no)$/.test(w)) && !expected.some(w => ['not', "didn't", 'missed'].includes(w)) && parts.flat().some(w => /n't$|^(not|never)$/.test(w))) add(content, '반대의 뜻이 되었어요. not이 들어가야 하는지 책을 다시 확인해 보세요.');
  if (k.pass && asked && sVerbs.length && !quoteOnly) {
    // What did Chip wear …? → wear(또는 비슷한 뜻의 동사)로 답했는지
    const base = w => PAST_BASE[w] || presBase(w) || toBase(w) || (IRREG[w] === 'be' ? 'be' : w), kws = gtokens((q.keywords || []).flat().join(' '));
    const qv = qTok.slice(qTok.indexOf('did') + 1).map(w => (BASE_VERBS.has(w) || PAST_OF[w] || expected.some(e => toBase(e) === w) ? w : null)).filter(Boolean);
    const okV = new Set([...qv, ...mTok.filter(isPastTok).map(base), ...kws.map(base), 'be', 'have', 'get', 'go', 'do', 'could', 'would', 'did', 'say', 'want', 'put', 'use', 'make', 'try', 'start', 'like', 'see', 'think', 'take', 'come', 'fall', 'land', 'slip', 'jump', 'climb', 'step', 'run', 'walk', 'hold', 'carry', 'find', 'love']);
    if (qv.length && !qv.includes('do') && !sVerbs.some(v => okV.has(base(v)) || AUX.has(v) || /n't$/.test(v))) add(content, `질문에 나온 동사를 과거형으로 써서 답해 보세요. (${qv[0]} → ${pastOf(qv[0])})`);
  }
  return { pass: !form.length && !content.length, formOk: !form.length, contentOk: !content.length, form, content, notes };
}
function inVocabPlain(w) { return vocab().has(w); }
function s3Auto(q) {
  const st = State.get('comp', q.id, {});
  if (q.choices && q.choices.length) return st.choice == null ? null : st.choice === q.correct;
  if (!(st.text || '').trim()) return null;
  return gradeAnswer(q, st.text).pass;
}
// 모범 답안은 스스로 고쳐서 통과했거나 서로 다른 답으로 2번 틀린 뒤에 볼 수 있다
const S3_TRIES = 2;
const s3Open = q => { const st = State.get('comp', q.id, {}); return (q.choices && q.choices.length) ? st.choice != null : !!st.passed || (st.tries || 0) >= S3_TRIES; };
function s3Questions(root, qs) {
  root.append(h('p', { class: 'mute' }, '책 내용을 떠올리며 영어 문장으로 답해 보세요. [확인]을 누르면 철자·문법·대문자·마침표와 내용을 함께 봐 줘요.'));
  qs.forEach((q, i) => {
    const st = State.get('comp', q.id, {});
    const out = h('div');
    const showAuto = asked => {
      out.innerHTML = '';
      const ok = s3Auto(q);
      if (ok == null) { if (asked) out.append(h('div', { class: 'fb info' }, '먼저 영어 문장으로 답을 써 주세요.')); return; }
      if (q.choices && q.choices.length) out.append(h('div', { class: 'fb ' + (ok ? 'good' : 'bad') }, ok ? h('span', { class: 'ok' }, '✓ 맞았어요!') : h('span', { class: 'ng' }, '✗ 다시 생각해 봐요.')));
      else {
        const s = State.get('comp', q.id, {}), g = gradeAnswer(q, s.text), left = S3_TRIES - (s.tries || 0);
        const head = g.pass ? '✓ 정답이에요! 내용도 문장도 정확해요.'
          : g.contentOk ? '내용은 정확해요! 하지만 철자와 문장 규칙을 한 번 더 확인해 볼까요?'
          : g.formOk ? '문장은 바르게 썼어요. 이번에는 질문에 맞는 내용인지 확인해 볼까요?' : '좋은 시도예요! 아래를 하나씩 고쳐서 다시 써 볼까요?';
        const fixes = [...g.content, ...g.form];
        out.append(h('div', { class: 'fb ' + (g.pass ? 'good' : g.contentOk ? 'info' : 'bad') },
          h('div', { class: g.pass ? 'ok' : 'ng' }, head),
          fixes.length ? h('ul', null, ...fixes.map(x => h('li', null, x))) : null,
          g.notes.length ? h('div', { class: 'small mute' }, '참고: ', g.notes.join(' ')) : null,
          s3Open(q) ? reveal([h('div', { class: 'row' }, h('b', null, q.answer), playBtn(q.answer)), q.answerKo ? h('div', { class: 'small mute' }, q.answerKo) : null].filter(Boolean), null, '모범 답안 보기')
            : h('div', { class: 'small mute' }, `고쳐서 통과하거나 ${left}번 더 도전하면 모범 답안을 볼 수 있어요.`),
          g.pass ? null : h('div', { class: 'small mute' }, '이 문제는 [7. 복습]에 모아 두었어요. 고쳐서 통과하면 “다시 해서 맞음”으로 바뀌어요.')));
      }
    };
    let input;
    if (q.choices && q.choices.length) {
      input = h('div', { class: 'choices' }, ...q.choices.map((c, j) => h('label', null,
        h('input', { type: 'radio', name: 'ch-' + q.id, checked: st.choice === j, onchange: () => { State.set('comp', q.id, { ...State.get('comp', q.id, {}), choice: j }); } }),
        h('span', null, String.fromCharCode(9312 + j), ' ', c))));
      input.append(h('textarea', { placeholder: '(선택) 왜 그렇게 생각했는지 써 보세요', oninput: e => State.set('comp', q.id, { ...State.get('comp', q.id, {}), text: e.target.value }) }, st.text || ''));
    } else {
      input = h('textarea', { placeholder: 'Write your answer in English.', oninput: e => State.set('comp', q.id, { ...State.get('comp', q.id, {}), text: e.target.value }) }, st.text || '');
    }
    root.append(h('div', { class: 'card stack' },
      h('div', { class: 'row' }, h('span', { class: 'qnum' }, i + 1), h('span', { class: 'qtype' }, QTYPE_KO[q.type] || q.type), q.page ? h('span', { class: 'mute small' }, `p.${q.page}`) : null),
      enKo(h('span', { class: 'en' }, q.q), q.ko, playBtn(q.q)),
      input,
      h('div', { class: 'row' }, h('button', { class: 'btn ink', type: 'button', onclick: async () => {
        const ok = s3Auto(q); let s = State.get('comp', q.id, {});
        // 같은 답으로 [확인]을 또 누른 것은 도전 횟수에 넣지 않는다
        if (ok != null && !(q.choices && q.choices.length)) {
          const again = s.checked === s.text;
          s = { ...s, checked: s.text, passed: s.passed || ok, tries: (s.tries || 0) + (ok || again ? 0 : 1) };
          State.set('comp', q.id, s);
        }
        showAuto(true);
        if (ok === false) await addMistake({ sec: 3, type: 'comprehension', ref: q.id, wrong: q.choices ? q.choices[s.choice] : s.text, right: q.answer, note: q.q });
        if (ok) await markFixed('comprehension', q.id);
      } }, '확인')),
      out));
    // 전에 [확인]까지 누른 답만 결과를 다시 보여 준다 (쓰다 만 답은 채점하지 않는다)
    if (st.choice != null || st.text && st.checked === st.text) showAuto();
  });
}
function s3Answers(root, qs) {
  root.append(h('p', { class: 'mute' }, '내 답과 예시 정답·근거 문장을 비교해 보세요. 예시 정답은 스스로 통과했거나 2번 도전한 문제부터 열려요. 틀린 문제는 자동으로 [7. 복습]에 모여요.'));
  qs.forEach((q, i) => {
    const st = State.get('comp', q.id, {});
    const auto = s3Auto(q), open = s3Open(q);
    const mine = q.choices && q.choices.length ? (st.choice != null ? q.choices[st.choice] : '') : st.text;
    root.append(h('div', { class: 'card stack' },
      h('div', { class: 'row' }, h('span', { class: 'qnum' }, i + 1), h('span', { class: 'qtype' }, QTYPE_KO[q.type] || q.type)),
      enKo(h('span', { class: 'en' }, q.q), q.ko),
      h('div', null, h('span', { class: 'mute small' }, '내 답  '), mine ? h('span', null, mine) : h('span', { class: 'mute' }, '(아직 안 썼어요)'),
        auto == null ? null : h('span', { class: auto ? 'ok' : 'ng', style: `margin-left:8px;color:var(--${auto ? 'leaf' : 'berry'})` }, auto ? '자동: 통과' : '자동: 보완 필요')),
      !open ? h('div', { class: 'fb info' }, '🔒 아직 잠겨 있어요. [문제 풀기]에서 답을 쓰고 [확인]을 눌러 보세요.') : h('div', null, h('span', { class: 'mute small' }, '예시 정답  '), enKo(h('b', null, q.choices ? `${String.fromCharCode(9312 + (q.correct || 0))} ${q.answer}` : q.answer), q.answerKo, playBtn(q.answer))),
      open && q.evidence ? h('div', { class: 'evidence' }, h('div', { class: 'mute small' }, `근거 문장${q.evidencePage || q.page ? ` (p.${q.evidencePage || q.page})` : ''}`), h('div', { class: 'en' }, q.evidence)) : null,
      open && q.explain ? h('div', { class: 'small' }, '💡 ', q.explain) : null));
  });
}

// ───────────────────────── 섹션 4: 내용 요약 ─────────────────────────
const FRAMES = {
  elements: { title: 'Story Elements', fields: [
    ['characters', 'Main Characters', '주요 인물', 'Who is in the story?'],
    ['setting', 'Setting', '배경', 'Where and when does it happen?'],
    ['event', 'Main Event', '주요 사건', 'What happens?'],
    ['ending', 'Ending', '결말', 'How does it end?']] },
  bme: { title: 'Beginning · Middle · Ending', fields: [
    ['beginning', 'Beginning', '처음', 'How does the story start?'],
    ['middle', 'Middle', '가운데', 'What problem or big event happens?'],
    ['ending', 'Ending', '끝', 'How is it solved? How does it end?']] },
  plot: { title: 'Plot Diagram', fields: [
    ['exposition', 'Exposition', '발단', 'Who, where, when?'],
    ['conflict', 'Conflict', '갈등', 'What is the problem?'],
    ['rising', 'Rising Action', '전개', 'What happens as the problem grows?'],
    ['climax', 'Climax', '절정', 'What is the most exciting moment?'],
    ['falling', 'Falling Action', '하강', 'What happens after the climax?'],
    ['resolution', 'Resolution', '해결', 'How does it end?']] },
};
function frameFor() { const s = BOOK.summary || {}; return FRAMES[s.frame] ? s.frame : BOOK.meta.stage <= 4 ? 'elements' : BOOK.meta.stage <= 7 ? 'bme' : 'plot'; }
function plotSVG() {
  const pts = [[20, 190], [140, 170], [280, 110], [380, 30], [500, 110], [640, 175]];
  const f = FRAMES.plot.fields;
  return `<svg class="plot-svg" viewBox="-45 0 790 230" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Plot diagram">
  <polyline points="${pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="#1B2A4A" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
  ${pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="13" fill="${i === 3 ? '#E07A5F' : '#1B2A4A'}"/><text x="${p[0]}" y="${p[1] + 5}" text-anchor="middle" font-size="14" font-weight="600" fill="#fff">${i + 1}</text>
  <text x="${p[0]}" y="${i === 3 ? p[1] - 20 : p[1] + 32}" text-anchor="middle" font-size="13" fill="#1B2A4A">${f[i][1]} · ${f[i][2]}</text>`).join('')}
</svg>`;
}
function renderS4(root) {
  const fr = frameFor();
  subTabs(root, [
    { name: '요약하기', render: r => s4Form(r, fr, false) },
    { name: '정답 예시', answer: true, render: r => s4Form(r, fr, true) },
  ]);
}
function s4Form(root, fr, answer) {
  const F = FRAMES[fr];
  const ex = Object.fromEntries(((BOOK.summary || {}).fields || []).map(f => [f.key, f]));
  root.append(h('p', { class: 'mute' }, answer ? '정답 예시예요. 내 요약과 비교해 보세요.' : `${F.title} 틀에 맞춰 이야기를 영어로 정리해 보세요. 짧은 문장이나 단어도 좋아요.`));
  if (fr === 'plot') root.append(h('div', { html: plotSVG() }));
  const grid = h('div', { class: 'frame ' + fr });
  F.fields.forEach(([k, en, ko, q], i) => {
    const e = ex[k] || {};
    const body = answer
      ? h('div', null, enKo(h('div', { class: 'en' }, e.example || '—'), e.exampleKo), State.get('summary', k, '') ? h('div', { class: 'small mute', style: 'margin-top:6px' }, '내 답: ', State.get('summary', k, '')) : null)
      : h('textarea', { placeholder: q, oninput: ev => State.set('summary', k, ev.target.value) }, State.get('summary', k, ''));
    grid.append(h('div', { class: 'frame-box' },
      h('h4', null, fr === 'plot' ? h('span', { class: 'step' }, i + 1) : null, en, ' ', h('span', { class: 'mute small' }, ko)),
      answer ? null : h('div', { class: 'q' }, q), body));
  });
  root.append(grid);
}

// ───────────────────────── 섹션 5: 딕테이션 ─────────────────────────
function dictParts(str) { // "Kipper had a [[kite]]." → ['Kipper had a ', {ans:'kite'}, '.']
  const parts = []; let last = 0; const re = /\[\[(.+?)\]\]/g; let m;
  while ((m = re.exec(str))) { parts.push(str.slice(last, m.index)); parts.push({ ans: m[1] }); last = re.lastIndex; }
  parts.push(str.slice(last)); return parts;
}
const dnorm = s => words(s).join(' ');
function renderS5(root) {
  subTabs(root, [
    { name: '받아쓰기', render: s5Dictate },
    { name: '정답 확인', answer: true, render: s5Answers },
  ]);
}
function s5Dictate(root) {
  const rows = allSentences().filter(s => s.dictation && /\[\[/.test(s.dictation));
  root.append(h('p', { class: 'mute' }, '▶를 눌러 문장을 듣고 빈칸에 들어갈 단어를 쓰세요. 대소문자와 문장부호는 틀려도 괜찮아요.'));
  const inputs = [];
  const card = h('div', { class: 'card' });
  rows.forEach((s, i) => {
    const saved = State.get('dict', s.id, []);
    let b = 0;
    const text = h('div', { class: 'dict-text' }, ...dictParts(s.dictation).map(p => {
      if (typeof p === 'string') return p;
      const n = b++;
      const inp = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, style: `width:${Math.max(4, p.ans.length + 2)}ch`,
        oninput: e => { e.target.classList.remove('wrong', 'right'); const arr = State.get('dict', s.id, []).slice(); arr[n] = e.target.value; State.set('dict', s.id, arr); } });
      inp.value = saved[n] || '';
      inputs.push({ inp, ans: p.ans, s });
      return inp;
    }));
    card.append(h('div', { class: 'dict-row' }, h('span', { class: 'qnum' }, i + 1), playBtn(s.text), text));
  });
  const result = h('div');
  const grade = async () => {
    let right = 0; const wrongs = [];
    for (const x of inputs) {
      const ok = dnorm(x.inp.value) === dnorm(x.ans);
      x.inp.classList.toggle('right', ok); x.inp.classList.toggle('wrong', !ok);
      if (ok) { right++; await markFixed('dictation', `${x.s.id}:${x.ans}`); }
      else wrongs.push(x);
    }
    for (const x of wrongs.filter(x => x.inp.value.trim())) await addMistake({ sec: 5, type: 'dictation', ref: `${x.s.id}:${x.ans}`, wrong: x.inp.value, right: x.ans, note: x.s.text, sentence: x.s.text });
    result.innerHTML = '';
    result.append(h('div', { class: 'fb ' + (wrongs.length ? 'bad' : 'good') },
      h('b', null, `${inputs.length}개 중 ${right}개 맞았어요.`),
      wrongs.length ? h('div', null, '빨간 칸을 다시 듣고 고쳐 써 보세요. 고친 뒤 [자동 채점]을 또 누르면 돼요.') : h('div', { class: 'ok' }, '✓ 모두 맞았어요! 훌륭해요.')));
    const firstWrong = wrongs[0]; if (firstWrong) firstWrong.inp.focus();
  };
  root.append(card, h('div', { class: 'row' }, h('button', { class: 'btn ink', type: 'button', onclick: grade }, '자동 채점'),
    h('button', { class: 'btn', type: 'button', onclick: () => { inputs.forEach(x => { x.inp.value = ''; x.inp.classList.remove('right', 'wrong'); }); State.data.dict = {}; State.save(); result.innerHTML = ''; } }, '모두 지우기')), result);
}
function s5Answers(root) {
  const rows = allSentences().filter(s => s.dictation && /\[\[/.test(s.dictation));
  const card = h('div', { class: 'card' });
  rows.forEach((s, i) => card.append(h('div', { class: 'dict-row' }, h('span', { class: 'qnum' }, i + 1), playBtn(s.text),
    h('div', { class: 'dict-text' }, enKo(h('span', { html: esc(s.dictation).replace(/\[\[(.+?)\]\]/g, '<mark>$1</mark>') }), s.ko)))));
  root.append(card);
}

// ───────────────────────── 섹션 6: 스피킹 ─────────────────────────
function speakFeedback(item, said) {
  const k = keywordCheck(said, item.keywords || [], item.minHits);
  const g = grammarCheck(said, { spoken: true, tense: item.tense || 'any' });
  const good = [], fix = [];
  if (k.pass) good.push('질문에 맞는 내용을 말했어요.');
  else fix.push(`책 내용을 더 넣어 보세요. 핵심 단어: ${k.misses.map(m => m[0]).join(', ')}`);
  if (!g.issues.length && words(said).length >= 3) good.push('문법이 자연스러워요.');
  if (words(said).length < 3) fix.push('완전한 문장으로 말해 보세요. (누가 + 했다 + …)');
  g.issues.forEach(x => fix.push(x.msg));
  // 고칠 점에 나온 낱말이 핵심어면 '내용' 칭찬도 빼지 않고 두되, 문법 칭찬은 고칠 점이 하나라도 있으면 뺀다
  if (fix.length) { const i = good.indexOf('문법이 자연스러워요.'); if (i >= 0) good.splice(i, 1); }
  return { ok: k.pass && !fix.length, good, fix: [...new Set(fix)], corrected: g.issues.length ? g.corrected : '', natural: item.answer };
}
// [바른 답 보기] 버튼 뒤에 숨긴 내용
function reveal(nodes, onOpen, label = '바른 답 보기') {
  const box = h('div', { class: 'reveal-box' }, ...[].concat(nodes));
  const btn = h('button', { class: 'btn small', type: 'button', onclick: () => { const o = box.classList.toggle('show'); btn.textContent = o ? '바른 답 숨기기' : label; if (o && onOpen) onOpen(); } }, label);
  return h('div', { style: 'margin-top:6px' }, btn, box);
}
function feedbackBox(f, { hide = false } = {}) {
  const box = h('div', { class: 'fb ' + (f.ok ? 'good' : 'info') });
  if (f.good.length) box.append(h('div', null, h('span', { class: 'ok' }, '잘한 점 '), f.good.join(' ')));
  if (f.fix.length) box.append(h('div', null, h('span', { class: 'ng' }, '고칠 점'), h('ul', null, ...f.fix.map(x => h('li', null, x)))));
  const answerNodes = [
    f.corrected ? h('div', null, '내 문장 고치면 → ', h('span', { class: 'fix' }, f.corrected)) : null,
    h('div', { class: 'row', style: 'margin-top:6px' }, h('span', null, '자연스러운 문장: '), h('b', null, f.natural), playBtn(f.natural)),
  ].filter(Boolean);
  if (hide) { const r = reveal(answerNodes); box.append(r); box._reveal = r; } else box.append(...answerNodes);
  return box;
}
// 질문 → 대답 녹음 → 피드백 → 따라 말하기 → 다음. 섹션 6·7이 같이 쓴다
// hideAnswer(섹션 7): 바른 답을 숨겨 두고, 학생이 [바른 답 보기]를 누르면 들려주고 따라 말하게 한다
function conversation(root, { sec, items, intro, askText = it => it.q, checker, hideAnswer = false }) {
  const session = Date.now();
  const chat = h('div', { class: 'chat' });
  const ctrl = h('div');
  let i = 0, turn = 0;
  const bubble = (who, ...kids) => { const b = h('div', { class: 'bubble ' + (who === 'ai' ? 'ai' : 'me') }, h('div', { class: 'who' }, who === 'ai' ? 'AI 선생님' : '나'), ...kids); chat.append(b); b.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return b; };
  const next = () => { i++; ask(); };
  async function ask() {
    ctrl.innerHTML = '';
    if (i >= items.length) {
      const end = 'Great job! You answered all the questions.';
      bubble('ai', h('div', { class: 'en' }, end), h('div', { class: 'ko show' }, '모든 질문에 답했어요! 기록은 [기록] 탭에 저장됐어요.'));
      await addLog({ sec, session, role: 'ai', text: end }); Voice.speak(end);
      ctrl.append(h('button', { class: 'btn sky', type: 'button', onclick: () => { chat.innerHTML = ''; i = 0; ask(); } }, '처음부터 다시'));
      return;
    }
    const it = items[i]; const q = askText(it);
    bubble('ai', enKo(h('div', { class: 'en' }, q), it.ko, playBtn(it.speakText || q)), it.show ? h('div', { class: 'evidence en' }, it.show) : null);
    await addLog({ sec, session, role: 'ai', text: q, ref: it.ref || it.id });
    const my = ++turn;
    const rec = listenUI(r => answered(it, r), undefined, q);
    ctrl.append(rec);
    await Voice.speak(it.speakText || q);
    // 질문을 다 읽고 나면 바로 듣기 시작 (선생님 목소리가 녹음에 섞이지 않게 읽기가 끝난 뒤에)
    if (my === turn && rec.isConnected) rec.start();
  }
  // AI 대화용 듣기: 계속 듣기(continuous) + 실시간 자막 + [말하기 완료]
  // hint: 음성 인식 prompt (질문 또는 따라 말할 문장). 생각하느라 잠깐 멈춰도 잘리지 않게 4.5초 조용해야 자동으로 끝낸다
  function listenUI(onResult, startLabel = '● 말하기 시작', hint = '') {
    return recorderUI({ startLabel, stopLabel: '■ 말하기 완료', caption: true, capture: { lang: Voice.accent, hint, namesOnly: true, autoStopMs: SPEAK_SILENCE_MS }, onResult });
  }
  async function answered(it, r) {
    if (!r.transcript) return;
    ctrl.innerHTML = '';
    bubble('me', h('div', { class: 'en' }, r.transcript), audioEl(r.blob));
    const f = checker(it, r.transcript);
    await addLog({ sec, session, role: 'student', text: r.transcript, audio: r.blob, ref: it.ref || it.id, fb: { ok: f.ok, fix: f.fix, corrected: f.corrected, natural: f.natural } });
    if (!f.ok) await it.onWrong?.(r.transcript, f); else await it.onRight?.();
    if (hideAnswer) {
      const reply = f.ok ? 'Well done!' : 'Good try!';
      const fbBox = feedbackBox(f, { hide: true });
      bubble('ai', h('div', { class: 'en' }, reply), fbBox);
      await addLog({ sec, session, role: 'ai', text: reply, fb: { corrected: f.corrected, natural: f.natural } });
      Voice.speak(reply);
      const open = () => { const b = fbBox._reveal.querySelector('.reveal-box'); if (!b.classList.contains('show')) fbBox._reveal.querySelector('button').click(); Voice.speak(f.natural).then(() => shadow(it, f.natural, 0)); };
      ctrl.append(h('button', { class: 'btn sky', type: 'button', onclick: open }, '바른 답 보고 따라 말하기'), ' ', h('button', { class: 'btn', type: 'button', onclick: next }, '다음 질문 ▶'));
      return;
    }
    const reply = f.ok ? 'Well done! Now say it like this.' : 'Good try! Let\'s say it like this.';
    bubble('ai', h('div', { class: 'en' }, reply), feedbackBox(f));
    await addLog({ sec, session, role: 'ai', text: `${reply} ${f.natural}` });
    await Voice.speak(reply); await Voice.speak(f.natural);
    shadow(it, f.natural, 0);
  }
  function shadow(it, target, tries) {
    ctrl.innerHTML = '';
    const my = ++turn;
    const rec = listenUI(async r => {
        if (!r.transcript) return;
        bubble('me', h('div', { class: 'en' }, r.transcript), audioEl(r.blob));
        const { ops } = align(words(target), words(r.transcript), near);
        const acc = Math.round(100 * ops.filter(o => o.op === 'eq').length / Math.max(1, words(target).length));
        const miss = ops.filter(o => o.op === 'del' || o.op === 'sub').map(o => o.t).filter(Boolean);
        await addLog({ sec, session, role: 'student', text: r.transcript, audio: r.blob, ref: it.ref || it.id, shadow: true, fb: { acc } });
        const msg = acc >= 80 ? `Excellent! (${acc}%)` : `Almost! (${acc}%) Try once more.`;
        bubble('ai', h('div', { class: 'en' }, msg), miss.length && acc < 100 ? h('div', { class: 'small' }, '다시 들어 볼 단어: ', h('b', null, miss.slice(0, 6).join(', '))) : null);
        await addLog({ sec, session, role: 'ai', text: msg });
        Voice.speak(acc >= 80 ? 'Excellent!' : 'Almost! Try once more.');
        ctrl.innerHTML = '';
        if (acc < 80 && tries < 1) ctrl.append(h('button', { class: 'btn', type: 'button', onclick: () => shadow(it, target, tries + 1) }, '한 번 더 따라 하기'));
        ctrl.append(h('button', { class: 'btn sky', type: 'button', onclick: next }, '다음 질문 ▶'));
      }, '● 따라 말하기', target);
    ctrl.append(h('div', { class: 'mute small' }, '자연스러운 문장을 따라 말해 보세요.'), rec,
      h('button', { class: 'btn small', type: 'button', style: 'margin-top:6px', onclick: next }, '건너뛰기'));
    // 원어민 문장을 들려준 바로 뒤라면 곧바로 듣기 시작
    setTimeout(() => { if (my === turn && rec.isConnected && !(Voice.cur)) rec.start(); }, 150);
  }
  root.append(h('div', { class: 'card' }, intro, chat, ctrl));
  ctrl.append(h('button', { class: 'btn sky', type: 'button', onclick: () => { Voice.speak(''); ask(); } }, '▶ 대화 시작'));
  if (!SR) ctrl.prepend(h('div', { class: 'fb info' }, '이 브라우저는 음성 인식이 없어요. Chrome이나 Edge를 쓰면 말로 답할 수 있어요. 지금은 녹음 + 글자 입력으로 진행해요.'));
}
async function historyView(root, sec, { hide = false } = {}) {
  const logs = (await DB.all(BOOK_ID)).filter(x => x.kind === 'log' && x.sec === sec).sort((a, b) => a.ts - b.ts);
  if (!logs.length) { root.append(h('p', { class: 'mute' }, '아직 기록이 없어요.')); return; }
  const bySession = {};
  for (const l of logs) (bySession[l.session] ||= []).push(l);
  for (const [sid, list] of Object.entries(bySession).reverse()) {
    const box = h('div', { class: 'session' }, h('div', { class: 'mute small' }, new Date(+sid).toLocaleString('ko-KR')));
    const chat = h('div', { class: 'chat' });
    for (const l of list) {
      const ans = [];
      if (l.fb && l.fb.corrected) ans.push(h('div', { class: 'small' }, '교정: ', h('b', null, l.fb.corrected)));
      if (hide && l.role === 'ai' && l.fb && l.fb.natural) ans.push(h('div', { class: 'small row' }, '자연스러운 문장: ', h('b', null, l.fb.natural), playBtn(l.fb.natural)));
      chat.append(h('div', { class: 'bubble ' + (l.role === 'ai' ? 'ai' : 'me') },
        h('div', { class: 'who' }, l.role === 'ai' ? 'AI 선생님' : l.shadow ? '나 (따라 말하기)' : '나'),
        h('div', { class: 'row' }, h('span', { class: 'grow' }, l.text), l.role === 'ai' ? playBtn(l.text) : null),
        l.audio ? audioEl(l.audio) : null,
        l.fb && l.fb.fix && l.fb.fix.length ? h('div', { class: 'small mute' }, l.fb.fix.join(' / ')) : null,
        ans.length ? (hide ? reveal(ans) : ans) : null));
    }
    box.append(chat); root.append(box);
  }
}
function renderS6(root) {
  const items = (BOOK.speaking || []).map(s => ({
    ...s, ref: s.id,
    onWrong: (said, f) => addMistake({ sec: 6, type: 'speaking', ref: s.id, wrong: said, right: s.answer, note: f.fix[0] || s.q }),
    onRight: () => markFixed('speaking', s.id),
  }));
  subTabs(root, [
    { name: 'AI와 대화하기', render: r => conversation(r, { sec: 6, items, intro: h('p', { class: 'mute' }, 'AI 선생님이 책 내용을 영어로 물어봐요. 마이크로 대답하면 바로 피드백을 주고, 자연스러운 문장을 따라 말하게 도와줘요.'), checker: speakFeedback }) },
    { name: '대화 기록', render: r => historyView(r, 6) },
  ]);
}

// ───────────────────────── 섹션 7: 복습 ─────────────────────────
const MTYPE = { compose: ['1', '표현 활용 (영작)'], fluency: ['2', '유창하게 읽기 — 문장 연습'], comprehension: ['3', '내용 이해'], dictation: ['5', '딕테이션'], speaking: ['6', '스피킹'] };
function renderS7(root) {
  subTabs(root, [
    { name: '오답·실수 리포트', render: s7Report },
    { name: '음성 복습 퀴즈', render: s7Quiz },
    { name: '퀴즈 기록', render: r => historyView(r, 7, { hide: true }) },
  ]);
}
// 틀리거나 리듬이 어색했던 문장 하나: [원어민 듣기] → [따라 녹음하기] → 분석
// 같은 문장의 유창성 기록은 하나로 합친다 (예전 기록·쪽 전체 녹음·문장 녹음이 겹쳐도 1번만 보이게)
function groupFluency(list) {
  const map = new Map();
  for (const m of list.slice().sort((a, b) => b.ts - a.ts)) {
    const k = norm(m.sentence || m.right);
    const g = map.get(k);
    if (!g) map.set(k, { main: m, all: [m], tries: m.tries || 1 });
    else { g.all.push(m); g.tries += m.tries || 1; }
  }
  return [...map.values()].sort((a, b) => a.main.fixed - b.main.fixed || b.main.ts - a.main.ts);
}
function sentencePractice(grp) {
  const m = grp.main;
  const tk = parseChunked(m.chunked || m.sentence || m.right);
  const out = h('div');
  const badge = h('span', { class: 'small', style: 'color:var(--leaf);margin-left:6px' }, m.fixed ? '✓ 다시 해서 맞음' : '');
  const count = h('span', { class: 'badge-n', title: '이 문장을 녹음한 횟수' }, `연습 ${grp.tries}회`);
  const rec = recorderUI({ small: true, startLabel: '● 따라 녹음하기', stopLabel: '■ 정지 및 제출', capture: FLUENCY_CAPTURE(m.sentence || m.right), onResult: async cap => {
    out.innerHTML = ''; if (!cap.transcript) return;
    const r = analyzeFluency(tk, cap);
    const pass = fluencyPass(r);
    out.append(h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { class: 'small' }, '내 녹음'), audioEl(cap.blob)),
      h('div', { class: 'fb ' + (pass ? 'good' : 'info') }, pass ? h('span', { class: 'ok' }, '✓ 통과! 또렷하고 자연스럽게 읽었어요.') : h('span', null, '조금 더 연습해 봐요. 원어민 소리를 한 번 더 듣고 따라 해요.')),
      fluencyFeedback(tk, r));
    grp.tries++; m.tries = (m.tries || 1) + 1; count.textContent = `연습 ${grp.tries}회`;
    if (pass) { for (const x of grp.all) x.fixed = true; badge.textContent = '✓ 다시 해서 맞음'; }
    for (const x of pass ? grp.all : [m]) await DB.put(x);
  } });
  return h('div', { class: 'sent-row' },
    h('div', { class: 'small mute' }, '지난번: ', m.note || m.wrong, count, badge),
    h('div', { class: 'chunked', html: chunkHTML(tk) }),
    h('div', { class: 'row' }, h('span', { class: 'small mute' }, '①'), h('button', { class: 'btn small sky', type: 'button', onclick: () => Voice.speak(m.right) }, '▶ 원어민 듣기'),
      h('button', { class: 'btn small', type: 'button', onclick: () => Voice.speak(m.right, { rate: 0.6 }) }, '▶ 천천히'), h('span', { class: 'small mute' }, '→ ② 아래에서 따라 녹음하기')),
    rec, out);
}
async function s7Report(root) {
  await loadMistakes();
  const uniq = [...MISTAKES.filter(m => m.type !== 'fluency'), ...groupFluency(MISTAKES.filter(m => m.type === 'fluency')).map(g => g.main)];
  const open = uniq.filter(m => !m.fixed), fixed = uniq.filter(m => m.fixed);
  root.append(h('div', { class: 'card' },
    h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', null, `아직 연습이 필요한 것 ${open.length}개`), h('span', { class: 'mute small' }, `  ·  다시 해서 맞힌 것 ${fixed.length}개`)),
      h('button', { class: 'btn sky', type: 'button', onclick: exportReport }, '⬇ 학습 기록 내보내기'),
      h('button', { class: 'btn small', type: 'button', onclick: async () => { if (!confirm('이 책의 모든 기록(실수·녹음·입력한 답)을 지울까요?')) return; await DB.clear(BOOK_ID); State.clear(); MISTAKES = []; show('s7'); } }, '기록 지우기')),
    h('div', { class: 'small mute' }, '바른 답은 먼저 스스로 떠올려 본 뒤 [바른 답 보기]로 확인하세요. 내보내기 파일(HTML 한 개)에는 실수 목록, 입력한 답, 녹음이 모두 들어 있어요.')));
  if (!MISTAKES.length) { root.append(h('p', { class: 'mute' }, '아직 모인 실수가 없어요. 섹션 1~6을 풀면 여기에 자동으로 모여요.')); return; }
  for (const [type, [n, label]] of Object.entries(MTYPE)) {
    const list = MISTAKES.filter(m => m.type === type).sort((a, b) => a.fixed - b.fixed || b.ts - a.ts);
    if (!list.length) continue;
    if (type === 'fluency') {
      const groups = groupFluency(list);
      const headF = h('h3', null, `섹션 ${n} · ${label}`, h('span', { class: 'count' }, groups.filter(g => !g.main.fixed).length));
      root.append(h('div', { class: 'card mistake-group' }, headF, ...groups.map(sentencePractice))); continue;
    }
    const head = h('h3', null, `섹션 ${n} · ${label}`, h('span', { class: 'count' }, list.filter(m => !m.fixed).length));
    root.append(h('div', { class: 'card mistake-group' }, head,
      ...list.map(m => h('div', { class: 'mistake' },
        h('div', null, h('span', { class: 'mute small' }, '내 답  '), h('span', { class: 'w' }, m.wrong), m.fixed ? h('span', { class: 'small', style: 'color:var(--leaf);margin-left:6px' }, '✓ 다시 해서 맞음') : null),
        m.type === 'comprehension' && !m.fixed && (q => q && !s3Open(q))((BOOK.comprehension || []).find(q => q.id === m.ref))
          ? h('div', { class: 'small mute' }, '바른 답은 [3. 내용 이해]에서 한 번 더 도전하면 볼 수 있어요.')
          : h('div', null, reveal([h('span', { class: 'r' }, m.right), ' ', playBtn(m.right)])),
        m.note ? h('div', { class: 'note' }, m.note) : null))));
  }
}
function quizItems() {
  const usable = MISTAKES.filter(m => m.type !== 'fluency'); // 유창성은 리포트의 문장 연습 카드로 따로 연습한다
  const open = usable.filter(m => !m.fixed).sort((a, b) => b.ts - a.ts);
  const pool = (open.length ? open : usable.slice().sort((a, b) => b.ts - a.ts)).slice(0, 8);
  const items = [];
  for (const m of pool) {
    const base = { id: 'm' + m.id, ref: m.ref, mistake: m };
    if (m.type === 'compose') {
      const c = (BOOK.compose || []).find(x => x.id === m.ref) || {};
      items.push({ ...base, q: 'How do you say this in English?', show: c.ko || '', ko: c.ko, answer: c.answer || m.right, keywords: [...(c.mustUse || []), ...composeKeyWords(c)].filter(g => g.length), tense: 'any' });
      if (!items[items.length - 1].keywords.length) items[items.length - 1].keywords = [[m.right]];
    } else if (m.type === 'comprehension') {
      const q = (BOOK.comprehension || []).find(x => x.id === m.ref) || {};
      items.push({ ...base, q: q.q || m.note, ko: q.ko, answer: q.answer || m.right, keywords: q.keywords || [[m.right]], minHits: q.minHits, tense: 'any' });
    } else if (m.type === 'dictation') {
      const s = m.sentence || m.note;
      items.push({ ...base, q: 'Listen and repeat.', speakText: `Listen and repeat. ${s}`, show: s.replace(new RegExp('\\b' + reEsc(m.right) + '\\b', 'i'), '_____'), ko: '문장을 듣고 그대로 따라 말해 보세요. 빈칸에 들어갈 낱말에 귀 기울여요.', answer: s, keywords: [[m.right]], tense: 'any', read: true });
    } else if (m.type === 'speaking') {
      const s = (BOOK.speaking || []).find(x => x.id === m.ref) || {};
      items.push({ ...base, q: s.q || m.note, ko: s.ko, answer: s.answer || m.right, keywords: s.keywords || [[m.right]], tense: s.tense || 'any' });
    }
  }
  if (!items.length) {
    for (const e of (BOOK.expressions || []).slice().sort(() => Math.random() - 0.5).slice(0, 5))
      items.push({ id: 'x' + e.id, ref: e.id, q: `Make a sentence with “${e.expr}”.`, ko: `“${e.expr}”(${e.ko})를 넣어 문장을 말해 보세요.`, answer: (e.examples || [])[0]?.en || e.expr, keywords: [[e.expr]], minHits: 1, tense: 'any', expr: true });
  }
  return items;
}
function quizCheck(it, said) {
  if (it.read) {
    const { ops } = align(words(it.answer), words(said), near);
    const acc = Math.round(100 * ops.filter(o => o.op === 'eq').length / Math.max(1, words(it.answer).length));
    const hasWord = keywordCheck(said, it.keywords, 1).pass;
    const ok = acc >= 80 && hasWord;
    return { ok, good: ok ? [`정확하게 따라 말했어요 (${acc}%).`] : [], fix: ok ? [] : [`${acc}% 맞게 들렸어요.${hasWord ? '' : ' 빈칸 낱말이 들리지 않았어요.'}`], corrected: '', natural: it.answer };
  }
  return speakFeedback(it, said);
}
async function s7Quiz(root) {
  await loadMistakes();
  const items = quizItems().map(it => ({
    ...it,
    onRight: async () => { if (it.mistake) { it.mistake.fixed = true; await DB.put(it.mistake); } },
    onWrong: async () => {},
  }));
  const nFl = MISTAKES.filter(m => m.type === 'fluency' && !m.fixed).length;
  conversation(root, { sec: 7, items, checker: quizCheck, hideAnswer: true,
    intro: h('div', null,
      h('p', { class: 'mute' }, MISTAKES.some(m => m.type !== 'fluency') ? `내가 틀렸던 것 ${items.length}개로 영어 퀴즈를 내요. 맞히면 리포트에서 “다시 해서 맞음”으로 바뀌어요. 바른 답은 [바른 답 보기]를 눌러야 보여요.` : '틀린 문제가 없어서 오늘 배운 표현으로 퀴즈를 내요.'),
      nFl ? h('p', { class: 'small mute' }, `유창하게 읽기 문장 ${nFl}개는 [오답·실수 리포트] 탭에서 한 문장씩 듣고 따라 녹음해요.`) : null) });
}


// ───────────────────────── 학습 기록 내보내기 ─────────────────────────
const blobToData = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.onerror = () => r(''); f.readAsDataURL(b); });
async function exportReport() {
  toast('기록을 모으는 중…');
  const all = (await DB.all(BOOK_ID)).sort((a, b) => a.ts - b.ts);
  const mistakes = all.filter(x => x.kind === 'mistake');
  const logs = all.filter(x => x.kind === 'log');
  const m = BOOK.meta;
  const rows = [];
  for (const [type, [n, label]] of Object.entries(MTYPE)) {
    let list = mistakes.filter(x => x.type === type); if (!list.length) continue;
    if (type === 'fluency') list = groupFluency(list).map(g => ({ ...g.main, note: `${g.main.note || ''} (연습 ${g.tries}회)` }));
    rows.push(`<h3>섹션 ${n} · ${label}</h3><table><tr><th>내 답</th><th>바른 답</th><th>메모</th><th>상태</th></tr>${list.map(x => `<tr><td class="w">${esc(x.wrong)}</td><td class="r">${esc(x.right)}</td><td>${esc(x.note || '')}</td><td>${x.fixed ? '다시 해서 맞음' : '연습 필요'}</td></tr>`).join('')}</table>`);
  }
  const ans = [];
  for (const c of BOOK.compose || []) { const t = State.get('compose', c.id, ''); if (t) ans.push(`<li><b>${esc(c.ko)}</b><br>${esc(t)}</li>`); }
  for (const q of BOOK.comprehension || []) { const s = State.get('comp', q.id, {}); const t = q.choices && s.choice != null ? q.choices[s.choice] : s.text; if (t) ans.push(`<li><b>${esc(q.q)}</b><br>${esc(t)}${(a => a == null ? '' : a ? ' (자동: 통과)' : ' (자동: 보완 필요)')(s3Auto(q))}</li>`); }
  const summ = FRAMES[frameFor()].fields.map(([k, en]) => State.get('summary', k, '') ? `<li><b>${en}</b>: ${esc(State.get('summary', k, ''))}</li>` : '').join('');
  const logHtml = [];
  for (const sec of [6, 7]) {
    const list = logs.filter(l => l.sec === sec); if (!list.length) continue;
    logHtml.push(`<h3>섹션 ${sec} · ${sec === 6 ? '스피킹' : '복습 퀴즈'} 대화</h3>`);
    for (const l of list) {
      const audio = l.audio ? `<br><audio controls src="${await blobToData(l.audio)}"></audio>` : '';
      logHtml.push(`<div class="b ${l.role}"><small>${new Date(l.ts).toLocaleString('ko-KR')} · ${l.role === 'ai' ? 'AI' : l.shadow ? '학생(따라 말하기)' : '학생'}</small><br>${esc(l.text)}${l.fb && l.fb.corrected ? `<br><small>교정: ${esc(l.fb.corrected)}</small>` : ''}${audio}</div>`);
    }
  }
  const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>학습 기록 - ${esc(m.title)}</title>
<style>body{font-family:Pretendard,"Malgun Gothic",sans-serif;max-width:860px;margin:24px auto;padding:0 16px;color:#1B2A4A;line-height:1.6;background:#FAF7F2}h1{font-size:24px}h2{margin-top:28px;border-bottom:2px solid #E8DFD1}table{width:100%;border-collapse:collapse;background:#fff}td,th{border:1px solid #E8DFD1;padding:6px 8px;text-align:left;vertical-align:top}.w{color:#E07A5F}.r{color:#2f9e5b;font-weight:600}.b{background:#fff;border:1px solid #E8DFD1;border-radius:12px;padding:8px 12px;margin:6px 0}.b.ai{background:#efecfa}audio{height:34px;margin-top:4px}</style></head><body>
<h1>${esc(m.title)} <small>ORT Stage ${m.stage}</small></h1><p>내보낸 날: ${new Date().toLocaleString('ko-KR')}</p>
<h2>오답·실수 리포트</h2>${rows.join('') || '<p>기록된 실수가 없어요.</p>'}
<h2>입력한 답</h2><ul>${ans.join('') || '<li>없음</li>'}</ul>${summ ? `<h2>내용 요약</h2><ul>${summ}</ul>` : ''}
<h2>대화·녹음 기록</h2>${logHtml.join('') || '<p>없음</p>'}</body></html>`;
  const a = h('a', { href: URL.createObjectURL(new Blob([html], { type: 'text/html' })), download: `ORT-학습기록-${m.title.replace(/[^\w가-힣 -]/g, '')}-${new Date().toISOString().slice(0, 10)}.html` });
  document.body.append(a); a.click(); a.remove();
  toast('학습 기록 파일을 내려받았어요.');
}

// ───────────────────────── 시작 ─────────────────────────
function gate(enc, msg) {
  document.body.innerHTML = '';
  const inp = h('input', { type: 'text', autocomplete: 'off', placeholder: '비밀번호' });
  const err = h('div', { class: 'small', style: 'color:var(--berry);min-height:24px' }, msg || '');
  const go = async () => {
    err.textContent = '확인 중…';
    try { const book = await decryptBook(enc, inp.value.trim()); localStorage.setItem('ort:pw', inp.value.trim()); start(book); }
    catch { err.textContent = '비밀번호가 맞지 않아요.'; }
  };
  inp.onkeydown = e => { if (e.key === 'Enter') go(); };
  document.body.append(h('div', { class: 'gate-top' }, shelfLink()), h('div', { class: 'gate' }, h('div', { class: 'card' }, h('img', { class: 'gate-logo', src: LOGO_URL, alt: '' }), h('h2', null, 'PonderReader'), h('p', { class: 'mute' }, '선생님께 받은 비밀번호를 입력하세요. 한 번 입력하면 이 기기에서는 다시 묻지 않아요.'), inp, h('button', { class: 'btn ink', type: 'button', onclick: go }, '열기'), err)));
  inp.focus();
}
async function start(book) {
  BOOK = book; BOOK_ID = book.meta.id || book.meta.folder || book.meta.title;
  document.title = `${book.meta.title} · ORT Stage ${book.meta.stage}`;
  // 책 속 고유명사(문장 중간에 대문자로 시작하는 단어) → 교정 문장에서 대문자 유지
  PROPER = new Set();
  for (const s of allSentences()) clean(s.text).split(/\s+/).slice(1).forEach(w => { const c = w.replace(/[^A-Za-z']/g, ''); if (/^[A-Z][a-z]/.test(c)) PROPER.add(c.toLowerCase()); });
  // 문장 맨 앞에만 나오는 이름(Chip went…)은 위에서 못 잡으므로, 요약의 등장인물 칸에서 대문자 낱말을 이름으로 더한다
  for (const f of (book.summary && book.summary.fields) || []) if (f.key === 'characters') clean(f.example).split(/[\s,]+/).forEach(w => { const c = w.replace(/[^A-Za-z']/g, ''); if (/^[A-Z][a-z]/.test(c) && !['The', 'A', 'An', 'And', 'His', 'Her', 'Their', 'My'].includes(c)) PROPER.add(c.toLowerCase()); });  // 책 정답 문장 속 3인칭 동사(picks, goes…)의 원형을 동사 목록에 더한다 → "Mum pick" 같은 -s 빠짐을 잡는다
  for (const c of book.compose || []) for (const a of composeAnswers(c)) {
    const tk = gtokens(a);
    tk.forEach((w, i) => { if (i && isSubj3(tk, i - 1) && /[a-z]s$/.test(w) && !['is', 'was', 'has', 'does'].includes(w)) BASE_VERBS.add(toBase3(w)); });
  }
  State.load(BOOK_ID);
  await loadMistakes();
  document.body.innerHTML = '';
  document.body.append(header(), h('main'),
    h('footer', { class: 'credit' }, '채점은 영국식·미국식 철자를 모두 정답으로 봐요 (Mum/Mom, colour/color …)'));
  const first = (location.hash || '').replace('#', '');
  show(SECTIONS.some(s => s.id === first) ? first : 's1');
}
async function boot() {
  Voice.init();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register(new URL('../../sw.js', location.href)).catch(() => {});
  // 주소 끝 #pw=비밀번호&s=s5 → 비밀번호를 기억하고 주소에서 지운 뒤 해당 섹션을 연다
  const hp = location.hash.match(/pw=([^&]+)/);
  if (hp) {
    localStorage.setItem('ort:pw', decodeURIComponent(hp[1]));
    const sec = (location.hash.match(/[&#]s=(s\d)/) || [])[1];
    history.replaceState(null, '', location.pathname + location.search + (sec ? '#' + sec : ''));
  }
  if (!window.crypto || !crypto.subtle) { document.body.innerHTML = '<div class="gate"><div class="card"><h2>열 수 없어요</h2><p>이 페이지는 https 주소나 localhost로 열어야 해요. 파일을 더블클릭해서 열면 작동하지 않아요.</p></div></div>'; return; }
  let enc;
  try { const r = await fetch(BOOK_URL, { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status); enc = await r.json(); }
  catch { document.body.innerHTML = '<div class="gate"><div class="card"><h2>책 데이터를 불러오지 못했어요</h2><p>인터넷 연결을 확인하고 새로고침해 주세요. (파일을 더블클릭해서 열었다면 웹 주소로 열어 주세요.)</p></div></div>'; return; }
  const pw = localStorage.getItem('ort:pw');
  if (pw) { try { return start(await decryptBook(enc, pw)); } catch { return gate(enc, '비밀번호가 바뀌었어요. 새 비밀번호를 입력해 주세요.'); } }
  gate(enc);
}
// 시험용으로 바깥에서 쓸 수 있게 일부를 꺼내 둔다
window.ORT = { Voice, TTS, voiceCheck, sttPrompt, words, align, analyzeCompose, grammarCheck, keywordCheck, gradeAnswer, parseChunked, analyzeFluency, fluencyMarkup, fluencyFeedback, fluencyPass, linkingPoints, pitchOf, sentenceKind, ukus, stem };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
