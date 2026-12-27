// js/recurring.js
// المصاريف الشهرية المتكررة (قوالب):
//  - القالب: المبلغ + التصنيف + يوم الشهر (١–٣١) + ملاحظة، وبيتحسب في إجمالي الشهر
//    من أول يوم الشهر (متوقع/ملتزم) حتى قبل ما يومه يوصل.
//  - الحركة الفعلية بتتسجل لوحدها في يوم استحقاقها، وبتتحسب مرة واحدة بس:
//    الإجمالي = الحركات الفعلية + المتكرر اللي لسه ماتسجلش الشهر ده.
//  - معرّف الحركة المتولدة ثابت من (القالب + الشهر) — فلو جهازين سجّلوا نفس الشهر
//    وهما أوفلاين، بيطلعوا نفس الـid = نفس الـprimary key، فالصف على السيرفر يبقى واحد.
//  - تعديل المبلغ بيسري على اللي لسه ماتسجلش؛ الشهور اللي اتسجلت بتفضل بمبلغها.
//  - إلغاء شهر واحد: الشهر بيتحط في skipped_months، والقالب بيفضل شغال باقي الشهور.

import * as db from './db.js';
import { stableId, today, isoMs, uuid } from './util.js';
import { saveMany } from './rows.js';

const R = 'recurring_expenses';
const T = 'transactions';

const p2 = (n) => String(n).padStart(2, '0');

// ---------- تواريخ ----------
export const lastDayOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export const monthOf = (day) => String(day || '').slice(0, 7);

export function currentMonth(d = new Date()) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
}

// يوم الاستحقاق في شهر معيّن. اليوم ٣١ في شهر أقصر = آخر يوم في الشهر.
export function dueDate(month, dayOfMonth) {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  if (!m) return null;
  const y = +m[1];
  const mo = +m[2];
  if (mo < 1 || mo > 12) return null;
  const want = Math.trunc(Number(dayOfMonth)) || 1;
  const day = Math.min(Math.max(1, want), lastDayOfMonth(y, mo));
  return `${y}-${p2(mo)}-${p2(day)}`;
}

// الشهر اللي القالب بدأ فيه (من created_at بتوقيت الجهاز) — مفيش تسجيل لشهور قبله
export function startMonthOf(r) {
  const t = isoMs(r && r.created_at);
  if (!Number.isFinite(t)) return '0000-00';
  const d = new Date(t);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
}

export const isSkipped = (r, month) => Array.isArray(r && r.skipped_months) && r.skipped_months.includes(month);

// معرّف الحركة المتولدة من قالب في شهر: ثابت على كل الأجهزة
export const postedId = (recurringId, month) => stableId(`recurring:${recurringId}:${month}`);

// ---------- القوالب ----------
export async function allRecurring() {
  return (await db.all(R))
    .filter((r) => !r.deleted)
    .sort((a, b) => (a.day_of_month - b.day_of_month)
      || String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

export async function getRecurring(id) {
  const r = await db.get(R, id);
  return r && !r.deleted ? r : null;
}

function cleanMonths(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    const s = String(m);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s) && !out.includes(s)) out.push(s);
  }
  return out.sort();
}

function clean(fields, prev) {
  const amount = fields.amount_piasters !== undefined
    ? Math.trunc(Number(fields.amount_piasters))
    : (prev ? prev.amount_piasters : 0);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('المبلغ لازم يكون أكبر من صفر.');
  if (amount > 100000000000) throw new Error('المبلغ أكبر من الحد المسموح.');

  const day = fields.day_of_month !== undefined
    ? Math.trunc(Number(fields.day_of_month))
    : (prev ? prev.day_of_month : 1);
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('يوم الشهر لازم يكون من ١ لـ٣١.');

  const note = String(fields.note !== undefined ? fields.note : (prev ? prev.note : '')).slice(0, 500);
  const category_id = fields.category_id !== undefined
    ? (fields.category_id || null)
    : (prev ? (prev.category_id || null) : null);
  const active = fields.active !== undefined ? !!fields.active : (prev ? !!prev.active : true);
  const skipped = fields.skipped_months !== undefined
    ? fields.skipped_months
    : (prev ? prev.skipped_months : []);

  return { amount_piasters: amount, day_of_month: day, note, category_id, active, skipped_months: cleanMonths(skipped) };
}

export async function addRecurring(fields) {
  const row = { id: uuid(), ...clean(fields, null), deleted: false };
  await saveMany(R, [[row, null]]);
  await postDue(); // لو يومه عدّى الشهر ده، الحركة تتسجل على طول
  return row;
}

export async function updateRecurring(id, fields) {
  const prev = await getRecurring(id);
  if (!prev) throw new Error('المصروف المتكرر ده مش موجود.');
  const row = { ...prev, ...clean(fields, prev) };
  await saveMany(R, [[row, prev]]);
  await postDue();
  return row;
}

export async function removeRecurring(id) {
  const prev = await getRecurring(id);
  if (!prev) return null;
  const row = { ...prev, deleted: true };
  await saveMany(R, [[row, prev]]);
  return row;
}

export async function restoreRecurring(prev) {
  if (!prev) return null;
  await saveMany(R, [[{ ...prev, deleted: false }, prev]]);
  await postDue();
}

// ---------- إلغاء شهر واحد ----------
// بيرجع { row, removed } — removed = الحركة اللي اتشالت من الشهر ده (للتراجع)
export async function skipMonth(id, month) {
  const prev = await getRecurring(id);
  if (!prev) throw new Error('المصروف المتكرر ده مش موجود.');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) throw new Error('شهر غير صحيح.');
  if (isSkipped(prev, month)) return { row: prev, removed: null };
  const removed = await unpost(id, month);
  const row = { ...prev, skipped_months: cleanMonths([...(prev.skipped_months || []), month]) };
  await saveMany(R, [[row, prev]]);
  return { row, removed };
}

export async function unskipMonth(id, month) {
  const prev = await getRecurring(id);
  if (!prev) throw new Error('المصروف المتكرر ده مش موجود.');
  const row = { ...prev, skipped_months: cleanMonths((prev.skipped_months || []).filter((m) => m !== month)) };
  await saveMany(R, [[row, prev]]);
  await postDue();
  return row;
}

// يشيل الحركة المتولدة لشهر معيّن (tombstone) ويرجّع الصف القديم
async function unpost(recurringId, month) {
  const id = await postedId(recurringId, month);
  const tx = await db.get(T, id);
  if (!tx || tx.deleted) return null;
  await saveMany(T, [[{ ...tx, deleted: true }, tx]]);
  return tx;
}

// ---------- التسجيل التلقائي ----------
// بيسجّل الحركة الفعلية لأي قالب استحقّ ولسه ماتسجلش، بتاريخ يوم الاستحقاق نفسه
// (مش تاريخ الفتح) — عشان القايمة تعكس الشهر صح حتى لو التطبيق اتفتح بعد يوم الاستحقاق.
// لو التطبيق كان مقفول شهور، بيكمّل اللي فات (بحد أقصى سنتين لورا).
export async function postDue(now = new Date()) {
  const t = today(now);
  const month = monthOf(t);
  const list = await allRecurring();
  const pairs = [];
  for (const r of list) {
    if (!r.active) continue;
    const start = startMonthOf(r);
    const months = [];
    let cur = start > month ? null : start;
    if (cur) {
      let guard = 0;
      while (cur <= month && guard++ < 24) {
        months.push(cur);
        const p = /^(\d{4})-(\d{2})$/.exec(cur);
        const total = (+p[2] - 1) + 1;
        const y = +p[1] + Math.floor(total / 12);
        const mo = (total % 12) + 1;
        cur = `${y}-${p2(mo)}`;
      }
    }
    for (const m of months) {
      if (isSkipped(r, m)) continue;
      const date = dueDate(m, r.day_of_month);
      if (!date || date > t) continue; // لسه مجاش
      const id = await postedId(r.id, m);
      const existing = await db.get(T, id);
      if (existing) continue; // اتسجلت قبل كده (أو المستخدم مسحها بنفسه — مبنرجّعهاش)
      pairs.push([{
        id,
        kind: 'expense',
        amount_piasters: r.amount_piasters,
        category_id: r.category_id || null,
        occurred_on: date,
        note: r.note || '',
        deleted: false,
      }, null]);
    }
  }
  if (pairs.length) await saveMany(T, pairs);
  return pairs.length;
}

// ---------- المتكرر المتوقع في شهر ----------
// القوالب النشطة اللي بتنطبق على الشهر ده ولسه ماتسجلتش فيه.
// دي اللي بتتحسب في الإجمالي من أول الشهر قبل ما يومها يوصل.
export async function expected(month, list) {
  const rows = list || await allRecurring();
  const out = [];
  for (const r of rows) {
    if (!r.active) continue;
    if (isSkipped(r, month)) continue;
    if (month < startMonthOf(r)) continue;
    const date = dueDate(month, r.day_of_month);
    if (!date) continue;
    const id = await postedId(r.id, month);
    const tx = await db.get(T, id);
    if (tx) continue; // اتسجلت، أو المستخدم شالها بنفسه — مش متوقعة
    out.push({ r, date, id, amount_piasters: r.amount_piasters });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || String(a.r.created_at || '').localeCompare(String(b.r.created_at || '')));
}

// مجموعة معرّفات الحركات المتولدة من قوالب (عشان تتعلم «متكرر» في القايمة).
// بتشمل القوالب المحذوفة كمان — الحركات القديمة بتفضل متعلّمة.
export async function postedIdSet(list) {
  const months = new Set();
  for (const tx of list) months.add(monthOf(tx.occurred_on));
  const ids = new Set();
  if (!months.size) return ids;
  for (const r of await db.all(R)) {
    for (const m of months) ids.add(await postedId(r.id, m));
  }
  return ids;
}

// حالة القالب في شهر: 'posted' | 'expected' | 'skipped' | 'off'
export async function monthStatus(r, month) {
  if (!r.active) return 'off';
  if (isSkipped(r, month)) return 'skipped';
  const id = await postedId(r.id, month);
  const tx = await db.get(T, id);
  return tx && !tx.deleted ? 'posted' : 'expected';
}
