// js/notify.js
// طبقة إشعارات المتصفح.
//
// الحقيقة اللي لازم تظهر للمستخدم في الشاشة: إشعارات المتصفح المجدولة من صفحة مفتوحة
// مش مضمونة. لو التطبيق مقفول أو النظام قتل التاب، مفيش حاجة هتتفتح لوحدها.
// اللي مضمون: التطبيق بيقارن المواعيد بساعته كل ما يفتح، وبيوري «فات موعده» على اللي فات.
//
// Web Push (يوصّل الإشعار والتطبيق مقفول) لسه مش متبني — مكانه واضح تحت في PUSH_READY.

import * as db from './db.js';

const SOURCES = new Map(); // name -> async () => [{key, title, body, at, url}]
const FIRED_MEM = new Set();
let firedLoaded = null;
let tickTimer = null;
let soonTimer = null;
const LATE_MS = 3 * 60e3; // بنعرض إشعار متأخر لحد ٣ دقايق بس، بعد كده الشاشة هي اللي بتوري «فات موعده»

export function registerSource(name, fn) { SOURCES.set(name, fn); }
export function unregisterSource(name) { SOURCES.delete(name); }

// ---------- الإذن ----------
export function supported() {
  return typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator;
}

export function permission() {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission; // granted | denied | default
}

export async function requestPermission() {
  if (!supported()) throw new Error('المتصفح ده مابيدعمش الإشعارات. جرّب Chrome على أندرويد أو على الكمبيوتر.');
  const p = await Notification.requestPermission();
  return p;
}

export function permissionText(p) {
  return {
    granted: 'الإشعارات مسموحة',
    denied: 'الإشعارات مرفوضة من إعدادات المتصفح',
    default: 'لسه ماأذنتش بالإشعارات',
    unsupported: 'المتصفح ده مابيدعمش الإشعارات',
  }[p] || p;
}

// ---------- العرض ----------
async function fire(title, body, tag, url) {
  if (permission() !== 'granted') return false;
  const opts = {
    body: body || '',
    tag: tag || undefined,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    lang: 'ar',
    dir: 'rtl',
    data: { url: url || './#reminders' },
  };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(title, opts);
      return true;
    }
  } catch (e) { console.warn('showNotification', e); }
  try {
    new Notification(title, opts); // مش شغال على أندرويد، شغال على الكمبيوتر
    return true;
  } catch (e) { console.warn('Notification', e); return false; }
}

export async function testNotification() {
  return fire('يومي', 'الإشعارات شغالة على الجهاز ده ✓', 'yawmi-test', './#settings');
}

// ---------- منع التكرار ----------
async function loadFired() {
  if (firedLoaded) return firedLoaded;
  firedLoaded = (async () => {
    const keys = (await db.metaGet('notified_keys')) || [];
    for (const k of keys) FIRED_MEM.add(k);
  })();
  return firedLoaded;
}

async function markFired(key) {
  FIRED_MEM.add(key);
  const keys = [...FIRED_MEM].slice(-300);
  await db.metaSet('notified_keys', keys);
}

// ---------- الجدولة ----------
async function collect() {
  const out = [];
  for (const [, fn] of SOURCES) {
    try {
      const list = await fn();
      if (Array.isArray(list)) out.push(...list);
    } catch (e) { console.warn('notify source', e); }
  }
  return out.filter((a) => a && Number.isFinite(a.at));
}

async function tick() {
  await loadFired();
  if (permission() !== 'granted') return;
  const now = Date.now();
  const list = await collect();
  for (const a of list) {
    const key = a.key || `${a.title}@${a.at}`;
    if (FIRED_MEM.has(key)) continue;
    if (a.at > now) continue;
    if (now - a.at > LATE_MS) { continue; } // فات بكتير: الشاشة بتوريه، مفيش داعي لصوت مفاجئ
    const ok = await fire(a.title, a.body, key, a.url);
    if (ok) await markFired(key);
  }
  scheduleSoon(list);
}

function scheduleSoon(list) {
  clearTimeout(soonTimer);
  const now = Date.now();
  const next = list.map((a) => a.at).filter((t) => t > now && t - now < 30 * 60e3).sort((x, y) => x - y)[0];
  if (!next) return;
  soonTimer = setTimeout(() => { tick(); }, Math.max(1000, next - now + 500));
}

export function start() {
  stop();
  loadFired();
  tick();
  tickTimer = setInterval(tick, 20e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
}

export function stop() {
  clearInterval(tickTimer);
  clearTimeout(soonTimer);
  tickTimer = null;
  soonTimer = null;
}

export async function reschedule() {
  await tick();
}

// ---------- Web Push: مكانه، لسه مش متبني ----------
// عشان الإشعار يوصل والتطبيق مقفول خالص، محتاجين ٤ حاجات (كلها موجودة في الـschema إلا الدالة):
//   1) مفتاح VAPID عام يتحط هنا، والخاص يتحفظ في Supabase كـsecret (مش في الواجهة أبدًا).
//   2) subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
//      ويتحفظ في جدول push_subscriptions (endpoint / p256dh / auth) — الجدول موجود ومتزامن بالفعل.
//   3) Edge Function في Supabase بتشتغل كل دقيقة (cron): تقرا reminders المستحقة، تكتب في reminder_sends
//      (الـunique بيمنع التكرار)، وتبعت push لكل اشتراك.
//   4) sw.js فيه listener للحدث 'push' جاهز — بيوري الإشعار ويحدّثه لو التطبيق مفتوح.
// لما التلاتة دول يتعملوا: بدّل PUSH_READY لـtrue واملا enablePush تحت.
export const PUSH_READY = false;

export async function enablePush() {
  throw new Error('Web Push لسه مش متبني في النسخة دي — الإشعارات شغالة والتطبيق مفتوح بس.');
}
