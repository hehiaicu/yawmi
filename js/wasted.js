// js/wasted.js
// الوقت الضايع: رقم يومي واحد بالدقايق (من شاشة وقت الشاشة في الأندرويد / Digital Wellbeing).
//  - مفيش مؤقّت ولا إدخال سريع: المستخدم بيسجّل رقم النهاردة مرة واحدة ويعدّله وقت ما يحب.
//  - الرقم بيتخزن في جدول wasted_logs المتزامن (نفس النمط): صف واحد للرقم الكلي بوسم «social»،
//    أو صف لكل تطبيق لو المستخدم قسّمه، والباقي بيتحسب «تاني». مجموع صفوف اليوم = رقم اليوم.
//  - كل يوم ليه صفوفه؛ التعديل بيستبدل صفوف اليوم بس (الباقي القديم بيتشال بـdeleted ويفضل في التاريخ).

import * as db from './db.js';
import { saveMany } from './rows.js';
import { uuid, today, addDays, parseYMD, arNum } from './util.js';

const T = 'wasted_logs';
export const MAX_MIN = 1440;

// التطبيقات اللي بنقسّم عليها (اختياري)
export const APPS = [
  { k: 'facebook', n: 'فيسبوك' },
  { k: 'youtube', n: 'يوتيوب' },
  { k: 'tiktok', n: 'تيك توك' },
];

// وسم الصف اللي شايل رقم اليوم الكلي من غير تقسيم
export const TOTAL_TAG = 'social';
const REST_TAG = 'other';

const NAMES = { facebook: 'فيسبوك', youtube: 'يوتيوب', tiktok: 'تيك توك', browse: 'تصفح', other: 'تاني', social: 'السوشيال' };
export const tagName = (k) => NAMES[k] || 'تاني';
export const isApp = (k) => APPS.some((a) => a.k === k);

// ---------- صياغة المدة ----------
export function fmtMin(m) {
  const n = Math.max(0, Math.round(Number(m) || 0));
  const h = Math.floor(n / 60);
  const mi = n % 60;
  if (h > 0) return mi ? `${arNum(h)} س ${arNum(mi)} د` : `${arNum(h)} س`;
  return `${arNum(mi)} د`;
}

// بيقرا «٤٠» أو «40» أو «٢:٤٠» أو «2:40» — بيرجع دقايق أو NaN
export function parseMinutes(v) {
  const s = String(v == null ? '' : v).trim()
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
  if (!s) return NaN;
  const m = s.match(/^(\d{1,2})\s*[:٫.,]\s*(\d{1,2})$/);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (mi > 59) return NaN;
    return h * 60 + mi;
  }
  if (!/^\d{1,4}$/.test(s)) return NaN;
  return Number(s);
}

// ---------- القراءة ----------
export async function allWasted() {
  return (await db.all(T))
    .filter((r) => !r.deleted)
    .sort((a, b) => a.occurred_on.localeCompare(b.occurred_on) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

export const minutesOf = (rows) => rows.reduce((a, r) => a + (Number(r.minutes) || 0), 0);
export const inRange = (rows, from, to) => rows.filter((r) => r.occurred_on >= from && r.occurred_on <= to);

// صفوف يوم واحد
export const dayRows = (rows, day) => rows.filter((r) => r.occurred_on === day);
// رقم اليوم = مجموع صفوفه (رقم كلي واحد، أو مجموع التطبيقات)
export const dayTotal = (rows, day) => minutesOf(dayRows(rows, day));
// تفصيل اليوم على التطبيقات (لو المستخدم قسّمه)
export const dayParts = (rows, day) => dayRows(rows, day).filter((r) => r.tag !== TOTAL_TAG);

// ---------- الكتابة ----------
// بيستبدل صفوف اليوم: رقم واحد (وسم social) أو تقسيم على التطبيقات + «تاني» للباقي.
export async function setDay(day, minutes, parts = []) {
  const d = parseYMD(day) ? day : today();
  const m = Math.trunc(Number(minutes) || 0);
  if (!(m >= 1 && m <= MAX_MIN)) throw new Error('الرقم لازم يكون من دقيقة لـ٢٤ ساعة.');
  const clean = (parts || [])
    .filter((p) => p && isApp(p.k) && Number(p.minutes) > 0)
    .map((p) => ({ k: p.k, minutes: Math.trunc(Number(p.minutes)) }));
  const sum = clean.reduce((a, p) => a + p.minutes, 0);
  if (sum > m) throw new Error('مجموع التطبيقات أكبر من الرقم الكلي.');
  const rows = clean.length
    ? [...clean.map((p) => ({ tag: p.k, minutes: p.minutes })),
      ...(m > sum ? [{ tag: REST_TAG, minutes: m - sum }] : [])]
    : [{ tag: TOTAL_TAG, minutes: m }];
  return replaceDay(d, rows);
}

// بيمسح تسجيل اليوم (بيرجع رقم اليوم صفر)
export async function clearDay(day) {
  const d = parseYMD(day) ? day : today();
  return replaceDay(d, []);
}

async function replaceDay(day, rows) {
  const old = (await db.all(T)).filter((r) => !r.deleted && r.occurred_on === day);
  const pairs = old.map((r) => [{ ...r, deleted: true }, r]);
  for (const r of rows) {
    pairs.push([{
      id: uuid(),
      minutes: r.minutes,
      tag: r.tag,
      occurred_on: day,
      note: '',
      started_at: null,
      ended_at: null,
      deleted: false,
    }, null]);
  }
  if (!pairs.length) return [];
  return saveMany(T, pairs);
}

// ---------- إحصائيات ----------
// الأسبوع في مصر بيبدأ السبت
export function weekStart(day = today()) {
  const p = parseYMD(day);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const dow = d.getUTCDay(); // 0=الأحد … 6=السبت
  return addDays(day, -((dow + 1) % 7));
}

export function dailySeries(rows, days = 7, end = today()) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(end, -i);
    out.push({ day: d, minutes: dayTotal(rows, d) });
  }
  return out;
}

export function stats(rows, day = today()) {
  const ws = weekStart(day);
  const we = addDays(ws, 6);
  const month = day.slice(0, 7);
  // أكتر تطبيق في الأسبوع (بنستثني صفوف الرقم الكلي عشان ميقولش «السوشيال»)
  const byTag = new Map();
  for (const r of inRange(rows, ws, we)) {
    if (r.tag === TOTAL_TAG) continue;
    byTag.set(r.tag, (byTag.get(r.tag) || 0) + (Number(r.minutes) || 0));
  }
  const top = [...byTag.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  return {
    todayMin: dayTotal(rows, day),
    weekMin: minutesOf(inRange(rows, ws, we)),
    lastWeekMin: minutesOf(inRange(rows, addDays(ws, -7), addDays(ws, -1))),
    monthMin: minutesOf(rows.filter((r) => r.occurred_on.startsWith(month))),
    topTag: top ? { k: top[0], n: tagName(top[0]), minutes: top[1] } : null,
    weekStart: ws,
    weekEnd: we,
  };
}
