// js/config.js
// بيانات مشروع Supabase بتاعك. الاتنين من Supabase → Project Settings → API.
// الـanon key آمن في الواجهة لأن RLS بيقفل كل جدول على صاحبه. ممنوع تحط service_role هنا.
export const CONFIG = {
  SUPABASE_URL: 'https://qwviwocjerxqdyovhgnz.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_h2Re9_E7rXhJFZukfK_9gQ_Z_v6nKxG',
};

export function baseUrl() {
  return CONFIG.SUPABASE_URL.trim().replace(/\/+$/, '');
}

function keyRole(key) {
  if (key.startsWith('sb_secret_')) return 'service_role';
  if (key.startsWith('sb_publishable_')) return 'anon';
  const parts = key.split('.');
  if (parts.length !== 3) return '';
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(json).role || '';
  } catch { return ''; }
}

// بيرجع '' لو الإعداد سليم، أو رسالة بالمشكلة
export function configError() {
  const url = baseUrl();
  const key = CONFIG.SUPABASE_ANON_KEY.trim();
  if (!url || !key) return 'لسه ماتحطش بيانات Supabase في ملف js/config.js — التطبيق شغال على الجهاز بس من غير مزامنة.';
  const cloud = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url);
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url);
  if (!cloud && !local) return 'رابط Supabase في js/config.js شكله غلط. لازم يبقى https://xxxx.supabase.co';
  if (keyRole(key) === 'service_role') return 'المفتاح اللي في js/config.js هو service_role — ده ممنوع في الواجهة. حط مفتاح anon بداله وغيّر الـservice_role من Supabase فورًا.';
  return '';
}

export function configReady() {
  return configError() === '';
}
