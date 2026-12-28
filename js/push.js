// js/push.js
// إشعارات الوصول (Web Push): الاشتراك على الجهاز، حفظه في push_subscriptions، وإشعار تجريبي مجدول.
//
// الفكرة: الجهاز بيعمل اشتراك Push، والاشتراك بيتحفظ في جدول push_subscriptions (بيتزامن زي باقي الجداول).
// مُرسل على السيرفر (Edge Function + cron كل دقيقة) هو اللي بيقرا المستحق ويبعت — فالإشعار بيوصل
// والتطبيق مقفول. المفتاح الخاص (VAPID) على السيرفر بس؛ التطبيق بياخد المفتاح العام من نفس الدالة.

import { CONFIG, baseUrl, configReady } from './config.js';
import * as db from './db.js';
import * as auth from './auth.js';
import { stableId } from './util.js';
import { save } from './rows.js';
import { schedule as scheduleSync } from './sync.js';

const T = 'push_subscriptions';
export const FN = '/functions/v1/yawmi-push';

export function supported() {
  return typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window;
}

function b64ToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// الـservice worker لازم يكون متسجل ومسيطر قبل أي اشتراك. بنستنى «ready» بس بحد أقصى،
// عشان الشاشة ماتعلّقش لو التطبيق لسه بيتثبت أو المتصفح رافض.
async function registration() {
  if (!('serviceWorker' in navigator)) throw new Error('المتصفح ده مابيدعمش service worker.');
  const reg = await navigator.serviceWorker.getRegistration();
  if (reg) return reg;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('الـservice worker لسه ماشتغلش. اقفل التطبيق وافتحه تاني وجرّب.')), 5000)),
  ]);
}

// المفتاح العام لـVAPID. بيتولد على السيرفر أول مرة، وبيتخزن على الجهاز عشان مايتطلبش كل مرة.
export async function vapidKey(force = false) {
  if (!force) {
    const cached = await db.metaGet('vapid_public');
    if (cached) return cached;
  }
  if (!configReady()) throw new Error('بيانات Supabase مش متظبطة في js/config.js — إشعارات الوصول محتاجة السحابة.');
  const res = await fetch(baseUrl() + FN + '?op=key', {
    headers: { apikey: CONFIG.SUPABASE_ANON_KEY },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error('مش قادر أجيب مفتاح الإشعارات من السيرفر (' + res.status + '). اتأكد إن الدالة اتنشرت.');
  const j = await res.json();
  if (!j || !j.key) throw new Error('السيرفر مارجّعش مفتاح الإشعارات.');
  await db.metaSet('vapid_public', j.key);
  return j.key;
}

export async function currentSubscription() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

export async function status() {
  const out = {
    supported: supported(),
    permission: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
    subscribed: false,
    loggedIn: !!auth.currentUser(),
    config: configReady(),
  };
  if (out.supported) {
    try { out.subscribed = !!(await currentSubscription()); } catch (e) { console.warn('push sub', e); }
  }
  return out;
}

async function storeRow(sub) {
  const id = await stableId(`push:${sub.endpoint}`);
  const prev = await db.get(T, id);
  const keys = sub.toJSON().keys;
  const row = await save(T, {
    ...(prev || {}),
    id,
    endpoint: sub.endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
    user_agent: String(navigator.userAgent || '').slice(0, 300),
    deleted: false,
  }, prev || null);
  scheduleSync(300);
  return row;
}

export async function enable() {
  const st = await status();
  if (!st.supported) throw new Error('المتصفح ده مابيدعمش إشعارات الوصول. جرّب Chrome على أندرويد أو على الكمبيوتر.');
  if (!st.config) throw new Error('بيانات Supabase مش متظبطة — الإشعارات والتطبيق مقفول محتاجة السحابة.');
  if (!st.loggedIn) throw new Error('سجل دخول الأول: الاشتراك لازم يتحفظ على حسابك عشان السيرفر يبعته.');
  const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (p !== 'granted') {
    throw new Error(p === 'denied'
      ? 'الإشعارات مرفوضة من إعدادات المتصفح. اسمحها للموقع وبعدين جرّب تاني.'
      : 'ماأذنتش بالإشعارات.');
  }
  const key = await vapidKey();
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    // لو المفتاح اللي على السيرفر اتغير، الاشتراك القديم مش صالح
    const cur = sub.options && sub.options.applicationServerKey ? bufToB64(sub.options.applicationServerKey) : null;
    if (cur && cur !== key) { try { await sub.unsubscribe(); } catch (e) { console.warn(e); } sub = null; }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  await storeRow(sub);
  return sub;
}

export async function disable() {
  const sub = await currentSubscription();
  if (!sub) return true;
  const id = await stableId(`push:${sub.endpoint}`);
  const prev = await db.get(T, id);
  try { await sub.unsubscribe(); } catch (e) { console.warn('unsubscribe', e); }
  if (prev && !prev.deleted) { await save(T, { ...prev, deleted: true }, prev); scheduleSync(300); }
  return true;
}

// الإشعار التجريبي بيتحجز في push_queue على السيرفر، والمُرسل بيبعته بعد المدة دي —
// عشان تقدر تقفل التطبيق قبل ما يوصل، وده اللي بيثبت إنه بيوصل والتطبيق مقفول.
export async function test(delaySec = 60) {
  if (!auth.currentUser()) throw new Error('سجل دخول الأول عشان الإشعار التجريبي يتبعت من السيرفر.');
  const token = await auth.accessToken();
  if (!token) throw new Error('الجلسة انتهت — سجل دخول تاني.');
  const fireAt = new Date(Date.now() + Math.max(15, delaySec) * 1000).toISOString();
  const res = await fetch(baseUrl() + '/rest/v1/push_queue', {
    method: 'POST',
    headers: {
      apikey: CONFIG.SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify([{
      title: 'يومي',
      body: 'إشعار تجريبي — لو وصلك والتطبيق مقفول يبقى كل حاجة شغالة ✓',
      url: './#settings',
      fire_at: fireAt,
    }]),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error('السيرفر رفض طلب الإشعار التجريبي (' + res.status + ')' + (t ? ': ' + t.slice(0, 160) : ''));
  }
  return fireAt;
}

// لو المتصفح بدّل الاشتراك لوحده (pushsubscriptionchange) — نحدّث الصف
export async function refreshRow() {
  const sub = await currentSubscription();
  return sub ? storeRow(sub) : null;
}

export function statusText(st) {
  if (!st.supported) return 'المتصفح ده مابيدعمش إشعارات الوصول.';
  if (st.permission === 'denied') return 'الإشعارات مرفوضة من إعدادات المتصفح.';
  if (!st.config) return 'السحابة مش متظبطة، فمفيش مُرسل يبعت الإشعار.';
  if (!st.loggedIn) return 'محتاج تسجل دخول عشان الإشعارات تشتغل.';
  if (st.subscribed) return 'الجهاز ده مشترك: التذكيرات بتوصل والتطبيق مقفول.';
  if (st.permission === 'granted') return 'الإذن ممنوح، بس الجهاز لسه مشتركش — دوس «شغّل إشعارات الوصول».';
  return 'لسه ماشغّلتش إشعارات الوصول على الجهاز ده.';
}
