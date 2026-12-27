// js/db.js
// التخزين المحلي في IndexedDB. كل تعديل محلي بيتكتب هو وطلب المزامنة بتاعه في نفس الـtransaction:
// يا الاتنين يتحفظوا يا ولا واحد — فمفيش تعديل يتحفظ ويتنسي من الطابور.

import { TABLES } from './schema.js';
import { uuid, nowISO, isoMs } from './util.js';

const DB_NAME = 'yawmi';
const DB_VERSION = 3;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const t of TABLES) {
        if (!db.objectStoreNames.contains(t)) db.createObjectStore(t, { keyPath: 'id' });
      }
      // طابور المزامنة: مفتاح واحد لكل صف، فتعديلات كتير على نفس الصف = دفعة واحدة
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      // كاش مواقيت الصلاة (مرحلة ٤) — محلي بس
      if (!db.objectStoreNames.contains('prayer_cache')) db.createObjectStore('prayer_cache', { keyPath: 'day' });
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = () => { db.close(); dbp = null; };
      resolve(db);
    };
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('التطبيق مفتوح في تاب تاني بنسخة أقدم — اقفل التابات التانية وافتح تاني.'));
  });
  return dbp;
}

export const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// يشغّل fn جوه transaction ويستنى لحد ما يتقفل فعلاً (complete) مش بس لحد ما fn تخلص
export async function tx(stores, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const s = {};
    for (const n of stores) s[n] = t.objectStore(n);
    let out;
    Promise.resolve().then(() => fn(s, t)).then((v) => { out = v; }, (e) => { try { t.abort(); } catch {} reject(e); });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('اتلغت عملية التخزين'));
  });
}

export const get = (store, id) => tx([store], 'readonly', (s) => req(s[store].get(id)));
export const all = (store) => tx([store], 'readonly', (s) => req(s[store].getAll()));
export const count = (store) => tx([store], 'readonly', (s) => req(s[store].count()));

// ---------- meta ----------
export const metaGet = async (k) => { const r = await get('meta', k); return r ? r.v : undefined; };
export const metaSet = (k, v) => tx(['meta'], 'readwrite', (s) => req(s.meta.put({ k, v })));
export const metaDel = (k) => tx(['meta'], 'readwrite', (s) => req(s.meta.delete(k)));

export async function deviceId() {
  let id = await metaGet('device_id');
  if (!id) { id = uuid(); await metaSet('device_id', id); }
  return id;
}

// ---------- أحداث التغيير ----------
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
// local = true لو التغيير من المستخدم على الجهاز ده (بيشغّل المزامنة)، false لو جاي من السحابة
export function emitChange(tables, local) { for (const fn of listeners) { try { fn(tables, local); } catch (e) { console.error(e); } } }

// ---------- كتابة محلية + طابور ----------
// rows لازم يكون عليها client_updated_at جديد (من nextStamp)
export async function saveLocal(table, rows) {
  if (!rows.length) return;
  await tx([table, 'outbox'], 'readwrite', (s) => {
    for (const r of rows) {
      s[table].put(r);
      s.outbox.put({ key: `${table}:${r.id}`, table, id: r.id, cua: r.client_updated_at, queued_at: nowISO(), error: null });
    }
  });
  emitChange([table], true);
}

// دمج صفوف جاية من السيرفر (سحب أو رد الدفع). القاعدة:
//  - صف مش موجود محليًا → يتحط
//  - السيرفر أحدث → يتحط، وأي طلب دفع أقدم ليه يتشال (اتغطى)
//  - نفس النسخة → نحدّث بيانات السيرفر بس، ولو الطابور مستني نفس النسخة يبقى خلاص اتسلمت
//  - المحلي أحدث → المحلي يفضل، ونتأكد إنه في الطابور
// عمره ما بيمسح صف محلي.
export async function mergeRemote(table, rows) {
  if (!rows.length) return 0;
  let changed = 0;
  await tx([table, 'outbox'], 'readwrite', async (s) => {
    for (const r of rows) {
      const key = `${table}:${r.id}`;
      const [local, ob] = await Promise.all([req(s[table].get(r.id)), req(s.outbox.get(key))]);
      const rc = isoMs(r.client_updated_at);
      if (!local) { s[table].put(r); changed++; if (ob) s.outbox.delete(key); continue; }
      const lc = isoMs(local.client_updated_at);
      if (rc > lc) {
        s[table].put(r); changed++;
        if (ob) s.outbox.delete(key);
      } else if (rc === lc) {
        s[table].put({ ...local, updated_at: r.updated_at, user_id: r.user_id, created_at: r.created_at });
        if (ob && isoMs(ob.cua) === rc) s.outbox.delete(key);
      } else if (!ob) {
        s.outbox.put({ key, table, id: r.id, cua: local.client_updated_at, queued_at: nowISO(), error: null });
      }
    }
  });
  if (changed) emitChange([table], false);
  return changed;
}

// ---------- نسخ احتياطية محلية (قاعدة منفصلة) ----------
let bdbp = null;
export function openBackupDB() {
  if (bdbp) return bdbp;
  bdbp = new Promise((resolve, reject) => {
    const r = indexedDB.open('yawmi-backups', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('snapshots', { keyPath: 'id' }); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return bdbp;
}
