// js/sync.js
// المزامنة: سحب التغييرات من السحابة (delta بـupdated_at) → دمج صف بصف → دفع طابور المحلي.
// القاعدة الأساسية: السحب عمره ما يمسح أو يستبدل صف محلي أحدث (شوف mergeRemote في db.js).
// السحابة فاضية؟ مفيش حاجة بتتسحب، والمحلي كله بيتدفع.

import { CONFIG, baseUrl, configError } from './config.js';
import { TABLES, PUSH_ORDER, toServerRow, fromServerRow } from './schema.js';
import * as db from './db.js';
import { accessToken, currentUser, loadSession } from './auth.js';
import { isoMs, nowISO } from './util.js';

const PAGE = 500;            // صفوف في كل طلب سحب
const PUSH_BATCH = 200;      // صفوف في كل طلب دفع
const OVERLAP_MS = 2 * 60e3; // بنسحب من قبل آخر مؤشر بدقيقتين عشان مايفوتناش صف اتكتب في نفس اللحظة
const BACKOFF = [5, 15, 30, 60, 120, 300].map((s) => s * 1000);

export class SyncError extends Error {
  constructor(msg, kind) { super(msg); this.kind = kind; } // offline | nologin | server | reject | stuck
}

// ---------- الحالة اللي بتظهر للمستخدم ----------
const state = { status: 'idle', pending: 0, failed: 0, lastOk: null, error: '' };
const listeners = new Set();
export const getState = () => ({ ...state });
export function onState(fn) { listeners.add(fn); fn(getState()); return () => listeners.delete(fn); }
function set(p) {
  Object.assign(state, p);
  const s = getState();
  for (const fn of listeners) { try { fn(s); } catch (e) { console.error(e); } }
}

async function refreshPending() {
  const ob = await db.all('outbox');
  set({ pending: ob.length, failed: ob.filter((o) => o.error).length });
}

// ---------- طلبات PostgREST ----------
function pgMessage(status, j) {
  const code = j && j.code;
  const msg = (j && (j.message || j.hint || j.details)) || '';
  if (code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(msg)) return 'جداول قاعدة البيانات مش موجودة. شغّل ملف supabase/schema.sql في Supabase → SQL Editor.';
  if (code === '42501' || status === 403) return 'السيرفر رفض الصلاحية (RLS). اتأكد إن schema.sql اتشغل كامل.';
  if (code === '23514') return 'صف مخالف لقواعد البيانات: ' + msg;
  if (code === '22P02' || code === '22007' || code === '22008') return 'قيمة بشكل غلط في صف: ' + msg;
  if (status === 413) return 'الطلب كبير زيادة.';
  if (status >= 500) return `مشكلة في السيرفر (${status}). هنعيد المحاولة تلقائيًا.`;
  return `السيرفر رفض الطلب (${status})${msg ? ': ' + msg : ''}`;
}

async function api(path, opts = {}, retried = false) {
  let token;
  try { token = await accessToken(retried); }
  catch (e) {
    if (e.kind === 'offline') throw new SyncError('مفيش نت — التعديلات محفوظة على الجهاز وهتتبعت أول ما النت يرجع.', 'offline');
    throw new SyncError(e.message, 'nologin');
  }
  if (!token) throw new SyncError('الجلسة انتهت. سجل دخول تاني من الإعدادات — بياناتك المحلية محفوظة.', 'nologin');
  let res;
  try {
    res = await fetch(baseUrl() + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: {
        apikey: CONFIG.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(opts.prefer ? { Prefer: opts.prefer } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new SyncError('مفيش نت — التعديلات محفوظة على الجهاز وهتتبعت أول ما النت يرجع.', 'offline');
  }
  if (res.status === 401 && !retried) return api(path, opts, true);
  const text = await res.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    if (res.status === 401) throw new SyncError('الجلسة انتهت. سجل دخول تاني من الإعدادات — بياناتك المحلية محفوظة.', 'nologin');
    throw new SyncError(pgMessage(res.status, j), res.status >= 500 || res.status === 429 ? 'server' : 'reject');
  }
  return j;
}

// ---------- السحب ----------
async function pull(table) {
  const ck = 'cursor:' + table;
  const cursor = await db.metaGet(ck);
  let since = cursor ? new Date(isoMs(cursor) - OVERLAP_MS).toISOString() : null;
  let maxIso = cursor || null;
  let prevLast = null;
  for (;;) {
    let q = `${table}?select=*&order=updated_at.asc,id.asc&limit=${PAGE}`;
    if (since) q += '&updated_at=gte.' + encodeURIComponent(since);
    const rows = await api(q);
    if (!Array.isArray(rows)) throw new SyncError('رد غير متوقع من السيرفر.', 'server');
    if (rows.length) await db.mergeRemote(table, rows.map((r) => fromServerRow(table, r)));
    for (const r of rows) if (!maxIso || isoMs(r.updated_at) > isoMs(maxIso)) maxIso = r.updated_at;
    if (rows.length < PAGE) break;
    const last = rows[rows.length - 1].updated_at;
    if (last === prevLast) throw new SyncError('المزامنة وقفت عند نفس النقطة — كلمني بالرسالة دي.', 'stuck');
    prevLast = last;
    since = last; // نفس اللحظة بتتسحب تاني، والدمج بيتجاهل المكرر
  }
  if (maxIso && maxIso !== cursor) await db.metaSet(ck, maxIso);
}

// ---------- الدفع ----------
async function markFailed(table, row, msg) {
  await db.tx(['outbox'], 'readwrite', async (s) => {
    const key = `${table}:${row.id}`;
    const ob = await db.req(s.outbox.get(key));
    if (ob && isoMs(ob.cua) === isoMs(row.client_updated_at)) s.outbox.put({ ...ob, error: msg });
  });
}

async function pushTable(table, entries, userId, report) {
  for (let i = 0; i < entries.length; i += PUSH_BATCH) {
    const chunk = entries.slice(i, i + PUSH_BATCH);
    const rows = await db.tx([table, 'outbox'], 'readwrite', async (s) => {
      const out = [];
      for (const e of chunk) {
        const r = await db.req(s[table].get(e.id));
        if (r) out.push(r); else s.outbox.delete(e.key); // مفيش صف يتبعت
      }
      return out;
    });
    if (!rows.length) continue;

    const send = async (list) => {
      const payload = list.map((r) => toServerRow(table, r, userId));
      const back = await api(`${table}?on_conflict=id`, {
        method: 'POST', body: payload, prefer: 'resolution=merge-duplicates,return=representation',
      });
      const got = Array.isArray(back) ? back : [];
      await db.mergeRemote(table, got.map((r) => fromServerRow(table, r)));
      // صف مرجعش = السيرفر عنده نسخة أحدث وتجاهل نسختنا → نجيب الأحدث فورًا
      const ids = new Set(got.map((r) => r.id));
      const older = list.filter((r) => !ids.has(r.id)).map((r) => r.id);
      if (older.length) {
        const fresh = await api(`${table}?select=*&id=in.(${older.join(',')})`);
        await db.mergeRemote(table, (fresh || []).map((r) => fromServerRow(table, r)));
      }
    };

    try {
      await send(rows);
    } catch (e) {
      if (e.kind !== 'reject') throw e;
      // صف واحد بايظ مايوقفش الباقي: نبعت واحد واحد ونعلّم اللي اترفض (ويفضل محفوظ في الطابور)
      for (const r of rows) {
        try { await send([r]); }
        catch (e2) {
          if (e2.kind !== 'reject') throw e2;
          report.failed++; report.msg = e2.message;
          await markFailed(table, r, e2.message);
        }
      }
    }
  }
}

async function push(userId) {
  const ob = await db.all('outbox');
  const report = { failed: 0, msg: '' };
  if (!ob.length) return report;
  const byTable = {};
  for (const e of ob) (byTable[e.table] = byTable[e.table] || []).push(e);
  for (const t of PUSH_ORDER) if (byTable[t]) await pushTable(t, byTable[t], userId, report);
  return report;
}

// ---------- الدورة ----------
let running = null;
let again = false;
let timer = null;
let retryTimer = null;
let backoffIdx = 0;

export function schedule(ms = 1200) {
  clearTimeout(timer);
  timer = setTimeout(() => { syncNow(); }, ms);
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  const ms = BACKOFF[Math.min(backoffIdx, BACKOFF.length - 1)];
  backoffIdx++;
  retryTimer = setTimeout(() => { syncNow(); }, ms);
}

export function syncNow() {
  if (running) { again = true; return running; }
  running = (async () => {
    do { again = false; await cycle(); } while (again);
  })().finally(() => { running = null; });
  return running;
}

// يمسح مؤشرات السحب فالدورة الجاية تسحب كل حاجة من الأول (آمن: الدمج مابيمسحش محلي)
export async function fullResync() {
  for (const t of TABLES) await db.metaDel('cursor:' + t);
  return syncNow();
}

async function cycle() {
  await refreshPending();
  const ce = configError();
  if (ce) { set({ status: 'noconfig', error: ce }); return; }

  // مفيش نت: ده أهم من حالة الحساب — التطبيق بيشتغل على الجهاز زي ما هو
  if (navigator.onLine === false) {
    set({ status: 'offline', error: 'مفيش نت — التعديلات محفوظة على الجهاز وهتتبعت أول ما النت يرجع.' });
    scheduleRetry();
    return;
  }

  await loadSession();
  const user = currentUser();
  if (!user) { set({ status: 'nologin', error: 'سجل دخول من الإعدادات عشان بياناتك تتزامن بين أجهزتك.' }); return; }

  const owner = await db.metaGet('owner_user_id');
  if (owner && owner !== user.id) {
    set({ status: 'blocked', error: 'البيانات اللي على الجهاز ده تبع حساب تاني. سجل دخول بالحساب الأصلي — مفيش حاجة اتبعتت عشان البيانات ماتختلطش.' });
    return;
  }
  if (!owner) {
    await db.metaSet('owner_user_id', user.id);
    for (const t of TABLES) await db.metaDel('cursor:' + t);
  }

  set({ status: 'syncing', error: '' });
  try {
    for (const t of TABLES) await pull(t);
    const r = await push(user.id);
    await refreshPending();
    backoffIdx = 0;
    clearTimeout(retryTimer);
    const lastOk = nowISO();
    await db.metaSet('last_sync_ok', lastOk);
    if (r.failed) {
      set({ status: 'error', lastOk, error: `${r.failed} تعديل السيرفر رفضه: ${r.msg} — التعديلات دي لسه محفوظة على الجهاز.` });
    } else if (state.failed) {
      set({ status: 'error', lastOk, error: `${state.failed} تعديل متعلّق من محاولة قبل كده — محفوظين على الجهاز.` });
    } else {
      set({ status: 'ok', lastOk, error: '' });
    }
  } catch (e) {
    await refreshPending();
    const kind = e instanceof SyncError ? e.kind : 'server';
    const msg = e instanceof SyncError ? e.message : 'خطأ غير متوقع في المزامنة: ' + (e && e.message ? e.message : e);
    set({ status: kind === 'offline' ? 'offline' : kind === 'nologin' ? 'nologin' : 'error', error: msg });
    if (kind !== 'nologin') scheduleRetry();
  }
}

export async function initSync() {
  state.lastOk = (await db.metaGet('last_sync_ok')) || null;
  window.addEventListener('online', () => { backoffIdx = 0; syncNow(); });
  window.addEventListener('offline', () => set({ status: 'offline', error: 'مفيش نت — التعديلات محفوظة على الجهاز وهتتبعت أول ما النت يرجع.' }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60e3);
  db.onChange((tables, local) => { if (local) { refreshPending(); schedule(); } });
  return syncNow();
}
