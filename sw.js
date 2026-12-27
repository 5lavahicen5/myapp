/* Wolf Messenger — Service Worker
 * Задача: быстрый старт на слабом интернете.
 * НЕ трогает Firebase (Realtime DB, Auth, Storage) — эти запросы всегда идут в сеть.
 */

const VERSION = 'wolf-v1.3.1';
const SHELL_CACHE = VERSION + '-shell';
const CDN_CACHE = VERSION + '-cdn';
const IMG_CACHE = VERSION + '-img';

const SHELL_URLS = ['./', './index.html'];

// Хосты, которые можно кэшировать безопасно (версионированные библиотеки и шрифты)
const CDN_HOSTS = [
  'www.gstatic.com',        // firebase-app/auth/database compat (версия зашита в URL)
  'cdnjs.cloudflare.com',   // font-awesome 6.0.0-beta3 (версия в URL)
  'fonts.googleapis.com',
  'fonts.gstatic.com'
];

// Эти хосты никогда не перехватываем: realtime-трафик и API
const NEVER_HOSTS = [
  'onesignal.com',
  'firebaseio.com',
  'firebasestorage.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'googleapis.com',
  'firebaseinstallations.googleapis.com',
  'ch.at',
  'openrouter.ai',
  'api.allorigins.win',
  'commons.wikimedia.org',
  'turn.vdo.ninja'
];

// ---------- install: кладём оболочку в кэш ----------
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS.map((u) => new Request(u, { cache: 'reload' }))))
      .catch(() => {}) // офлайн при установке — не критично
  );
  // Новую версию не активируем сами, чтобы не сломать открытую сессию;
  // клиент покажет баннер и пришлёт SKIP_WAITING по нажатию.
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// ---------- activate: чистим старые версии ----------
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, CDN_CACHE, IMG_CACHE]);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

// ---------- fetch ----------
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Переходы по ссылкам (поддержка, информация, «забыл пароль», внешние сайты) — только из сети.
  // Раньше любой переход получал страницу мессенджера из кэша, поэтому открывался мессенджер.
  if (req.mode === 'navigate') {
    const isApp = url.origin === self.location.origin && (url.pathname === '/' || url.pathname.endsWith('/index.html'));
    if (!isApp) return;
  }

  // Realtime / API — не вмешиваемся
  if (NEVER_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) return;

  // 1) Навигация / сам index.html — stale-while-revalidate
  if (req.mode === 'navigate' || (url.origin === self.location.origin &&
      (url.pathname.endsWith('/') || url.pathname.endsWith('.html')))) {
    event.respondWith(staleWhileRevalidateHtml(event, req));
    return;
  }

  // 2) CDN библиотеки/шрифты — cache-first (URL версионированы)
  if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(req, CDN_CACHE));
    return;
  }

  // 3) Картинки (аватарки/иконка на ibb и т.п.) — stale-while-revalidate
  if (req.destination === 'image' || /\.(png|jpe?g|webp|gif|svg|ico)$/i.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(req, IMG_CACHE));
    return;
  }
  // остальное — сеть как есть
});

// ---------- стратегии ----------
async function staleWhileRevalidateHtml(event, req) {
  const cache = await caches.open(SHELL_CACHE);
  const key = new Request('./index.html');
  const cached = await cache.match(key);

  const networkPromise = fetch(req).then(async (res) => {
    if (res && res.ok) {
      const copy = res.clone();
      const newText = await copy.text();
      const oldText = cached ? await cached.clone().text() : null;
      await cache.put(key, new Response(newText, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      }));
      // Если страница изменилась и уже была в кэше — сообщаем клиентам
      if (oldText !== null && oldText !== newText) {
        notifyClients({ type: 'WOLF_UPDATE_READY' });
      }
    }
    return res;
  }).catch(() => null);

  if (cached) {
    // мгновенный ответ из кэша; фоновое обновление не даём прервать
    event.waitUntil(networkPromise);
    return cached;
  }
  // первого визита ещё не было — ждём сеть, а если её нет, отдаём то, что есть
  const net = await networkPromise;
  if (net) return net;
  return new Response('<!doctype html><meta charset="utf-8"><title>Нет сети</title><body style="font-family:system-ui;background:#0a1a1a;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center"><div>🐺<br>Нет соединения с интернетом.<br>Попробуйте позже.</div></body>', {
    status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (e) {
    return hit || Response.error();
  }
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  const net = fetch(req).then((res) => {
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => {});
    return res;
  }).catch(() => null);
  if (hit) return hit;
  return (await net) || Response.error();
}

async function notifyClients(msg) {
  const list = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  list.forEach((c) => c.postMessage(msg));
}
