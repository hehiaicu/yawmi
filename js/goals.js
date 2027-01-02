// js/goals.js
// الأهداف (سنوي/شهري/أسبوعي) وخطة الهدف يوم بيوم.
//
// قواعد ثابتة في الملف ده:
//  - الخطة بتتخزن في goal_days: صف لكل يوم (planned_qty و done_qty)، والـid ثابت من (الهدف + اليوم)
//    عشان اليوم الواحد عمره ما يتكرر لو جهازين حسبوا الخطة وهما أوفلاين.
//  - المنجز مايتخزنش في جدول الأهداف: بيتحسب من مجموع done_qty، فمفيش رقمين يختلفوا.
//  - مفيش إعادة توزيع تلقائية: لو فات يوم، بنقترح التوزيع الجديد ونستنى موافقة (applyRedistribution).
//  - مهمة اليوم بتتولد مربوطة بالخطة بـgoal_day_id ومعرّف ثابت — مش بنسخ نص.

import * as db from './db.js';
import * as tasks from './tasks.js';
import { uuid, stableId, today, addDays, daysBetween, parseYMD, arNum } from './util.js';
import { save, saveMany } from './rows.js';

const G = 'goals';
const GD = 'goal_days';
const T = 'tasks';

const p2 = (n) => String(n).padStart(2, '0');
const sum = (arr, f) => arr.reduce((a, x) => a + (f ? f(x) : x), 0);

export const PERIODS = [
  { v: 'week', label: 'أسبوعي' },
  { v: 'month', label: 'شهري' },
  { v: 'year', label: 'سنوي' },
];

export const periodLabel = (v) => (PERIODS.find((p) => p.v === v) || {}).label || 'مخصص';

// أول وآخر يوم في الفترة. الأسبوع عندنا بيبدأ السبت (مصر).
export function periodRange(period, ref) {
  const day = parseYMD(ref) ? ref : today();
  const p = parseYMD(day);
  if (period === 'week') {
    const dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); // 0=الأحد … 6=السبت
    const back = (dow + 1) % 7; // السبت = 0
    const start = addDays(day, -back);
    return { start, end: addDays(start, 6) };
  }
  if (period === 'year') return { start: `${p.y}-01-01`, end: `${p.y}-12-31` };
  const start = `${p.y}-${p2(p.m)}-01`;
  const lastDay = new Date(Date.UTC(p.y, p.m, 0)).getUTCDate();
  return { start, end: `${p.y}-${p2(p.m)}-${p2(lastDay)}` };
}

// الفترة اللي الهدف متسجل عليها فعلًا (من تواريخه، مش من عمود زيادة في الجدول)
export function periodOf(goal) {
  const s = parseYMD(goal.start_date);
  const e = parseYMD(goal.end_date);
  if (!s || !e) return 'month';
  if (s.m === 1 && s.d === 1 && e.m === 12 && e.d === 31 && s.y === e.y) return 'year';
  if (s.d === 1 && s.y === e.y && s.m === e.m) {
    const lastDay = new Date(Date.UTC(e.y, e.m, 0)).getUTCDate();
    if (e.d === lastDay) return 'month';
  }
  if (daysBetween(goal.start_date, goal.end_date) === 6) {
    const dow = new Date(Date.UTC(s.y, s.m - 1, s.d)).getUTCDay();
    if (dow === 6) return 'week';
  }
  return 'month';
}

export function rangeDays(start, end) {
  const out = [];
  if (!parseYMD(start) || !parseYMD(end)) return out;
  let d = start;
  let guard = 0;
  while (daysBetween(d, end) >= 0 && guard++ < 4000) { out.push(d); d = addDays(d, 1); }
  return out;
}

// ---------- قراءة ----------
export async function allGoals() {
  return (await db.all(G)).filter((g) => !g.deleted)
    .sort((a, b) => (a.archived ? 1 : 0) - (b.archived ? 1 : 0) || a.end_date.localeCompare(b.end_date) || a.title.localeCompare(b.title, 'ar'));
}

export async function getGoal(id) {
  const g = await db.get(G, id);
  return g && !g.deleted ? g : null;
}

export async function goalDays(goalId) {
  return (await db.all(GD)).filter((d) => !d.deleted && d.goal_id === goalId).sort((a, b) => a.day.localeCompare(b.day));
}

export async function allDays() {
  return (await db.all(GD)).filter((d) => !d.deleted);
}

// ---------- كتابة ----------
function cleanGoal(fields, prev) {
  const title = String(fields.title !== undefined ? fields.title : (prev ? prev.title : '')).replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!title) throw new Error('اكتب اسم الهدف.');
  const unit = String(fields.unit !== undefined ? fields.unit : (prev ? prev.unit : '')).replace(/\s+/g, ' ').trim().slice(0, 40);
  const rawTarget = fields.target_qty !== undefined ? fields.target_qty : (prev ? prev.target_qty : null);
  const target = Math.trunc(Number(rawTarget));
  if (!Number.isFinite(target) || target <= 0) throw new Error('الكمية المستهدفة لازم تكون رقم أكبر من صفر.');
  if (target > 1000000) throw new Error('الكمية المستهدفة كبيرة زيادة (الحد مليون).');
  const period = PERIODS.some((p) => p.v === fields.period) ? fields.period : (prev ? periodOf(prev) : 'month');
  const ref = parseYMD(fields.ref) ? fields.ref : (prev ? prev.start_date : today());
  const { start, end } = periodRange(period, ref);
  return {
    title, unit, target_qty: target, start_date: start, end_date: end,
    archived: fields.archived !== undefined ? !!fields.archived : !!(prev && prev.archived),
  };
}

export async function addGoal(fields) {
  const clean = cleanGoal(fields, null);
  const row = await save(G, { id: uuid(), ...clean, deleted: false }, null);
  await generatePlan(row); // توزيع أولي على الأيام المتاحة (قابل للتعديل بالكامل)
  return row;
}

export async function updateGoal(id, fields) {
  const prev = await getGoal(id);
  if (!prev) throw new Error('الهدف ده مش موجود.');
  const clean = cleanGoal(fields, prev);
  const row = await save(G, { ...prev, ...clean }, prev);
  if (clean.start_date !== prev.start_date || clean.end_date !== prev.end_date) await reconcileDays(row);
  return row;
}

// بيرجع {goal, days} عشان ينفع يترجع بـrestoreGoal
export async function removeGoal(id) {
  const prev = await getGoal(id);
  if (!prev) return null;
  const days = await goalDays(id);
  await save(G, { ...prev, deleted: true }, prev);
  if (days.length) await saveMany(GD, days.map((d) => [{ ...d, deleted: true }, d]));
  // مهام الخطة المفتوحة بتتشال مع الهدف (المكتملة بتفضل في السجل)
  for (const d of days) {
    const tid = await stableId(`goal-task:${d.id}`);
    const t = await db.get(T, tid);
    if (t && !t.deleted && !t.completed_at) await tasks.removeTask(tid);
  }
  return { goal: prev, days };
}

export async function restoreGoal(saved) {
  if (!saved || !saved.goal) return;
  await save(G, { ...saved.goal, deleted: false }, saved.goal);
  if (saved.days && saved.days.length) await saveMany(GD, saved.days.map((d) => [{ ...d, deleted: false }, d]));
  await syncTodayTasks();
}

// ---------- توزيع ----------
// توزيع عدد صحيح على n يوم: الفرق كله في أول الأيام، والمجموع دايمًا = العدد بالظبط.
export function distribute(total, n) {
  const t = Math.max(0, Math.trunc(total));
  if (n <= 0) return [];
  const base = Math.floor(t / n);
  const rem = t - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

// نفس التوزيع لكن مع حد أدنى لكل يوم = اللي اتعمل فيه بالفعل (المطلوب ما يبقاش أقل من المنجز)
export function distributeWithFloors(total, rows) {
  if (!rows.length) return [];
  const floors = rows.map((r) => Math.max(0, Math.trunc(r.done_qty || 0)));
  const floorSum = floors.reduce((a, b) => a + b, 0);
  const rest = Math.max(0, Math.trunc(total) - floorSum);
  const base = Math.floor(rest / rows.length);
  const rem = rest - base * rows.length;
  return floors.map((f, i) => f + base + (i < rem ? 1 : 0));
}

// يصنع صف لكل يوم في الفترة (planned = 0) لو مش موجود
export async function ensureRows(goal) {
  const days = rangeDays(goal.start_date, goal.end_date);
  const existing = new Map((await goalDays(goal.id)).map((d) => [d.day, d]));
  const pairs = [];
  for (const day of days) {
    if (existing.has(day)) continue;
    pairs.push([{
      id: await stableId(`goal-day:${goal.id}:${day}`),
      goal_id: goal.id, day, planned_qty: 0, done_qty: 0, is_manual: false, deleted: false,
    }, null]);
  }
  if (pairs.length) await saveMany(GD, pairs);
}

// يحذف (tombstone) أي يوم خرج عن فترة الهدف
export async function reconcileDays(goal) {
  const existing = await goalDays(goal.id);
  const pairs = [];
  for (const d of existing) {
    if (d.day < goal.start_date || d.day > goal.end_date) {
      pairs.push([{ ...d, deleted: true }, d]);
      const tid = await stableId(`goal-task:${d.id}`);
      const t = await db.get(T, tid);
      if (t && !t.deleted && !t.completed_at) await tasks.removeTask(tid);
    }
  }
  if (pairs.length) await saveMany(GD, pairs);
  await ensureRows(goal);
}

// التوزيع التلقائي: الكمية المتبقية على الأيام المتاحة (من النهارده لآخر الفترة).
// الأيام اللي عدّلتها بإيدك مابتتلمسش.
export async function generatePlan(goal) {
  await ensureRows(goal);
  const days = await goalDays(goal.id);
  const t = today();
  let from = goal.start_date > t ? goal.start_date : t;
  if (goal.end_date < t) from = goal.start_date; // هدف لفترة فاتت: نوزّع على الفترة كلها
  const available = days.filter((d) => d.day >= from && d.day <= goal.end_date);
  const manualSum = sum(available.filter((d) => d.is_manual), (d) => d.planned_qty);
  const free = available.filter((d) => !d.is_manual);
  const parts = distributeWithFloors(Math.max(0, goal.target_qty - manualSum), free);
  const pairs = [];
  free.forEach((d, i) => {
    if (d.planned_qty !== parts[i]) pairs.push([{ ...d, planned_qty: parts[i] }, d]);
  });
  if (pairs.length) await saveMany(GD, pairs);
  await syncTodayTasks();
  return { days: available.length, perDay: parts.length ? parts[0] : 0 };
}

// ---------- تعديل يوم ----------
export async function setDayPlanned(dayId, qty) {
  const d = await db.get(GD, dayId);
  if (!d || d.deleted) throw new Error('اليوم ده مش موجود في الخطة.');
  const n = Math.trunc(Number(qty));
  if (!Number.isFinite(n) || n < 0) throw new Error('الكمية لازم تكون صفر أو أكتر.');
  if (n > 1000000) throw new Error('الكمية كبيرة زيادة.');
  const row = await save(GD, { ...d, planned_qty: n, is_manual: true }, d);
  const goal = await getGoal(row.goal_id);
  if (goal) await ensureTodayTask(goal, row);
  return row;
}

export async function recordDone(dayId, qty) {
  const d = await db.get(GD, dayId);
  if (!d || d.deleted) throw new Error('اليوم ده مش موجود في الخطة.');
  const n = Math.trunc(Number(qty));
  if (!Number.isFinite(n) || n < 0) throw new Error('المنجز لازم يكون صفر أو أكتر.');
  if (n > 1000000) throw new Error('المنجز كبير زيادة.');
  const row = await save(GD, { ...d, done_qty: n }, d);
  // المهمة المربوطة باليوم بتتبع الإنجاز: خلص اليوم = المهمة خلصت، ورجّعت الإنجاز = المهمة رجعت.
  const tid = await stableId(`goal-task:${dayId}`);
  const t = await db.get(T, tid);
  if (t && !t.deleted) {
    const full = row.planned_qty > 0 && row.done_qty >= row.planned_qty;
    if (full && !t.completed_at) await tasks.setDone(tid, true);
    else if (!full && t.completed_at) await tasks.setDone(tid, false);
  }
  return row;
}

// ---------- حساب التقدم ----------
export function progress(goal, days) {
  const t = today();
  const inRange = days.filter((d) => d.day >= goal.start_date && d.day <= goal.end_date);
  const done = sum(inRange, (d) => d.done_qty);
  const target = goal.target_qty;
  const planned = sum(inRange, (d) => d.planned_qty);
  const todayRow = inRange.find((d) => d.day === t) || null;
  const expectedBeforeToday = sum(inRange.filter((d) => d.day < t), (d) => d.planned_qty);
  const expectedThroughToday = expectedBeforeToday + (todayRow ? todayRow.planned_qty : 0);
  const daysDone = inRange.filter((d) => d.planned_qty > 0 && d.done_qty >= d.planned_qty).length;
  const daysLeft = inRange.filter((d) => d.day >= t && !(d.planned_qty > 0 && d.done_qty >= d.planned_qty)).length;
  const missedDays = inRange.filter((d) => d.day < t && d.planned_qty > 0 && d.done_qty < d.planned_qty);
  const remaining = Math.max(0, target - done);
  const diff = done - expectedBeforeToday;
  return {
    target, done, remaining, planned,
    pct: target > 0 ? Math.min(100, Math.round((done / target) * 100)) : 0,
    todayRow,
    todayPlanned: todayRow ? todayRow.planned_qty : 0,
    todayDone: todayRow ? todayRow.done_qty : 0,
    expectedBeforeToday, expectedThroughToday,
    daysTotal: inRange.length, daysDone, daysLeft,
    missedDays: missedDays.length, missedQty: sum(missedDays, (d) => Math.max(0, d.planned_qty - d.done_qty)),
    diff,
    state: done >= target ? 'done' : diff > 0 ? 'ahead' : diff < 0 ? 'behind' : 'ontrack',
    finished: goal.end_date < t,
  };
}

// ---------- إعادة التوزيع (اقتراح بس) ----------
// القاعدة: مجموع (مطلوب − منجز) للأيام من النهارده لآخر الفترة لازم يساوي المتبقي.
// لو الرقمين اختلفوا (يوم فات ناقص، أو الكمية المستهدفة اتغيرت) بنقترح توزيع جديد — ومابنطبقهوش لوحدنا.
export function redistribution(goal, days) {
  const t = today();
  const inRange = days.filter((d) => d.day >= goal.start_date && d.day <= goal.end_date);
  const doneAll = sum(inRange, (d) => d.done_qty);
  const remaining = Math.max(0, goal.target_qty - doneAll);
  const future = inRange.filter((d) => d.day >= t);
  if (!future.length) {
    return { needed: false, remaining, changes: [], shortfall: 0, reason: 'فترة الهدف خلصت — مفيش أيام متبقية تعيد التوزيع عليها.' };
  }
  const doneFuture = sum(future, (d) => d.done_qty);
  const plannedFuture = sum(future, (d) => d.planned_qty);
  const needPlanned = remaining + doneFuture; // إجمالي المطلوب اللي المفروض يكون موزّع على الأيام الجاية
  const shortfall = needPlanned - plannedFuture;
  if (plannedFuture === needPlanned) return { needed: false, remaining, changes: [], shortfall: 0, futurePlanned: plannedFuture, needPlanned };

  const manual = future.filter((d) => d.is_manual);
  const free = future.filter((d) => !d.is_manual);
  const manualSum = sum(manual, (d) => d.planned_qty);
  if (!free.length) {
    return {
      needed: true, blocked: true, remaining, changes: [], shortfall, manualSum, futurePlanned: plannedFuture, needPlanned,
      reason: 'كل الأيام المتبقية معدّلة بإيدك، فمش هغيّرها لوحدي. عدّل الأرقام بنفسك أو خليها زي ما هي.',
    };
  }
  const parts = distributeWithFloors(Math.max(0, needPlanned - manualSum), free);
  const changes = free.map((d, i) => ({ id: d.id, day: d.day, from: d.planned_qty, to: parts[i] }))
    .filter((c) => c.from !== c.to);
  return {
    needed: changes.length > 0, blocked: false, remaining, changes, shortfall,
    manualSum, freeCount: free.length, futurePlanned: plannedFuture, needPlanned, doneFuture,
  };
}

export async function applyRedistribution(goal, changes) {
  if (!changes || !changes.length) return 0;
  const pairs = [];
  for (const c of changes) {
    const d = await db.get(GD, c.id);
    if (!d || d.deleted) continue;
    pairs.push([{ ...d, planned_qty: Math.max(0, Math.trunc(c.to)), is_manual: false }, d]);
  }
  if (pairs.length) await saveMany(GD, pairs);
  await syncTodayTasks();
  return pairs.length;
}

// ---------- ربط الخطة بالمهام ----------
export async function dayTaskId(dayId) {
  return stableId(`goal-task:${dayId}`);
}

export function taskTitle(goal, planned) {
  return `${goal.title} — ${arNum(planned)}${goal.unit ? ' ' + goal.unit : ''}`.slice(0, 300);
}

// مهمة النهارده بتتولد من صف اليوم (مرة واحدة، بمعرّف ثابت)
export async function ensureTodayTask(goal, dayRow) {
  if (!dayRow || dayRow.day !== today()) return null;
  const id = await dayTaskId(dayRow.id);
  const existing = await db.get(T, id);
  const planned = dayRow.planned_qty || 0;
  if (planned > 0) {
    const title = taskTitle(goal, planned);
    if (!existing || existing.deleted) {
      await tasks.addTask({ title, due_date: dayRow.day, goal_day_id: dayRow.id, priority: 0 }, id);
      return id;
    }
    if (!existing.completed_at && existing.title !== title) await tasks.updateTask(id, { title });
    return id;
  }
  if (existing && !existing.deleted && !existing.completed_at) await tasks.removeTask(id);
  return null;
}

// لكل هدف جاري: اتأكد إن مهمة النهارده موجودة ومطابقة للخطة
export async function syncTodayTasks() {
  const t = today();
  const goals = (await allGoals()).filter((g) => !g.archived && g.end_date >= t && g.start_date <= t);
  if (!goals.length) return 0;
  const days = await allDays();
  let n = 0;
  for (const g of goals) {
    const row = days.find((d) => d.goal_id === g.id && d.day === t);
    if (!row) continue;
    const id = await ensureTodayTask(g, row);
    if (id) n++;
  }
  return n;
}

// لما المستخدم يعلّم مهمة الخطة كمكتملة: منجز اليوم بيبقى المطلوب كله
export async function onGoalTaskToggle(task, done) {
  if (!task || !task.goal_day_id) return null;
  const d = await db.get(GD, task.goal_day_id);
  if (!d || d.deleted) return null;
  const prevDone = d.done_qty;
  let next;
  if (done) next = Math.max(prevDone, d.planned_qty);
  else next = prevDone >= d.planned_qty ? 0 : prevDone;
  if (next !== prevDone) await save(GD, { ...d, done_qty: next }, d);
  return { dayId: d.id, prevDone };
}

export async function restoreDayDone(dayId, value) {
  const d = await db.get(GD, dayId);
  if (!d || d.deleted) return;
  await save(GD, { ...d, done_qty: value }, d);
}

// المهام المولدة من خطة هدف معيّن (عشان الخطة تعرض حالتها)
export async function goalTasks(goalId) {
  const days = await goalDays(goalId);
  const ids = new Set(days.map((d) => d.id));
  return (await db.all(T)).filter((t) => !t.deleted && t.goal_day_id && ids.has(t.goal_day_id));
}

// ---------- حالة اليوم في خطة الهدف (للنقط) ----------
// done: خلص المطلوب | miss: فات ناقص | today: النهارده ولسه | later: قادم | none: مفيش مطلوب
export function dayState(row, t = today()) {
  if (!row || !(row.planned_qty > 0)) return 'none';
  if (row.done_qty >= row.planned_qty) return 'done';
  if (row.day < t) return 'miss';
  if (row.day === t) return 'today';
  return 'later';
}

// آخر ٧ أيام لهدف واحد (من الأقدم للأحدث) — من نفس صفوف الخطة، مفيش أي حساب جديد
export function weekStates(goal, days, t = today()) {
  const by = new Map(days.filter((d) => d.goal_id === goal.id).map((d) => [d.day, d]));
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const day = addDays(t, -i);
    out.push({ day, state: dayState(by.get(day), t) });
  }
  return out;
}
