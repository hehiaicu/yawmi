// js/worship.js
// عبادتي: مواقيت الصلوات الخمس من Aladhan (method=5 = الهيئة المصرية العامة للمساحة)
// + كاش أسبوع في IndexedDB + حساب فلكي احتياطي على الجهاز لو مفيش نت. مفيش أي وقت ثابت أو تجريبي.
//
// الطريقة: المواقيت بتتحسب/بتتجاب بتوقيت المدينة المختارة، وبتتخزن نص "HH:MM" مع اسم المنطقة الزمنية،
// ووقت الصلاة المطلق بيتحسب من (اليوم + الوقت + المنطقة الزمنية) — عشان العد التنازلي يبقى صح.

import * as db from './db.js';
import { stableId, today, addDays, parseYMD } from './util.js';
import { save, saveMany } from './rows.js';
import { getPref, setPref } from './prefs.js';
import { computeTimes, zonedTimeToDate } from './prayer-calc.js';

const CACHE = 'prayer_cache';
const LOG = 'worship_logs';
export const METHOD = 5;
export { computeTimes, zonedTimeToDate };

export const PRAYERS = [
  { k: 'fajr', n: 'الفجر' },
  { k: 'dhuhr', n: 'الظهر' },
  { k: 'asr', n: 'العصر' },
  { k: 'maghrib', n: 'المغرب' },
  { k: 'isha', n: 'العشاء' },
];
export const prayerName = (k) => (PRAYERS.find((p) => p.k === k) || {}).n || k;

// ---------- الورد اليومي ----------
// نفس بيانات «عبادي»: صف واحد لكل (يوم + نوع) في worship_logs بنفس المعرّف الثابت.
// الهدف بيتحفظ في settings (بيتزامن) والافتراضي هنا.
export const WIRD = [
  { k: 'quran', n: 'ورد القرآن', unit: 'صفحة', unitPlural: 'صفحات', pref: 'wird_quran', namePref: 'wird_quran_name', def: 4 },
  { k: 'book', n: 'ورد الكتاب', unit: 'صفحة', unitPlural: 'صفحات', pref: 'wird_book', namePref: 'wird_book_name', def: 10 },
  { k: 'names', n: 'أسماء الله', unit: 'اسم', unitPlural: 'أسماء', pref: 'wird_names', namePref: 'wird_names_name', def: 10 },
];

// اسم الورد قابل للتعديل كمان (نفس فكرة الهدف): بيتحفظ في settings وبيتزامن، والافتراضي هو الاسم فوق.
export const WIRD_NAME_MAX = 40;

const cleanName = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, WIRD_NAME_MAX);

export async function wirdNames() {
  const out = {};
  for (const w of WIRD) {
    const s = cleanName(await getPref(w.namePref, null));
    out[w.k] = s || w.n;
  }
  return out;
}

export async function setWirdName(kind, value) {
  const w = WIRD.find((x) => x.k === kind);
  if (!w) throw new Error('نوع ورد غير معروف.');
  const s = cleanName(value);
  if (!s) throw new Error('الاسم مينفعش يكون فاضي.');
  return setPref(w.namePref, s);
}

export async function wirdTargets() {
  const out = {};
  for (const w of WIRD) {
    const v = await getPref(w.pref, null);
    const n = Number(v);
    out[w.k] = Number.isFinite(n) && n > 0 ? Math.min(1000, Math.trunc(n)) : w.def;
  }
  return out;
}

export async function setWirdTarget(kind, value) {
  const w = WIRD.find((x) => x.k === kind);
  if (!w) throw new Error('نوع ورد غير معروف.');
  const n = Math.trunc(Number(value) || 0);
  if (n < 1 || n > 1000) throw new Error('الهدف لازم يكون من ١ لـ١٠٠٠.');
  return setPref(w.pref, n);
}

// صفوف ورد اليوم: الهدف، المنجز، والنسبة
export async function wirdToday(day = today()) {
  const [targets, logs, names] = await Promise.all([wirdTargets(), dayLogs(day), wirdNames()]);
  return WIRD.map((w) => {
    const target = targets[w.k];
    const done = Math.max(0, Math.min(target, Number(logs[w.k]) || 0));
    return { k: w.k, n: names[w.k], unit: w.unit, unitPlural: w.unitPlural, target, done, pct: target ? Math.round((done / target) * 100) : 0, doneAll: done >= target };
  });
}

// تيك الورد: خلص = الهدف كامل، وإلغاء التيك = صفر
export async function setWird(kind, done, day = today()) {
  const targets = await wirdTargets();
  const target = targets[kind];
  if (!target) throw new Error('نوع ورد غير معروف.');
  return setLog(kind, done ? target : 0, day);
}

// ---------- سجل الورد ----------
// مدى العرض: أسبوع = آخر ٧ أيام (زي متابعة الصلوات)، شهر = الشهر الحالي، سنة = السنة الحالية.
const p2 = (n) => String(n).padStart(2, '0');

export function wirdRange(kind, ref = today()) {
  const p = parseYMD(ref);
  if (kind === 'month') {
    const last = new Date(Date.UTC(p.y, p.m, 0)).getUTCDate();
    return { kind: 'month', from: `${p.y}-${p2(p.m)}-01`, to: `${p.y}-${p2(p.m)}-${p2(last)}` };
  }
  if (kind === 'year') return { kind: 'year', from: `${p.y}-01-01`, to: `${p.y}-12-31` };
  return { kind: 'week', from: addDays(ref, -6), to: ref };
}

// حالة يوم ورد: done / part (جزئي النهارده) / open (النهارده ولسه) / miss / future
export function wirdState(value, target, day, t = today()) {
  if (day > t) return 'future';
  if (value >= target) return 'done';
  if (value > 0) return 'part';          // جزئي — سواء النهارده أو يوم فات
  if (day === t) return 'open';          // النهارده ولسه ما اتسجلش
  return 'miss';                         // يوم عدّى من غير أي تسجيل
}

// قيم الورد في مدى يومي: { days, values: Map('يوم|نوع' -> رقم), targets, names, first }
// first = أول يوم فيه أي تسجيل ورد — الأيام اللي قبله بتتعرض «مفيش سجل» مش «فوّت».
export async function wirdLog(from, to) {
  const [targets, names] = await Promise.all([wirdTargets(), wirdNames()]);
  const all = (await db.all(LOG)).filter((r) => !r.deleted && WIRD.some((x) => x.k === r.kind));
  const values = new Map();
  let first = '';
  for (const r of all) {
    if (!first || r.day < first) first = r.day;
    if (r.day >= from && r.day <= to) values.set(`${r.day}|${r.kind}`, Number(r.value) || 0);
  }
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return { from, to, days, targets, names, values, first };
}

// عدد الصلوات اللي اتسجلت في يوم من صفوف dayLogs
export const prayersDone = (logs) => PRAYERS.filter((p) => logs && logs[p.k]).length;

// ---------- حالة الصلاة: فرد / جماعة / فاتت ----------
// بتتخزن في عمود mode على نفس صف الصلاة في worship_logs (الافتراضي «فرد» للصفوف القديمة).
export const MODES = [
  { k: 'alone', n: 'فرد' },
  { k: 'jamaa', n: 'جماعة' },
  { k: 'missed', n: 'فاتت' },
];
export const modeName = (k) => (MODES.find((m) => m.k === k) || {}).n || '';
export const isMode = (k) => MODES.some((m) => m.k === k);
const modeOfRow = (r) => (isMode(r.mode) ? r.mode : (Number(r.value) > 0 ? 'alone' : null));

// حالات صلوات يوم: { asr: 'jamaa', ... } — الغياب معناه «مش متسجلة»
export async function dayModes(day = today()) {
  const all = await db.all(LOG);
  const out = {};
  for (const r of all) {
    if (r.deleted || r.day !== day) continue;
    if (!PRAYERS.some((p) => p.k === r.kind)) continue;
    const m = modeOfRow(r);
    if (m) out[r.kind] = m;
  }
  return out;
}

// mode = 'alone' | 'jamaa' | 'missed' | null (null = مسح التسجيل)
export async function setPrayer(kind, mode, day = today()) {
  if (!PRAYERS.some((p) => p.k === kind)) throw new Error('صلاة غير معروفة.');
  if (mode != null && !isMode(mode)) throw new Error('حالة غير معروفة.');
  const id = await idOfLog(day, kind);
  const prev = await db.get(LOG, id);
  if (mode == null) {
    if (!prev || prev.deleted) return null;
    return save(LOG, { ...prev, deleted: true, mode: modeOfRow(prev) || 'alone' }, prev);
  }
  const value = mode === 'missed' ? 0 : 1;
  if (prev && !prev.deleted && Number(prev.value) === value && (prev.mode || 'alone') === mode) return prev;
  return save(LOG, { ...(prev || {}), id, day, kind, value, mode, deleted: false }, prev && !prev.deleted ? prev : prev || null);
}

// جماعة في آخر ٧ أيام مقابل الـ٧ اللي قبلها
export async function jamaaStats(days = 7) {
  const t = today();
  const all = (await db.all(LOG)).filter((r) => !r.deleted && PRAYERS.some((p) => p.k === r.kind));
  const count = (from, to) => all.filter((r) => r.day >= from && r.day <= to && modeOfRow(r) === 'jamaa').length;
  const from = addDays(t, -(days - 1));
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  return { thisWeek: count(from, t), lastWeek: count(prevFrom, prevTo), max: days * PRAYERS.length, from, to: t };
}

// مدن مصرية بإحداثياتها (مفيش خدمة geocoding عشان مفيش أي اعتماد على شبكة وقت العرض)
export const CITIES = [
  { name: 'القاهرة', lat: 30.0444, lon: 31.2357 },
  { name: 'الجيزة', lat: 30.0131, lon: 31.2089 },
  { name: 'الإسكندرية', lat: 31.2001, lon: 29.9187 },
  { name: 'بورسعيد', lat: 31.2653, lon: 32.3019 },
  { name: 'السويس', lat: 29.9668, lon: 32.5498 },
  { name: 'دمياط', lat: 31.4165, lon: 31.8133 },
  { name: 'المنصورة', lat: 31.0409, lon: 31.3785 },
  { name: 'الزقازيق', lat: 30.5877, lon: 31.502 },
  { name: 'أبو كبير', lat: 30.7253, lon: 31.6703 },
  { name: 'بلبيس', lat: 30.4192, lon: 31.5731 },
  { name: 'منيا القمح', lat: 30.5194, lon: 31.3472 },
  { name: 'بنها', lat: 30.4667, lon: 31.1833 },
  { name: 'كفر الشيخ', lat: 31.1107, lon: 30.9388 },
  { name: 'طنطا', lat: 30.7865, lon: 31.0004 },
  { name: 'شبين الكوم', lat: 30.5503, lon: 31.009 },
  { name: 'دمنهور', lat: 31.0341, lon: 30.4682 },
  { name: 'الإسماعيلية', lat: 30.5965, lon: 32.2715 },
  { name: 'الفيوم', lat: 29.3084, lon: 30.8428 },
  { name: 'بني سويف', lat: 29.0661, lon: 31.0994 },
  { name: 'المنيا', lat: 28.1099, lon: 30.7503 },
  { name: 'أسيوط', lat: 27.1809, lon: 31.1837 },
  { name: 'سوهاج', lat: 26.5591, lon: 31.6957 },
  { name: 'قنا', lat: 26.1551, lon: 32.716 },
  { name: 'الأقصر', lat: 25.6872, lon: 32.6396 },
  { name: 'أسوان', lat: 24.0889, lon: 32.8998 },
  { name: 'الغردقة', lat: 27.2579, lon: 33.8116 },
  { name: 'مرسى مطروح', lat: 31.3543, lon: 27.2373 },
  { name: 'العريش', lat: 31.1316, lon: 33.7984 },
  { name: 'شرم الشيخ', lat: 27.9158, lon: 34.33 },
  { name: 'الخارجة', lat: 25.439, lon: 30.5586 },
  { name: '6 أكتوبر', lat: 29.9285, lon: 30.9188 },
  { name: 'العاشر من رمضان', lat: 30.2967, lon: 31.7467 },
];

// ---------- الموقع ----------
export async function getLocation() {
  const v = await getPref('worship_location', null);
  if (!v || typeof v !== 'object' || !Number.isFinite(v.lat) || !Number.isFinite(v.lon)) return null;
  return v;
}

export async function setLocation(loc) {
  if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) throw new Error('إحداثيات غير صحيحة.');
  const clean = {
    label: String(loc.label || '').slice(0, 60) || 'موقعي',
    lat: Number(loc.lat),
    lon: Number(loc.lon),
    tz: String(loc.tz || 'Africa/Cairo'),
    kind: loc.kind === 'gps' ? 'gps' : 'city',
  };
  clean.key = `${clean.lat.toFixed(3)}_${clean.lon.toFixed(3)}`;
  await setPref('worship_location', clean);
  cache.clear();
  return clean;
}

export function cityLocation(city) {
  return { label: city.name, lat: city.lat, lon: city.lon, tz: 'Africa/Cairo', kind: 'city', key: `${city.lat.toFixed(3)}_${city.lon.toFixed(3)}` };
}

export function geolocate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('المتصفح ده مابيدعمش تحديد الموقع. اختار مدينتك من القايمة.')); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        label: 'موقعي',
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Cairo',
        kind: 'gps',
      }),
      (err) => reject(new Error(err && err.code === 1
        ? 'رفضت إذن الموقع. اسمح للموقع من إعدادات المتصفح، أو اختار مدينتك من القايمة.'
        : 'ماعرفتش أجيب موقعك. اختار مدينتك من القايمة.')),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 },
    );
  });
}

// ---------- الكاش ----------
const cache = new Map(); // day -> row (في الذاكرة، عشان الإشعارات تقرا من غير شبكة)
const CACHE_DAYS_BACK = 7;

async function putCache(rows) {
  if (!rows.length) return;
  await db.tx([CACHE], 'readwrite', (s) => { for (const r of rows) s[CACHE].put(r); });
  for (const r of rows) cache.set(r.day, r);
}

function parseTimings(t) {
  const clean = (v) => String(v || '').split(' ')[0];
  return {
    fajr: clean(t.Fajr), sunrise: clean(t.Sunrise), dhuhr: clean(t.Dhuhr),
    asr: clean(t.Asr), maghrib: clean(t.Maghrib), isha: clean(t.Isha),
  };
}

async function fetchMonth(year, month, loc) {
  const url = `https://api.aladhan.com/v1/calendar/${year}/${month}?latitude=${encodeURIComponent(loc.lat)}&longitude=${encodeURIComponent(loc.lon)}&method=${METHOD}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    if (!j || !Array.isArray(j.data) || !j.data.length) throw new Error('رد غير متوقع من الخدمة');
    const now = new Date().toISOString();
    const rows = [];
    for (const row of j.data) {
      const g = row && row.date && row.date.gregorian && row.date.gregorian.date; // DD-MM-YYYY
      const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(g || '');
      if (!m) continue;
      const day = `${m[3]}-${m[2]}-${m[1]}`;
      rows.push({
        day, city_key: loc.key, method: METHOD, lat: loc.lat, lon: loc.lon, tz: loc.tz,
        times: parseTimings(row.timings || {}), source: 'api', fetched_at: now,
      });
    }
    if (!rows.length) throw new Error('مفيش مواقيت في الرد');
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

const STALE_MS = 7 * 86400e3;

// بيتأكد إن أيام محددة موجودة في الكاش (وبيحدّثها لو أقدم من أسبوع أو المدينة اتغيرت)
export async function ensureDays(days) {
  const loc = await getLocation();
  if (!loc) return { loc: null, rows: new Map() };
  const all = await db.all(CACHE);
  const map = new Map();
  const staleKeys = [];
  for (const r of all) {
    if (r.city_key !== loc.key) { staleKeys.push(r.day); continue; }
    map.set(r.day, r);
  }
  for (const [d, r] of map) cache.set(d, r);
  const now = Date.now();
  const need = days.filter((d) => {
    const r = map.get(d);
    if (!r) return true;
    const t = Date.parse(r.fetched_at || '');
    return !Number.isFinite(t) || now - t > STALE_MS;
  });
  const months = [...new Set(need.map((d) => d.slice(0, 7)))];
  for (const ym of months) {
    const [y, m] = ym.split('-').map(Number);
    let rows = null;
    try {
      rows = await fetchMonth(y, m, loc);
    } catch {
      rows = [];
      for (const d of need.filter((x) => x.startsWith(ym))) {
        const times = computeTimes(d, loc.lat, loc.lon, loc.tz);
        if (times) {
          rows.push({
            day: d, city_key: loc.key, method: METHOD, lat: loc.lat, lon: loc.lon, tz: loc.tz,
            times, source: 'calc', fetched_at: new Date().toISOString(),
          });
        }
      }
    }
    if (rows.length) await putCache(rows);
    for (const r of rows) map.set(r.day, r);
  }
  // تنضيف: أيام أقدم من أسبوع، وأيام مدينة تانية
  const cutoff = addDays(today(), -CACHE_DAYS_BACK);
  const dead = all.filter((r) => r.day < cutoff || r.city_key !== loc.key).map((r) => r.day);
  if (dead.length) await db.tx([CACHE], 'readwrite', (s) => { for (const d of dead) s[CACHE].delete(d); });
  return { loc, rows: map };
}

// ---------- حالة اليوم ----------
export const DEFAULT_ALERTS = { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true };

export async function getAlerts() {
  const v = await getPref('prayer_alerts', null);
  return { ...DEFAULT_ALERTS, ...(v && typeof v === 'object' ? v : {}) };
}

export async function setAlerts(v) {
  return setPref('prayer_alerts', { ...DEFAULT_ALERTS, ...v });
}

export async function toggleAlert(kind, on) {
  const a = await getAlerts();
  a[kind] = !!on;
  await setAlerts(a);
  return a;
}

export async function status() {
  const t = today();
  const tomorrow = addDays(t, 1);
  const { loc, rows } = await ensureDays([addDays(t, -1), t, tomorrow]);
  if (!loc) return { loc: null, alerts: await getAlerts(), logs: {}, modes: {}, week: await weekMatrix(), jamaa: await jamaaStats(), times: null };
  const todayRow = rows.get(t) || null;
  const tomorrowRow = rows.get(tomorrow) || null;
  const times = todayRow ? todayRow.times : null;
  const alerts = await getAlerts();
  const logs = await dayLogs(t);
  let next = null;
  const now = Date.now();
  const push = (day, timesObj) => {
    if (!timesObj) return;
    for (const p of PRAYERS) {
      const hhmm = timesObj[p.k];
      if (!hhmm) continue;
      const at = zonedTimeToDate(day, hhmm, loc.tz);
      if (at && at.getTime() > now) { next = { kind: p.k, name: p.n, at, day, time: hhmm }; return; }
    }
  };
  push(t, times);
  if (!next) push(tomorrow, tomorrowRow ? tomorrowRow.times : null);
  return {
    loc, times, source: todayRow ? todayRow.source : null, fetched_at: todayRow ? todayRow.fetched_at : null,
    tomorrowTimes: tomorrowRow ? tomorrowRow.times : null, next, alerts, logs,
    modes: await dayModes(t), week: await weekMatrix(), jamaa: await jamaaStats(),
  };
}

// ---------- متابعة الأداء ----------
const idOfLog = (day, kind) => stableId(`worship:${day}:${kind}`);

export async function dayLogs(day) {
  const all = await db.all(LOG);
  const out = {};
  for (const r of all) if (!r.deleted && r.day === day) out[r.kind] = r.value;
  return out;
}

export async function setLog(kind, value, day = today()) {
  const id = await idOfLog(day, kind);
  const prev = await db.get(LOG, id);
  const v = Math.max(0, Math.min(1000, Math.trunc(Number(value) || 0)));
  if (prev && !prev.deleted && prev.value === v) return prev;
  return save(LOG, { ...(prev || {}), id, day, kind, value: v, deleted: false }, prev && !prev.deleted ? prev : prev || null);
}

export async function toggleLog(kind, day = today()) {
  const logs = await dayLogs(day);
  const next = logs[kind] ? 0 : 1;
  await setLog(kind, next, day);
  return next;
}

// آخر ٧ أيام: كل يوم فيه الخمس صلوات
export async function weekMatrix(days = 7) {
  const t = today();
  const all = (await db.all(LOG)).filter((r) => !r.deleted);
  const byDay = new Map();
  for (const r of all) {
    if (!byDay.has(r.day)) byDay.set(r.day, {});
    byDay.get(r.day)[r.kind] = r;
  }
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(t, -i);
    const logs = byDay.get(d) || {};
    const cells = PRAYERS.map((p) => {
      const mode = logs[p.k] ? modeOfRow(logs[p.k]) : null;
      return { k: p.k, n: p.n, on: mode === 'alone' || mode === 'jamaa', mode };
    });
    out.push({
      day: d, cells,
      count: cells.filter((c) => c.on).length,
      jamaa: cells.filter((c) => c.mode === 'jamaa').length,
    });
  }
  return out;
}

// ---------- مصدر الإشعارات ----------
// بيقرا من الكاش بس (مفيش شبكة في الخلفية)
export async function alertList() {
  const loc = await getLocation();
  if (!loc) return [];
  const alerts = await getAlerts();
  const out = [];
  for (const [day, row] of cache) {
    if (row.city_key !== loc.key) continue;
    for (const p of PRAYERS) {
      if (!alerts[p.k]) continue;
      const hhmm = row.times && row.times[p.k];
      if (!hhmm) continue;
      const at = zonedTimeToDate(day, hhmm, loc.tz);
      if (!at) continue;
      out.push({
        key: `prayer:${day}:${p.k}`,
        title: `حان وقت صلاة ${p.n}`,
        body: `${hhmm} — ${loc.label}`,
        at: at.getTime(),
        url: './#worship',
      });
    }
  }
  return out;
}

export async function refresh(force = false) {
  if (force) {
    const loc = await getLocation();
    if (!loc) return null;
    const t = today();
    const rows = [];
    for (const ym of [t.slice(0, 7), addDays(t, 31).slice(0, 7)]) {
      const [y, m] = ym.split('-').map(Number);
      try {
        const got = await fetchMonth(y, m, loc);
        rows.push(...got);
      } catch {
        for (const d of [t, addDays(t, 1)]) {
          const times = computeTimes(d, loc.lat, loc.lon, loc.tz);
          if (times) rows.push({ day: d, city_key: loc.key, method: METHOD, lat: loc.lat, lon: loc.lon, tz: loc.tz, times, source: 'calc', fetched_at: new Date().toISOString() });
        }
      }
    }
    if (rows.length) await putCache(rows);
  }
  return status();
}

// وقت بصيغة واضحة: أرقام لاتينية + ص/م (الفرق بين ٥ و٠ في الأرقام العربية مش واضح على الشاشة)
export function fmtTime(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
  if (!m) return '';
  const h = +m[1];
  const mi = +m[2];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mi).padStart(2, '0')} ${h >= 12 ? 'م' : 'ص'}`;
}

// ---------- تذكيرات الورد (السيرفر بيبعتها) ----------
// نفس المواعيد اللي متعوّد عليها: القرآن ١٠ص و٧م، الكتاب ١م، أسماء الله ١٠:٣٠م.
// بتتخزن في settings (wird_reminders) والمُرسل على السيرفر بيقراها ويبعت.
// شغالة افتراضيًا، ومتأخرة ١٠ دقايق عن مواعيد Instinct (١٠:٠٠ / ١٩:٠٠ / ١٣:٠٠ / ٢٢:٣٠)
// عشان الإشعارين مايجوش في نفس الدقيقة. المواعيد قابلة للتعديل من الإعدادات.
export const DEFAULT_WIRD_REMINDERS = [
  { kind: 'quran', at: '10:10', on: true },
  { kind: 'quran', at: '19:10', on: true },
  { kind: 'book', at: '13:10', on: true },
  { kind: 'names', at: '22:40', on: true },
];

const isHHMM = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));

export function cleanWirdReminders(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || !WIRD.some((w) => w.k === x.kind) || !isHHMM(x.at)) continue;
    out.push({ kind: x.kind, at: x.at, on: !!x.on });
  }
  return out;
}

export const wirdLabel = (kind) => (WIRD.find((w) => w.k === kind) || {}).n || kind;

export async function getWirdReminders() {
  const clean = cleanWirdReminders(await getPref('wird_reminders', null));
  return clean.length ? clean : DEFAULT_WIRD_REMINDERS.map((x) => ({ ...x }));
}

export async function setWirdReminders(list) {
  const clean = cleanWirdReminders(list);
  if (!clean.length) throw new Error('لازم يبقى فيه موعد ورد واحد على الأقل.');
  await setPref('wird_reminders', clean);
  return clean;
}

// أول مرة: نكتب المواعيد الافتراضية عشان السيرفر يلاقيها (من غير ما نغيّر اللي اتظبط)
export async function ensureWirdReminders() {
  const clean = cleanWirdReminders(await getPref('wird_reminders', null));
  if (clean.length) return clean;
  return setWirdReminders(DEFAULT_WIRD_REMINDERS);
}

// ---------- التنبيه قبل الأذان ----------
export const DEFAULT_PRAYER_LEAD = 1;

export async function getPrayerLead() {
  const raw = await getPref('prayer_lead_min', null);
  if (raw === null || raw === undefined || raw === '') return DEFAULT_PRAYER_LEAD;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 30 ? Math.trunc(n) : DEFAULT_PRAYER_LEAD;
}

export async function setPrayerLead(min) {
  const n = Math.trunc(Number(min));
  if (!Number.isFinite(n) || n < 0 || n > 30) throw new Error('التنبيه قبل الأذان من ٠ لـ٣٠ دقيقة.');
  return setPref('prayer_lead_min', n);
}
