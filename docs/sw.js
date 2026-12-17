// ORT Study 서비스 워커 — 배포 사이트 맨 위(docs/sw.js)에 복사된다. 로컬에서는 scripts/serve.mjs가 /sw.js로 내준다.
// 네트워크를 먼저 쓰고(새 책·엔진 업데이트가 바로 보이게), 끊기면 저장해 둔 것으로 연다.
const CACHE = 'ort-study-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || new Response('오프라인이에요. 인터넷에 연결한 뒤 다시 열어 주세요.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })))
  );
});
