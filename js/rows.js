// js/rows.js
// مساعد كتابة مشترك: كل صف بياخد وقت تعديل جديد (client_updated_at) وبيتحفظ هو وطلب مزامنته مع بعض.
// نفس القاعدة اللي في js/tasks.js، مستخدمة في كل الجداول الجديدة.

import * as db from './db.js';
import { nextStamp, nowISO } from './util.js';

let dev = null;

export async function stamp(row, prev) {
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

// يحفظ صف واحد. prev = النسخة القديمة (لو فيه) عشان الأوقات الأصلية تتحفظ.
export async function save(table, row, prev) {
  const r = await stamp(row, prev || null);
  await db.saveLocal(table, [r]);
  return r;
}

// يحفظ مجموعة صفوف في نفس الجدول في خطوة واحدة.
export async function saveMany(table, pairs) {
  if (!pairs.length) return [];
  const rows = [];
  for (const [row, prev] of pairs) rows.push(await stamp(row, prev || null));
  await db.saveLocal(table, rows);
  return rows;
}
