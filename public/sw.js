/* 家庭账本 Service Worker
 * 策略：网络优先 + 强制不走 HTTP 缓存，保证每次打开都是最新版本。
 * HTML 导航请求只走网络（否则会缓存住旧的资源版本号，导致改了不生效）。
 * 断网时才回退到本地缓存，保证能打开页面。
 */
const CACHE = 'family-ledger-v3';
const SHELL = [
  './',
  './index.html',
  './css/style.css',
  './js/app.js',
  './js/api.js',
  './js/store.js',
  './js/update.js',
  './js/voice.js',
  './js/voice-parse.js',
  './manifest.json',
  './icon.svg',
];

self.addEventListener('install', (e) => {
  // 不预缓存，避免旧内容被写死；安装完立即接管
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/') || req.method !== 'GET') return;

  // 导航/HTML：只走网络，且不读 HTTP 缓存
  if (req.mode === 'navigate' || url.pathname.endsWith('.html')) {
    e.respondWith(
      fetch(req, { cache: 'no-store' }).catch(() => caches.match('./index.html'))
    );
    return;
  }

  // 静态资源：网络优先，强制 no-store 拿到线上最新，成功后更新本地缓存
  e.respondWith(
    fetch(req, { cache: 'no-store' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error()))
  );
});
