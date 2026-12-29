// js/reminders.js
// التذكيرات: عنوان + موعد (تاريخ ووقت) + تكرار + تعليم كمكتمل.
// الموعد بيتخزن UTC ISO زي باقي أوقات التطبيق، والتحويل من/إلى حقل التاريخ والوقت المحلي هنا بس.

import * as db from './db.js';
import { uuid, today, isoMs, daysBetween, arNum } from './util.js';
import { save } from './rows.js';
import { validRecur } from './tasks.js';

const R = 'reminders';
const pad = (n) => String(n).padStart(2, '0');

// ---------- تحويل المواعيد ----------
export function localInputToISO(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function isoToLocalInput(iso) {
  const t = isoMs(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function defaultRemindInput() {
  const d = new Date();
  d.setMinutes(d.getMinutes() + 30, 0, 0);
  return isoToLocalInput(d.toISOString());
}

// تقديم الموعد بنفس الساعة بالتوقيت المحلي (مش بإضافة مللي ثانية، عشان التوقيت الصيفي)
export function advanceISO(iso, recur) {
  const t = isoMs(iso);
  const r = validRecur(recur);
  if (!Number.isFinite(t) || !r) return null;
  const d = new Date(t);
  const h = d.getHours();
  const mi = d.getMinutes();
  if (r.freq === 'daily') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + r.interval, h, mi, 0, 0).toISOString();
  if (r.freq === 'weekly') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * r.interval, h, mi, 0, 0).toISOString();
  const total = d.getMonth() + r.interval;
  const y = d.getFullYear() + Math.floor(total / 12);
  const mo = ((total % 12) + 12) % 12;
  const dim = new Date(y, mo + 1, 0).getDate();
  return new Date(y, mo, Math.min(d.getDate(), dim), h, mi, 0, 0).toISOString();
}

export function nextAfter(iso, recur, nowMs) {
  let cur = iso;
  for (let i = 0; i < 500; i++) {
    const next = advanceISO(cur, recur);
    if (!next) return null;
    if (isoMs(next) > nowMs) return next;
    cur = next;
  }
  return null;
}

// ---------- قراءة ----------
export async function allReminders() {
  return (await db.all(R)).filter((r) => !r.deleted);
}

export async function getReminder(id) {
  const r = await db.get(R, id);
  return r && !r.deleted ? r : null;
}

export function split(list, nowMs = Date.now()) {
  const open = list.filter((r) => !r.completed_at);
  const overdue = open.filter((r) => isoMs(r.remind_at) <= nowMs)
    .sort((a, b) => isoMs(b.remind_at) - isoMs(a.remind_at));
  const upcoming = open.filter((r) => isoMs(r.remind_at) > nowMs)
    .sort((a, b) => isoMs(a.remind_at) - isoMs(b.remind_at));
  const done = list.filter((r) => r.completed_at)
    .sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)));
  return { overdue, upcoming, done };
}

export async function upcoming(limit = 3, nowMs = Date.now()) {
  const { upcoming: up } = split(await allReminders(), nowMs);
  return up.slice(0, limit);
}

// ---------- كتابة ----------
function cleanTitle(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!t) throw new Error('اكتب عنوان التذكير.');
  return t;
}

function cleanReminder(fields, prev) {
  const title = fields.title !== undefined ? cleanTitle(fields.title) : (prev ? prev.title : cleanTitle(''));
  let remind_at;
  if (fields.remind_at !== undefined) {
    remind_at = fields.remind_at && isoMs(fields.remind_at) ? fields.remind_at : null;
    if (!remind_at) throw new Error('اختار تاريخ ووقت صحيحين.');
  } else if (prev) remind_at = prev.remind_at;
  else throw new Error('اختار تاريخ ووقت.');
  const recur = fields.recur !== undefined ? validRecur(fields.recur) : (prev ? prev.recur : null);
  return { title, remind_at, recur };
}

export async function addReminder(fields) {
  const clean = cleanReminder(fields, null);
  return save(R, { id: uuid(), ...clean, completed_at: null, deleted: false }, null);
}

export async function updateReminder(id, fields) {
  const prev = await getReminder(id);
  if (!prev) throw new Error('التذكير ده مش موجود.');
  return save(R, { ...prev, ...cleanReminder(fields, prev) }, prev);
}

export async function removeReminder(id) {
  const prev = await getReminder(id);
  if (!prev) return null;
  return save(R, { ...prev, deleted: true }, prev);
}

export async function restoreReminder(row) {
  if (!row) return null;
  return save(R, { ...row, deleted: false }, row);
}

// تعليم كمكتمل: المتكرر بيتقدّم للموعد الجاي، وغير المتكرر بيتقفل
export async function completeReminder(id) {
  const prev = await getReminder(id);
  if (!prev) throw new Error('التذكير ده مش موجود.');
  if (prev.recur) {
    const next = nextAfter(prev.remind_at, prev.recur, Date.now());
    const row = await save(R, { ...prev, remind_at: next || prev.remind_at, completed_at: null }, prev);
    return { row, next: next || null, recurring: true };
  }
  const row = await save(R, { ...prev, completed_at: new Date().toISOString() }, prev);
  return { row, next: null, recurring: false };
}

export async function uncompleteReminder(id) {
  const prev = await getReminder(id);
  if (!prev || !prev.completed_at) return prev;
  return save(R, { ...prev, completed_at: null }, prev);
}

// ---------- عرض المواعيد ----------
function clockOf(d) {
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  // نفس شكل الوقت في باقي التطبيق: أرقام عربية (٨:٠٠ ص)
  const mm = String(d.getMinutes()).padStart(2, '0').split('').map((x) => arNum(Number(x))).join('');
  return `${arNum(h12)}:${mm} ${h >= 12 ? 'م' : 'ص'}`;
}
const dateFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
const dateYearFmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });

export function fmtWhen(iso) {
  const t = isoMs(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const diff = daysBetween(today(), day);
  const tm = clockOf(d);
  if (diff === 0) return `النهارده ${tm}`;
  if (diff === 1) return `بكرة ${tm}`;
  if (diff === -1) return `امبارح ${tm}`;
  const fmt = d.getFullYear() === new Date().getFullYear() ? dateFmt : dateYearFmt;
  return `${fmt.format(d)} ${tm}`;
}

export function agoLabel(iso) {
  const t = isoMs(iso);
  if (!Number.isFinite(t)) return '';
  const mins = Math.floor((Date.now() - t) / 60000);
  if (mins < 1) return 'دلوقتي';
  if (mins < 60) return `فات موعده من ${arNum(mins)} دقيقة`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `فات موعده من ${arNum(hours)} ساعة`;
  const days = Math.floor(hours / 24);
  return `فات موعده من ${arNum(days)} يوم`;
}
