// sw.js
// Service worker: بيخزن ملفات التطبيق (وخطوطه) عشان يفتح أوفلاين. طلبات Supabase وAladhan بتعدي من غير كاش.
// مع كل رفع لنسخة جديدة: غيّر VERSION، والتطبيق هيعرض «فيه نسخة جديدة — حدّث».

const VERSION = 'yawmi-v2.3.0';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './fonts/fonts.css',
  './fonts/plex-arabic-400.woff2',
  './fonts/plex-arabic-500.woff2',
  './fonts/plex-arabic-600.woff2',
  './fonts/plex-arabic-700.woff2',
  './fonts/plex-latin-400.woff2',
  './fonts/plex-latin-500.woff2',
  './fonts/plex-latin-600.woff2',
  './fonts/plex-latin-700.woff2',
  './fonts/cairo-arabic.woff2',
  './fonts/cairo-latin.woff2',
  './js/app.js',
  './js/auth.js',
  './js/backup.js',
  './js/config.js',
  './js/db.js',
  './js/goals.js',
  './js/money.js',
  './js/notify.js',
  './js/prayer-calc.js',
  './js/prefs.js',
  './js/recurring.js',
  './js/reminders.js',
  './js/rows.js',
  './js/schema.js',
  './js/sync.js',
  './js/tasks.js',
  './js/ui.js',
  './js/util.js',
  './js/wasted.js',
  './js/worship.js',
  './js/views/common.js',
  './js/views/goals-view.js',
  './js/views/home-view.js',
  './js/views/money-view.js',
  './js/views/plan-view.js',
  './js/views/reminders-view.js',
  './js/views/settings-view.js',
  './js/views/tasks-view.js',
  './js/views/wasted-view.js',
  './js/views/worship-view.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

const SHELL_PATHS = new Set(SHELL.map((u) => new URL(u, self.location.href).pathname));

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase وAladhan وأي حاجة برا: من غير كاش

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      return (await cache.match('./index.html')) || fetch(req);
    })());
    return;
  }

  // ملفات التطبيق بس بتتخدم من الكاش. أي طلب تاني (بيانات، API) بيروح للشبكة دايمًا.
  if (!SHELL_PATHS.has(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    return (await cache.match(req, { ignoreSearch: true })) || fetch(req);
  })());
});

// ---------- الإشعارات ----------
// ضغطة على الإشعار: نفتح التطبيق على الشاشة اللي الإشعار بيخصها
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = (e.notification.data && e.notification.data.url) || './#home';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const mine = all.filter((c) => { try { return new URL(c.url).origin === self.location.origin; } catch { return false; } });
    if (mine.length) {
      const c = mine[0];
      try { if (typeof c.navigate === 'function') await c.navigate(target); else c.postMessage({ type: 'navigate', url: target }); } catch {}
      try { await c.focus(); } catch {}
      return;
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

// المتصفح بدّل الاشتراك لوحده: نطلب من التطبيق يحفظ الاشتراك الجديد (لو فيه تاب مفتوح)
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { try { c.postMessage({ type: 'push-resubscribe' }); } catch {} }
  })());
});

// ---------- Web Push ----------
// الإشعار بيوصل من السيرفر (supabase/functions/yawmi-push) والتطبيق مقفول.
// الـpayload: {title, body, url, tag}. الـtag بيمنع تكرار نفس الإشعار.
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { title: 'يومي', body: e.data ? e.data.text() : '' }; }
  const title = data.title || 'يومي';
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    timestamp: Date.now(),
    data: { url: data.url || './#reminders' },
  }));
});
