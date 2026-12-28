// js/app.js
// تشغيل التطبيق: التخزين، الـservice worker، التنقل، شريط حالة المزامنة، الإشعارات، والنسخة الأسبوعية.

import * as db from './db.js';
import * as auth from './auth.js';
import * as sync from './sync.js';
import * as backup from './backup.js';
import * as goals from './goals.js';
import * as reminders from './reminders.js';
import * as worship from './worship.js';
import * as recurring from './recurring.js';
import * as notify from './notify.js';
import * as push from './push.js';
import { mountHome } from './views/home-view.js';
import { mountTasks } from './views/tasks-view.js';
import { mountGoals } from './views/goals-view.js';
import { mountPlan } from './views/plan-view.js';
import { mountMoney } from './views/money-view.js';
import { mountReminders } from './views/reminders-view.js';
import { mountWorship } from './views/worship-view.js';
import { mountSettings } from './views/settings-view.js';
import { mountWasted } from './views/wasted-view.js';
import { el, arNum, today, isoMs } from './util.js';
import { toast } from './ui.js';

const ROUTES = {
  home: mountHome, tasks: mountTasks, goals: mountGoals, plan: mountPlan,
  money: mountMoney, reminders: mountReminders, worship: mountWorship, settings: mountSettings,
  wasted: mountWasted,
};
const TAB_OF = { home: 'home', tasks: 'tasks', goals: 'goals', plan: 'goals', money: 'money', worship: 'worship', wasted: 'home' };

let unmount = null;

function route() {
  const raw = location.hash.replace(/^#/, '');
  const [name, arg] = raw.split('/');
  const r = ROUTES[name] ? name : 'home';
  if (unmount) { try { unmount(); } catch (e) { console.error(e); } unmount = null; }
  const view = document.getElementById('view');
  view.dataset.route = r;
  try {
    unmount = ROUTES[r](view, arg) || null;
  } catch (e) {
    console.error(e);
    view.replaceChildren(el('div', { class: 'empty' }, el('p', { class: 'empty-title', text: 'حصل خطأ في فتح الشاشة' }), el('p', { text: String(e && e.message ? e.message : e) })));
  }
  const tab = TAB_OF[r] || null;
  for (const b of document.querySelectorAll('.tabs [data-route]')) {
    const on = b.dataset.route === tab;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  // كل تنقّل بين الشاشات = فرصة نسحب آخر تعديلات الأجهزة التانية (المزامنة نفسها بتجمّع الطلبات)
  if (typeof sync.schedule === 'function') sync.schedule(800);
}

// ---------- شريط المزامنة ----------
const PILL = {
  idle: ['', '…'],
  syncing: ['busy', 'بيتزامن…'],
  ok: ['ok', 'متزامن'],
  offline: ['warn', 'أوفلاين'],
  error: ['warn', 'مشكلة مزامنة'],
  nologin: ['muted', 'مش متزامن'],
  noconfig: ['muted', 'على الجهاز بس'],
  blocked: ['warn', 'المزامنة واقفة'],
};

function drawSyncUI(s) {
  const pill = document.getElementById('syncPill');
  const [cls, txt] = PILL[s.status] || ['', s.status];
  pill.className = 'pill ' + cls;
  pill.textContent = txt + (s.pending && s.status !== 'ok' ? ` · ${arNum(s.pending)}` : '');
  pill.title = s.error || txt;

  const banner = document.getElementById('banner');
  const show = ['error', 'blocked', 'nologin', 'offline'].includes(s.status) && s.error;
  if (!show || (s.status === 'offline' && !s.pending)) { banner.hidden = true; banner.replaceChildren(); return; }
  banner.hidden = false;
  banner.className = 'banner ' + (s.status === 'nologin' ? 'info' : 'warn');
  const btns = [];
  if (s.status === 'error') btns.push(el('button', { type: 'button', class: 'chip', text: 'حاول تاني', onclick: () => sync.syncNow() }));
  if (s.status === 'nologin' || s.status === 'blocked') btns.push(el('button', { type: 'button', class: 'chip', text: 'الإعدادات', onclick: () => { location.hash = '#settings'; } }));
  banner.replaceChildren(el('span', { text: s.error }), ...btns);
}

// ---------- service worker ----------
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    // بنعيد التحميل بس لما المستخدم يدوس «حدّث» — مش أول مرة الـworker يتثبت، ومش في نص كتابة
    let wantReload = false;
    const offer = (w) => toast('فيه نسخة جديدة من التطبيق', {
      action: 'حدّث', ms: 15000,
      onAction: () => { wantReload = true; w.postMessage('SKIP_WAITING'); },
    });
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (!ev.data) return;
      if (ev.data.type === 'navigate' && ev.data.url) location.hash = String(ev.data.url).replace(/^\.?\/?/, '');
      if (ev.data.type === 'push-resubscribe') push.refreshRow().catch((e) => console.warn('push resubscribe', e));
    });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (wantReload && !reloaded) { reloaded = true; location.reload(); }
    });
  } catch (e) {
    console.warn('SW', e);
  }
}

// ---------- الإشعارات ----------
function wireNotifications() {
  notify.registerSource('reminders', async () => {
    const list = await reminders.allReminders();
    return list.filter((r) => !r.completed_at && Number.isFinite(isoMs(r.remind_at))).map((r) => ({
      key: `reminder:${r.id}:${r.remind_at}`,
      title: r.title,
      body: reminders.fmtWhen(r.remind_at),
      at: isoMs(r.remind_at),
      url: './#reminders',
    }));
  });
  notify.registerSource('prayers', () => worship.alertList());
  notify.start();
}

// مواقيت الصلاة لازم تكون في الكاش عشان تنبيهات الصلاة تشتغل من غير شبكة
async function warmPrayerCache() {
  try {
    const loc = await worship.getLocation();
    if (!loc) return;
    await worship.ensureDays([today(), addDaysSafe(today(), 1)]);
  } catch (e) { console.warn('prayer cache', e); }
}

function addDaysSafe(day, n) {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// يوم جديد وإحنا فاتحين: مهام خطة الأهداف بتتولد لليوم الجديد
function watchDayChange() {
  let current = today();
  setInterval(() => {
    const t = today();
    if (t === current) return;
    current = t;
    goals.syncTodayTasks().catch((e) => console.warn('goal tasks', e));
    recurring.postDue().catch((e) => console.warn('recurring', e));
    warmPrayerCache();
    if (['home', 'tasks', 'goals', 'plan', 'money', 'worship', 'reminders'].includes(location.hash.replace(/^#/, '').split('/')[0] || 'home')) route();
  }, 60e3);
}

async function start() {
  try {
    await db.openDB();
  } catch (e) {
    document.getElementById('view').replaceChildren(el('div', { class: 'empty' },
      el('p', { class: 'empty-title', text: 'التخزين على الجهاز مش شغال' }),
      el('p', { text: (e && e.message) || 'المتصفح مانع IndexedDB (ممكن وضع التصفح الخفي). افتح التطبيق في نافذة عادية.' })));
    return;
  }
  // نطلب من المتصفح مايمسحش البيانات لو المساحة قلت
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  await auth.loadSession();
  window.addEventListener('hashchange', route);
  route();

  sync.onState(drawSyncUI);
  document.getElementById('syncPill').addEventListener('click', () => { location.hash = '#settings'; });
  auth.onAuth(() => sync.syncNow());
  sync.initSync();
  registerSW();

  wireNotifications();
  goals.syncTodayTasks().catch((e) => console.warn('goal tasks', e));
  // المصروف المتكرر: تسجيل الحركة اللي استحقت ولسه ماتسجلتش
  recurring.postDue().catch((e) => console.warn('recurring', e));
  warmPrayerCache();
  watchDayChange();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    goals.syncTodayTasks().catch(() => {});
    recurring.postDue().catch(() => {});
    notify.reschedule();
  });

  // النسخة الأسبوعية بعد ما التطبيق يفتح بشوية عشان مايبطّأش الفتح
  setTimeout(() => {
    backup.weeklySnapshotIfDue().catch((e) => toast('النسخة المحلية الأسبوعية فشلت: ' + e.message, { kind: 'warn' }));
  }, 4000);
}

start();
