// js/prefs.js
// إعدادات بتتزامن بين الأجهزة، محفوظة في جدول settings (مفتاح واحد = صف واحد، والـid ثابت من اسم المفتاح).

import * as db from './db.js';
import { stableId } from './util.js';
import { save } from './rows.js';

const T = 'settings';
const idOf = (key) => stableId(`setting:${key}`);

export async function getPref(key, fallback = null) {
  const r = await db.get(T, await idOf(key));
  if (!r || r.deleted) return fallback;
  if (r.value === undefined || r.value === null) return fallback;
  return r.value;
}

// ممنوع تخزين null: العمود في السيرفر not null. لو محتاج «مسح» قيمة استخدم clearPref.
export async function setPref(key, value) {
  if (value === undefined || value === null) throw new Error('قيمة الإعداد مينفعش تكون فاضية.');
  const id = await idOf(key);
  const prev = await db.get(T, id);
  return save(T, { ...(prev || {}), id, key, value, deleted: false }, prev || null);
}

export async function clearPref(key) {
  const id = await idOf(key);
  const prev = await db.get(T, id);
  if (!prev || prev.deleted) return null;
  return save(T, { ...prev, deleted: true }, prev);
}

export async function allPrefs() {
  const rows = await db.all(T);
  const out = {};
  for (const r of rows) if (!r.deleted) out[r.key] = r.value;
  return out;
}
