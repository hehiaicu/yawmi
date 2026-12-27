// js/backup.js
// تصدير كل البيانات JSON، استيراد بدمج آمن (عمره ما يمسح ولا يستبدل نسخة أحدث)،
// ونسخة محلية تلقائية كل أسبوع في قاعدة IndexedDB منفصلة.

import { TABLES, COLUMNS, DEFAULTS } from './schema.js';
import * as db from './db.js';
import { isoMs, isUuid, nowISO, today } from './util.js';

const FORMAT = 1;
const WEEK_MS = 7 * 86400e3;
const KEEP_SNAPSHOTS = 8;

async function collect() {
  const tables = {};
  for (const t of TABLES) tables[t] = await db.all(t);
  return tables;
}

function download(obj, name) {
  const blob = new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10e3);
}

export async function exportAll() {
  const data = { app: 'yawmi', format: FORMAT, exported_at: nowISO(), device_id: await db.deviceId(), tables: await collect() };
  const n = Object.values(data.tables).reduce((a, r) => a + r.length, 0);
  download(data, `yawmi-backup-${today()}.json`);
  return n;
}

// فحص صف مستورد: لازم يبقى id سليم ووقت تعديل سليم، والأعمدة المعروفة بس
function cleanRow(table, r) {
  if (!r || typeof r !== 'object') return null;
  if (!isUuid(r.id) || !Number.isFinite(isoMs(r.client_updated_at))) return null;
  const out = { ...(DEFAULTS[table] || {}) };
  for (const c of COLUMNS[table]) if (r[c] !== undefined) out[c] = r[c];
  out.deleted = !!r.deleted;
  out.updated_at = typeof r.updated_at === 'string' ? r.updated_at : null;
  out.user_id = null; // بيتحط من الحساب الحالي وقت الدفع
  if (typeof out.device_id !== 'string' || !out.device_id) out.device_id = 'import';
  return out;
}

// بيرجع { added, updated, skipped, invalid }
export async function importText(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('الملف مش JSON سليم.'); }
  if (!data || data.app !== 'yawmi' || !data.tables || typeof data.tables !== 'object') throw new Error('الملف ده مش نسخة احتياطية من «يومي».');
  if (data.format > FORMAT) throw new Error('النسخة دي معمولة من إصدار أحدث من التطبيق. حدّث التطبيق الأول.');
  const res = { added: 0, updated: 0, skipped: 0, invalid: 0 };
  for (const t of TABLES) {
    const rows = Array.isArray(data.tables[t]) ? data.tables[t] : [];
    if (!rows.length) continue;
    const touched = await db.tx([t, 'outbox'], 'readwrite', async (s) => {
      let n = 0;
      for (const raw of rows) {
        const r = cleanRow(t, raw);
        if (!r) { res.invalid++; continue; }
        const local = await db.req(s[t].get(r.id));
        if (local && isoMs(local.client_updated_at) >= isoMs(r.client_updated_at)) { res.skipped++; continue; }
        if (local) res.updated++; else res.added++;
        s[t].put(local ? { ...r, user_id: local.user_id, updated_at: local.updated_at } : r);
        s.outbox.put({ key: `${t}:${r.id}`, table: t, id: r.id, cua: r.client_updated_at, queued_at: nowISO(), error: null });
        n++;
      }
      return n;
    });
    if (touched) db.emitChange([t], true);
  }
  return res;
}

// ---------- النسخ الأسبوعية ----------
async function bdb(mode, fn) {
  const d = await db.openBackupDB();
  return new Promise((resolve, reject) => {
    const t = d.transaction(['snapshots'], mode);
    let out;
    Promise.resolve(fn(t.objectStore('snapshots'))).then((v) => { out = v; }, reject);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
  });
}

export async function listSnapshots() {
  const list = await bdb('readonly', (s) => db.req(s.getAll()));
  return list.map((x) => ({ id: x.id, created_at: x.created_at, rows: x.rows })).sort((a, b) => isoMs(b.created_at) - isoMs(a.created_at));
}

export async function makeSnapshot() {
  const tables = await collect();
  const rows = Object.values(tables).reduce((a, r) => a + r.length, 0);
  const snap = { id: nowISO(), created_at: nowISO(), rows, data: { app: 'yawmi', format: FORMAT, exported_at: nowISO(), device_id: await db.deviceId(), tables } };
  await bdb('readwrite', async (s) => {
    s.put(snap);
    // بنحتفظ بآخر ٨ نسخ (شهرين) عشان المساحة ماتتملاش. النسخ دي نسخ إضافية من بيانات موجودة.
    const all = (await db.req(s.getAll())).sort((a, b) => isoMs(b.created_at) - isoMs(a.created_at));
    for (const old of all.slice(KEEP_SNAPSHOTS)) s.delete(old.id);
  });
  await db.metaSet('last_snapshot_at', snap.created_at);
  return snap;
}

export async function weeklySnapshotIfDue() {
  const last = await db.metaGet('last_snapshot_at');
  const t = isoMs(last);
  if (Number.isFinite(t) && Date.now() - t < WEEK_MS) return null;
  const total = (await Promise.all(TABLES.map((x) => db.count(x)))).reduce((a, b) => a + b, 0);
  if (!total) return null; // مفيش بيانات لسه
  return makeSnapshot();
}

export async function downloadSnapshot(id) {
  const snap = await bdb('readonly', (s) => db.req(s.get(id)));
  if (!snap) throw new Error('النسخة دي مش موجودة.');
  download(snap.data, `yawmi-auto-${snap.created_at.slice(0, 10)}.json`);
}
