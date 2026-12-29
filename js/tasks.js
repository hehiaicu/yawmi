// js/tasks.js
// منطق المهام والتصنيفات. كل كتابة بتعدي على saveLocal (تخزين + طابور مزامنة في خطوة واحدة).

import * as db from './db.js';
import { uuid, stableId, isUuid, nextStamp, nowISO, today, addDays, addMonths, parseYMD, daysBetween } from './util.js';
import { cleanTimes, cleanEvery, resolveDue } from './task-reminders.js';

const T = 'tasks';
const C = 'categories';

let dev = null;
async function stamp(row, prev) {
  if (!dev) dev = await db.deviceId();
  return {
    ...row,
    client_updated_at: nextStamp(prev ? prev.client_updated_at : null),
    device_id: dev,
    updated_at: prev ? prev.updated_at || null : null,
    user_id: prev ? prev.user_id || null : null,
    created_at: prev ? prev.created_at : nowISO(),
  };
}

export function validRecur(r) {
  if (!r) return null;
  const freq = ['daily', 'weekly', 'monthly'].includes(r.freq) ? r.freq : null;
  const interval = Math.trunc(Number(r.interval));
  if (!freq || !(interval >= 1 && interval <= 365)) return null;
  const out = { freq, interval };
  if (freq === 'monthly' && r.day >= 1 && r.day <= 31) out.day = Math.trunc(r.day);
  return out;
}

function cleanTitle(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

// ---------- قراءة ----------
export async function allTasks() {
  return (await db.all(T)).filter((t) => !t.deleted);
}

export async function categories() {
  return (await db.all(C)).filter((c) => !c.deleted && c.kind === 'task')
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ar'));
}

// ---------- تصنيفات ----------
export async function addCategory(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!n) throw new Error('اكتب اسم التصنيف.');
  const existing = (await categories()).find((c) => c.name === n);
  if (existing) return existing;
  const max = (await categories()).reduce((m, c) => Math.max(m, c.sort_order), 0);
  const row = await stamp({ id: uuid(), kind: 'task', name: n, color: null, sort_order: max + 1, deleted: false });
  await db.saveLocal(C, [row]);
  return row;
}

// ---------- إضافة وتعديل ----------
// fixedId: معرّف ثابت من صاحب المهمة (زي مهمة خطة هدف) عشان مايتكررش على الأجهزة
export async function addTask(fields, fixedId) {
  const title = cleanTitle(fields.title);
  if (!title) throw new Error('اكتب عنوان المهمة.');
  const recur = validRecur(fields.recur);
  let due = fields.due_date && parseYMD(fields.due_date) ? fields.due_date : null;
  if (recur && !due) due = today();
  // وقت وتذكير: التذكير مالوش معنى من غير يوم، فالمهمة بتاخد تاريخ (النهارده، أو بكرة لو الوقت عدّى)
  const remind_times = cleanTimes(fields.remind_times);
  const remind_every_min = remind_times ? cleanEvery(fields.remind_every_min) : null;
  if (remind_times) due = resolveDue(remind_times, due);
  const id = isUuid(fixedId) ? fixedId : uuid();
  const row = await stamp({
    id, title,
    notes: String(fields.notes || '').slice(0, 4000),
    category_id: fields.category_id || null,
    parent_id: fields.parent_id || null,
    priority: [0, 1, 2, 3].includes(fields.priority) ? fields.priority : 0,
    due_date: due,
    recur: fields.parent_id ? null : recur,
    series_id: recur && !fields.parent_id ? id : null,
    goal_day_id: fields.goal_day_id || null,
    completed_at: null,
    postponed_count: 0,
    remind_times,
    remind_every_min,
    deleted: false,
  });
  await db.saveLocal(T, [row]);
  return row;
}

export async function updateTask(id, patch) {
  const prev = await db.get(T, id);
  if (!prev || prev.deleted) throw new Error('المهمة دي اتحذفت.');
  const next = { ...prev, ...patch };
  if ('title' in patch) { next.title = cleanTitle(patch.title); if (!next.title) throw new Error('العنوان مايبقاش فاضي.'); }
  if ('notes' in patch) next.notes = String(patch.notes || '').slice(0, 4000);
  if ('due_date' in patch) next.due_date = patch.due_date && parseYMD(patch.due_date) ? patch.due_date : null;
  if ('recur' in patch) {
    next.recur = prev.parent_id ? null : validRecur(patch.recur);
    if (next.recur && !next.series_id) next.series_id = prev.id;
  }
  if (next.recur && !next.due_date) next.due_date = today();
  if ('priority' in patch && ![0, 1, 2, 3].includes(next.priority)) next.priority = 0;
  if ('remind_times' in patch) {
    next.remind_times = cleanTimes(patch.remind_times);
    if (!next.remind_times) next.remind_every_min = null;
  }
  if ('remind_every_min' in patch) next.remind_every_min = next.remind_times ? cleanEvery(patch.remind_every_min) : null;
  if (next.remind_times && !next.due_date) next.due_date = resolveDue(next.remind_times, null);
  const row = await stamp(next, prev);
  await db.saveLocal(T, [row]);
  return row;
}

// ---------- تأجيل ----------
export async function postpone(id, toDate) {
  const prev = await db.get(T, id);
  if (!prev || prev.deleted) throw new Error('المهمة دي اتحذفت.');
  if (!parseYMD(toDate)) throw new Error('اختار تاريخ صحيح.');
  const row = await stamp({ ...prev, due_date: toDate, postponed_count: (prev.postponed_count || 0) + 1 }, prev);
  await db.saveLocal(T, [row]);
  return row;
}

// ---------- التكرار ----------
function advance(due, r) {
  if (r.freq === 'daily') return addDays(due, r.interval);
  if (r.freq === 'weekly') return addDays(due, 7 * r.interval);
  return addMonths(due, r.interval, r.day || parseYMD(due).d);
}

// الموعد الجاي بعد due، ولو لسه في الماضي نكمّل لحد النهارده أو بعده
export function nextDue(due, recur) {
  const r = validRecur(recur);
  if (!r || !parseYMD(due)) return null;
  const t = today();
  let n = advance(due, r);
  let guard = 0;
  while (daysBetween(n, t) > 0 && guard++ < 2000) n = advance(n, r);
  return n;
}

// ---------- إكمال ----------
// المهمة المتكررة: النسخة الحالية بتتقفل، ونسخة جديدة بتتعمل للموعد الجاي.
// id النسخة الجديدة ثابت من (السلسلة + موعد النسخة اللي اتقفلت) — فلو الجهازين قفلوها
// وهما أوفلاين، النسخة الجاية بتطلع صف واحد بس مش اتنين.
export async function setDone(id, done) {
  const prev = await db.get(T, id);
  if (!prev || prev.deleted) throw new Error('المهمة دي اتحذفت.');
  if (!!prev.completed_at === !!done) return { task: prev, next: null };
  const rows = [];
  const row = await stamp({ ...prev, completed_at: done ? nowISO() : null }, prev);
  rows.push(row);
  let nextRow = null;
  const subs = [];
  if (done && prev.recur && prev.due_date && !prev.parent_id) {
    const series = prev.series_id || prev.id;
    const nid = await stableId(`next:${series}:${prev.due_date}`);
    const exists = await db.get(T, nid);
    // موجودة ومش محذوفة = جهاز تاني عملها بالفعل. محذوفة = اتعمل تراجع قبل كده، فترجع تاني.
    if (!exists || exists.deleted) {
      nextRow = await stamp({
        ...prev, id: nid, series_id: series, due_date: nextDue(prev.due_date, prev.recur),
        completed_at: null, postponed_count: 0, deleted: false, created_at: nowISO(),
      }, exists || null);
      rows.push(nextRow);
      // المهام الفرعية بتتنسخ للنسخة الجاية من غير علامة إنجاز
      for (const s of (await db.all(T)).filter((x) => x.parent_id === prev.id && !x.deleted)) {
        const sid = await stableId(`sub:${nid}:${s.id}`);
        const sx = await db.get(T, sid);
        if (!sx || sx.deleted) {
          subs.push(await stamp({ ...s, id: sid, parent_id: nid, completed_at: null, deleted: false }, sx || null));
        }
      }
    }
  }
  await db.saveLocal(T, [...rows, ...subs]);
  return { task: row, next: nextRow };
}

// تراجع عن الإكمال: المهمة ترجع مفتوحة، والنسخة الجاية اللي اتعملت حالاً تتشال (tombstone)
export async function undoDone(result) {
  await setDone(result.task.id, false);
  if (result.next) await removeTask(result.next.id);
}

// ---------- حذف (tombstone) ----------
// الصف بيفضل موجود بعلامة deleted، والمهام الفرعية معاه. ينفع يرجع بـrestore.
export async function removeTask(id) {
  const prev = await db.get(T, id);
  if (!prev || prev.deleted) return [];
  const kids = (await db.all(T)).filter((x) => x.parent_id === id && !x.deleted);
  const rows = [await stamp({ ...prev, deleted: true }, prev)];
  for (const k of kids) rows.push(await stamp({ ...k, deleted: true }, k));
  await db.saveLocal(T, rows);
  return rows.map((r) => r.id);
}

export async function restoreTasks(ids) {
  const rows = [];
  for (const id of ids) {
    const prev = await db.get(T, id);
    if (prev && prev.deleted) rows.push(await stamp({ ...prev, deleted: false }, prev));
  }
  await db.saveLocal(T, rows);
}
