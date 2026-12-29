// sw.js
// Service worker: بيخزن ملفات التطبيق (وخطوطه) عشان يفتح أوفلاين. طلبات Supabase وAladhan بتعدي من غير كاش.
// مع كل رفع لنسخة جديدة: غيّر VERSION، والتطبيق هيعرض «فيه نسخة جديدة — حدّث».
//
// قواعد الفتح:
//  - فتح صفحة (navigate): شبكة بمهلة ٣ ثواني، ولو الشبكة بطيئة أو مقطوعة بيفتح من الكاش
//    (أي مسار جوّه التطبيق بيرجع index.html من الكاش).
//  - ملفات التطبيق الأساسية: من الكاش الأول، ولو مش موجودة من الشبكة.
//  - أي ملف تاني على نفس الأصل: شبكة بمهلة، وبعدها الكاش.
// التثبيت بيمشي ملف ملف، فملف واحد بايظ مايمنعش تثبيت الباقي، ومسح النسخ القديمة مش بيحصل
// غير لما النسخة الجديدة يبقى عندها الأساسيات (index.html + js/app.js).

const VERSION = 'yawmi-v2.4.0';
const NET_TIMEOUT_MS = 3000;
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
  './js/push.js',
  './js/recurring.js',
  './js/reminders.js',
  './js/rows.js',
  './js/schema.js',
  './js/sync.js',
  './js/task-reminders.js',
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
const INDEX_URL = new URL('./index.html', self.location.href).pathname;

// لو الصفحة اتفتحت من مسار جوّه مسار (زي /deep/link)، مسارات الملفات النسبية بتبقى /deep/js/app.js.
// الخريطة دي بترجّع المسار لملف التطبيق الأصلي بدل ما الطلب يروح للشبكة ويفشل.
const SHELL_SUFFIX = SHELL.map((u) => {
  const p = new URL(u, self.location.href).pathname;
  const cut = p.indexOf('/', 1);
  return [cut > 0 ? p.slice(cut) : p, u];
});

function shellFor(pathname) {
  if (SHELL_PATHS.has(pathname)) return pathname;
  let best = null;
  for (const [suffix, url] of SHELL_SUFFIX) {
    if (suffix.length > 1 && pathname.endsWith(suffix) && (!best || suffix.length > best[0].length)) best = [suffix, url];
  }
  return best ? best[1] : null;
}

const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
const fetchWithTimeout = (req, ms = NET_TIMEOUT_MS) => Promise.race([fetch(req), timeout(ms)]);

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // ملف ملف: لو واحد فشل، الباقي بيتخزن والتطبيق يفضل شغال
    await Promise.all(SHELL.map(async (u) => {
      try {
        const res = await fetch(new Request(u, { cache: 'reload' }));
        if (res && res.ok) await cache.put(u, res);
      } catch (err) { /* هيتجاب أول ما الشبكة ترجع */ }
    }));
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const mine = await caches.open(VERSION);
    const hasIndex = await mine.match('./index.html');
    const hasApp = await mine.match('./js/app.js');
    // بنمسح النسخ القديمة بس لو الجديدة كاملة الأساسيات — عشان مانسيبش التطبيق من غير كاش
    if (hasIndex && hasApp) {
      for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    }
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

  // فتح صفحة: شبكة بمهلة، وبعدها الكاش (أي مسار بيرجع index.html)
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        const res = await fetchWithTimeout(req);
        if (res && res.ok) { cache.put('./index.html', res.clone()); return res; }
        throw new Error('bad response');
      } catch {
        const hit = await cache.match('./index.html') || await cache.match(INDEX_URL);
        if (hit) return hit;
        return fetch(req);
      }
    })());
    return;
  }

  // ملفات التطبيق: كاش الأول
  const shell = shellFor(url.pathname);
  if (shell) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const hit = await cache.match(shell, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetchWithTimeout(req);
      if (res && res.ok) cache.put(shell, res.clone());
      return res;
    })());
    return;
  }

  // أي طلب تاني على نفس الأصل (ملف جديد مثلًا): شبكة بمهلة، وبعدها الكاش
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetchWithTimeout(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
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
