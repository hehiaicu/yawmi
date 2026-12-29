// js/task-reminders.js
// وقت وتذكير للمهمة: أوقات بالتوقيت المحلي على يوم المهمة (due_date)، وتكرار اختياري
// كل N دقيقة لحد ما المهمة تتعمل.
//
// التخزين على صف المهمة نفسه (remind_times + remind_every_min) — مفيش جدول تاني:
//  - التذكير بيمشي مع المهمة لو اتأجلت (التاريخ بيتغير والوقت بيفضل).
//  - المهمة المتكررة: النسخة الجاية بتتنسخ من الحالية، فالتذكير بيكمل معاها لوحده.
//  - الحذف والتراجع مش محتاجين أي تنظيف.
// الإرسال من السيرفر (supabase/functions/yawmi-push) زي التذكيرات والصلوات.

import { arNum, parseYMD, today, addDays } from './util.js';

export const MAX_TIMES = 8;          // أقصى عدد أوقات للمهمة الواحدة
export const EVERY_CHOICES = [15, 30, 60];

const pad2 = (n) => String(n).padStart(2, '0');
// رقم من خانتين بأرقام عربية: ٥ → «٠٥»
const two = (n) => pad2(n).split('').map((d) => arNum(Number(d))).join('');

export function parseHHMM(s) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s || ''));
  return m ? { h: +m[1], m: +m[2] } : null;
}

// مصفوفة أوقات نضيفة: «HH:MM» بس، من غير تكرار، مرتبة، وبحد أقصى MAX_TIMES
export function cleanTimes(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  const out = [];
  for (const t of list) {
    const p = parseHHMM(t);
    if (!p) continue;
    const s = `${pad2(p.h)}:${pad2(p.m)}`;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  out.sort();
  return out.length ? out.slice(0, MAX_TIMES) : null;
}

export function cleanEvery(v) {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n >= 5 && n <= 240 ? n : null;
}

// «08:00» → «٨:٠٠ ص»
export function fmtHHMM(t) {
  const p = parseHHMM(t);
  if (!p) return '';
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  return `${arNum(h12)}:${two(p.m)} ${p.h >= 12 ? 'م' : 'ص'}`;
}

// سطر مختصر للخانة: «٨:٠٠ ص +١ · كل ١٥ د» أو '' لو مفيش تذكير
export function remindSummary(task) {
  const times = cleanTimes(task && task.remind_times);
  if (!times) return '';
  const every = cleanEvery(task && task.remind_every_min);
  const head = times.length === 1
    ? fmtHHMM(times[0])
    : `${fmtHHMM(times[0])} +${arNum(times.length - 1)}`;
  return every ? `${head} · كل ${arNum(every)} د` : head;
}

// كل مواعيد التذكير كماريخ فعلية على يوم المهمة
export function fireDates(task) {
  const p = parseYMD(task && task.due_date);
  const times = cleanTimes(task && task.remind_times);
  if (!p || !times) return [];
  return times.map((t) => {
    const hm = parseHHMM(t);
    return { t, at: new Date(p.y, p.m - 1, p.d, hm.h, hm.m, 0, 0) };
  });
}

// الشارات اللي بتظهر في القايمة: أقرب وقت جاي، أو «فات …»، وزرار التكرار
export function remindBadges(task, nowMs = Date.now()) {
  if (!task || task.completed_at) return [];
  const fires = fireDates(task);
  if (!fires.length) return [];
  const up = fires.filter((f) => f.at.getTime() > nowMs);
  const past = fires.filter((f) => f.at.getTime() <= nowMs);
  const out = [];
  if (up.length) {
    const extra = up.length - 1;
    out.push({ kind: 'purple', text: fmtHHMM(up[0].t) + (extra > 0 ? ` +${arNum(extra)}` : '') });
  } else if (past.length) {
    out.push({ kind: 'late', text: 'فات ' + fmtHHMM(past[past.length - 1].t) });
  }
  const every = cleanEvery(task.remind_every_min);
  if (every) out.push({ kind: 'purple', text: 'كل ' + arNum(every) + ' د' });
  return out;
}

// وقت مقترح أول ما يفتح الخانة: مهمة النهارده → أقرب نص ساعة، مهمة يوم تاني → ٩ الصبح
export function defaultTimes(dueDate, now = new Date()) {
  const t = today(now);
  if (dueDate && parseYMD(dueDate) && dueDate !== t) return ['09:00'];
  const d = new Date(now.getTime() + 30 * 60e3);
  if (d.getHours() >= 23 || today(d) !== t) return ['09:00'];
  const m = Math.ceil(d.getMinutes() / 5) * 5;
  const hh = m === 60 ? (d.getHours() + 1) % 24 : d.getHours();
  return [`${pad2(hh)}:${pad2(m === 60 ? 0 : m)}`];
}

// لو المهمة من غير تاريخ وفيه تذكير: التاريخ يبقى النهارده، ولو كل الأوقات عدّت يبقى بكرة
export function resolveDue(times, dueDate, nowMs = Date.now()) {
  if (dueDate && parseYMD(dueDate)) return dueDate;
  const t = today(new Date(nowMs));
  const p = parseYMD(t);
  const all = (cleanTimes(times) || []).map(parseHHMM).filter(Boolean);
  if (!all.length) return t;
  const passed = all.every((hm) => new Date(p.y, p.m - 1, p.d, hm.h, hm.m).getTime() <= nowMs);
  return passed ? addDays(t, 1) : t;
}
