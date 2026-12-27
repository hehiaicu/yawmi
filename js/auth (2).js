// js/auth.js
// الدخول بـSupabase Auth عن طريق REST مباشرة (من غير مكتبة). إيميل + باسورد.
// افتراض: الإيميل + باسورد أبسط وأضمن من magic link في تطبيق متثبت (اللينك بيفتح في المتصفح مش في التطبيق).

import { CONFIG, baseUrl, configReady } from './config.js';
import { metaGet, metaSet, metaDel } from './db.js';

export class AuthError extends Error {
  constructor(msg, kind) { super(msg); this.kind = kind; } // kind: 'offline' | 'invalid' | 'server'
}

const listeners = new Set();
export function onAuth(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(s) { for (const fn of listeners) { try { fn(s); } catch (e) { console.error(e); } } }

let session = null; // { access_token, refresh_token, expires_at (ثواني), user: {id, email} }
let loaded = false;
let refreshing = null;

export async function loadSession() {
  if (!loaded) { session = (await metaGet('session')) || null; loaded = true; }
  return session;
}
export const currentUser = () => (session ? session.user : null);

function translate(status, body) {
  const m = String((body && (body.error_description || body.msg || body.message || body.error)) || '').toLowerCase();
  if (m.includes('invalid login credentials')) return 'الإيميل أو الباسورد غلط.';
  if (m.includes('email not confirmed')) return 'لسه ماأكدتش الإيميل. افتح الرسالة اللي جاتلك من Supabase واضغط على رابط التأكيد، وبعدين ادخل.';
  if (m.includes('already registered') || m.includes('already exists')) return 'الإيميل ده عليه حساب بالفعل — استخدم «دخول».';
  if (m.includes('password') && (m.includes('6') || m.includes('short') || m.includes('weak'))) return 'الباسورد ضعيف أو قصير. استخدم ٨ حروف على الأقل.';
  if (m.includes('rate limit') || status === 429) return 'محاولات كتير ورا بعض. استنى دقيقة وجرّب تاني.';
  if (m.includes('signups not allowed') || m.includes('signup is disabled')) return 'إنشاء حسابات جديدة مقفول في إعدادات Supabase.';
  if (m.includes('invalid refresh token') || m.includes('refresh token not found') || m.includes('already used')) return 'الجلسة انتهت. سجل دخول تاني — بياناتك المحلية محفوظة.';
  return `السيرفر رفض الطلب (${status})${m ? ': ' + m : ''}`;
}

async function call(path, body, token) {
  if (!configReady()) throw new AuthError('بيانات Supabase مش متظبطة في js/config.js', 'server');
  let res;
  try {
    res = await fetch(baseUrl() + '/auth/v1' + path, {
      method: 'POST',
      headers: {
        apikey: CONFIG.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(body || {}),
    });
  } catch {
    throw new AuthError('مفيش اتصال بالنت أو بالسيرفر.', 'offline');
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) throw new AuthError(translate(res.status, json), res.status >= 500 ? 'server' : 'invalid');
  return json;
}

async function store(j) {
  if (!j || !j.access_token || !j.user) throw new AuthError('رد غير متوقع من السيرفر.', 'server');
  const expires_at = j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600);
  session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at, user: { id: j.user.id, email: j.user.email } };
  await metaSet('session', session);
  emit(session);
  return session;
}

export async function signIn(email, password) {
  return store(await call('/token?grant_type=password', { email, password }));
}

// بيرجع { session } لو التأكيد بالإيميل مقفول، أو { needsConfirm: true }
export async function signUp(email, password) {
  const j = await call('/signup', { email, password });
  if (j && j.access_token) return { session: await store(j) };
  return { needsConfirm: true };
}

export async function signOut() {
  const s = session;
  session = null;
  await metaDel('session');
  emit(null);
  if (s) { try { await call('/logout', {}, s.access_token); } catch {} }
}

// توكن صالح للطلب. بيجدد قبل ما يخلص بدقيقة. التجديد واحد بس في نفس الوقت.
export async function accessToken(force = false) {
  await loadSession();
  if (!session) return null;
  const left = session.expires_at - Date.now() / 1000;
  if (!force && left > 60) return session.access_token;
  if (!refreshing) {
    const rt = session.refresh_token;
    refreshing = call('/token?grant_type=refresh_token', { refresh_token: rt })
      .then(store)
      .catch(async (e) => {
        // الجلسة نفسها اترفضت (مش مشكلة نت) → نطلب دخول تاني. البيانات المحلية مابتتلمسش.
        if (e.kind === 'invalid' && session && session.refresh_token === rt) {
          session = null; await metaDel('session'); emit(null);
        }
        throw e;
      })
      .finally(() => { refreshing = null; });
  }
  const s = await refreshing;
  return s.access_token;
}
