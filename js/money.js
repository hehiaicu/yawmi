// js/money.js
// المالية: عمليات دخل ومصروف بالقرش (أعداد صحيحة). مفيش float في أي حساب أو إدخال.
//  - الإدخال بيتحول لعدد صحيح بالقروش من نص (regex)، مش بـparseFloat.
//  - كل عرض بيتكوّن من عدد صحيح (÷100 بالقسمة الصحيحة)، فمفيش 0.30000000000000004.

import * as db from './db.js';
import { uuid, today, addDays, parseYMD } from './util.js';
import { save } from './rows.js';

const TX = 'transactions';
const C = 'categories';

export const KINDS = [
  { v: 'income', label: 'دخل' },
  { v: 'expense', label: 'مصروف' },
];
export const kindLabel = (k) => (k === 'income' ? 'دخل' : 'مصروف');

// ---------- الأرقام ----------
const AR_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;
function toAsciiDigits(s) {
  return String(s).replace(AR_DIGITS, (ch) => {
    const c = ch.charCodeAt(0);
    return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
  });
}

// نص المستخدم → قروش (عدد صحيح). بيرمي رسالة عربية واضحة لو النص مش مبلغ سليم.
export function parseAmount(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) throw new Error('اكتب المبلغ.');
  s = s.replace(/٫/g, '.').replace(/[٬,\s]/g, ''); // الفاصلة العشرية العربية، وفواصل الآلاف
  s = toAsciiDigits(s);
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error('المبلغ لازم يكون رقم، وبأقصى رقمين بعد العلامة (زي 12.50).');
  const [intPart, fracPart = ''] = s.split('.');
  if (intPart.length > 12) throw new Error('المبلغ كبير زيادة.');
  const piasters = Number(intPart) * 100 + Number((fracPart + '00').slice(0, 2));
  if (!Number.isSafeInteger(piasters) || piasters <= 0) throw new Error('المبلغ لازم يكون أكبر من صفر.');
  if (piasters > 100000000000) throw new Error('المبلغ أكبر من الحد المسموح.');
  return piasters;
}

const intFmt = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 0 });
const twoFmt = new Intl.NumberFormat('ar-EG', { minimumIntegerDigits: 2, useGrouping: false });

// قروش → نص للعرض (بالجنيه، رقمين عشريين دايمًا، بأرقام عربية زي باقي التطبيق)
export function formatPiasters(p, opts = {}) {
  const n = Math.trunc(Number(p) || 0);
  const neg = n < 0;
  const a = Math.abs(n);
  const whole = Math.floor(a / 100);
  const frac = a % 100;
  const body = intFmt.format(whole) + '٫' + twoFmt.format(frac);
  return (neg ? '−' : (opts.sign && n > 0 ? '+' : '')) + body + (opts.currency ? ' ج.م' : '');
}

// نفس الرقم بالحروف اللي بتتحفظ في الحقل لما تفتح عملية للتعديل (ASCII، عشان ينفع يتعدّل)
export function piastersToInput(p) {
  const n = Math.trunc(Number(p) || 0);
  const a = Math.abs(n);
  return String(Math.floor(a / 100)) + '.' + String(a % 100).padStart(2, '0');
}

// ---------- الفترة ----------
export const PERIODS = [
  { v: 'day', label: 'يومي' },
  { v: 'month', label: 'شهري' },
  { v: 'custom', label: 'مخصص' },
];

const p2 = (n) => String(n).padStart(2, '0');

export function monthBounds(monthStr) {
  const m = /^(\d{4})-(\d{2})$/.exec(monthStr || '');
  const now = new Date();
  const y = m ? +m[1] : now.getFullYear();
  const mo = m ? +m[2] : now.getMonth() + 1;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from: `${y}-${p2(mo)}-01`, to: `${y}-${p2(mo)}-${p2(last)}` };
}

export function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
}

export function shiftMonth(monthStr, delta) {
  const b = monthBounds(monthStr);
  const p = parseYMD(b.from);
  const total = p.m - 1 + delta;
  const y = p.y + Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12 + 1;
  return `${y}-${p2(m)}`;
}

export function periodBounds(state) {
  if (state.period === 'day') {
    const d = parseYMD(state.day) ? state.day : today();
    return { from: d, to: d };
  }
  if (state.period === 'custom') {
    const from = parseYMD(state.from) ? state.from : today();
    const to = parseYMD(state.to) ? state.to : from;
    return from <= to ? { from, to } : { from: to, to: from };
  }
  return monthBounds(state.month);
}

export const inPeriod = (t, b) => t.occurred_on >= b.from && t.occurred_on <= b.to;

// ---------- الحسابات ----------
export function summarize(list) {
  let income = 0;
  let expense = 0;
  for (const t of list) {
    const a = Number(t.amount_piasters) || 0;
    if (t.kind === 'income') income += a; else expense += a;
  }
  return { income, expense, net: income - expense };
}

export function byCategory(list, cats, kind) {
  const totals = new Map();
  for (const t of list) {
    if (kind && t.kind !== kind) continue;
    const k = t.category_id || '';
    totals.set(k, (totals.get(k) || 0) + (Number(t.amount_piasters) || 0));
  }
  const names = new Map(cats.map((c) => [c.id, c.name]));
  return [...totals.entries()]
    .map(([id, total]) => ({ id, name: names.get(id) || 'بدون تصنيف', total, kind }))
    .sort((a, b) => b.total - a.total);
}

// ---------- العمليات ----------
export async function allTx() {
  return (await db.all(TX)).filter((t) => !t.deleted)
    .sort((a, b) => b.occurred_on.localeCompare(a.occurred_on) || String(b.created_at).localeCompare(String(a.created_at)));
}

export async function getTx(id) {
  const t = await db.get(TX, id);
  return t && !t.deleted ? t : null;
}

function cleanTx(fields, prev) {
  const kind = fields.kind === 'income' || fields.kind === 'expense' ? fields.kind : (prev ? prev.kind : 'expense');
  let amount;
  if (fields.amount_piasters !== undefined) {
    amount = Math.trunc(Number(fields.amount_piasters));
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('المبلغ لازم يكون أكبر من صفر.');
    if (amount > 100000000000) throw new Error('المبلغ أكبر من الحد المسموح.');
  } else if (prev) amount = prev.amount_piasters;
  else throw new Error('اكتب المبلغ.');
  const occurred = fields.occurred_on !== undefined ? fields.occurred_on : (prev ? prev.occurred_on : today());
  if (!parseYMD(occurred)) throw new Error('اختار تاريخ صحيح.');
  const note = String(fields.note !== undefined ? fields.note : (prev ? prev.note : '')).slice(0, 500);
  const category_id = fields.category_id !== undefined ? (fields.category_id || null) : (prev ? prev.category_id : null);
  return { kind, amount_piasters: amount, category_id, occurred_on: occurred, note };
}

export async function addTx(fields) {
  const clean = cleanTx(fields, null);
  return save(TX, { id: uuid(), ...clean, deleted: false }, null);
}

export async function updateTx(id, fields) {
  const prev = await getTx(id);
  if (!prev) throw new Error('العملية دي مش موجودة.');
  return save(TX, { ...prev, ...cleanTx(fields, prev) }, prev);
}

export async function removeTx(id) {
  const prev = await getTx(id);
  if (!prev) return null;
  return save(TX, { ...prev, deleted: true }, prev);
}

export async function restoreTx(row) {
  if (!row) return null;
  return save(TX, { ...row, deleted: false }, row);
}

// ---------- تصنيفات المالية ----------
export async function moneyCategories() {
  return (await db.all(C)).filter((c) => !c.deleted && (c.kind === 'income' || c.kind === 'expense'))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ar'));
}

function cleanCatName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!n) throw new Error('اكتب اسم التصنيف.');
  return n;
}

export async function addMoneyCategory(kind, name) {
  if (kind !== 'income' && kind !== 'expense') throw new Error('نوع التصنيف غلط.');
  const n = cleanCatName(name);
  const list = await moneyCategories();
  const dup = list.find((c) => c.kind === kind && c.name === n);
  if (dup) return dup;
  const max = list.reduce((m, c) => Math.max(m, c.sort_order || 0), 0);
  return save(C, { id: uuid(), kind, name: n, color: null, sort_order: max + 1, deleted: false }, null);
}

export async function renameCategory(id, name) {
  const prev = await db.get(C, id);
  if (!prev || prev.deleted) throw new Error('التصنيف ده مش موجود.');
  const n = cleanCatName(name);
  return save(C, { ...prev, name: n }, prev);
}

export async function categoryUsage(id) {
  return (await allTx()).filter((t) => t.category_id === id).length;
}

export async function removeCategory(id) {
  const prev = await db.get(C, id);
  if (!prev || prev.deleted) return null;
  return save(C, { ...prev, deleted: true }, prev);
}

export async function getCategory(id) {
  const c = await db.get(C, id);
  return c && !c.deleted ? c : null;
}

// الفترة السابقة/التالية لزرار التنقل في الشاشة
export function shiftPeriod(state, delta) {
  if (state.period === 'day') return { ...state, day: addDays(parseYMD(state.day) ? state.day : today(), delta) };
  if (state.period === 'month') return { ...state, month: shiftMonth(state.month, delta) };
  return state;
}
