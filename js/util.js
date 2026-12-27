// js/util.js
// أدوات عامة: معرّفات، أوقات، تواريخ. ممنوع Date.parse هنا — كل التحويل بـregex صريح.

const pad = (n) => String(n).padStart(2, '0');

// ---------- المعرفات ----------
export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return fmtUuid(b);
}

function fmtUuid(b) {
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// معرّف ثابت من نص: نفس النص على أي جهاز = نفس الـuuid. بيمنع الصفوف المكررة
// لما جهازين يولّدوا نفس الحاجة وهما أوفلاين (زي النسخة الجاية من مهمة متكررة).
export async function stableId(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('yawmi:' + text)));
  const b = d.slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80; // version 8 (مخصص)
  b[8] = (b[8] & 0x3f) | 0x80;
  return fmtUuid(b);
}

export const isUuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

// ---------- الأوقات (UTC ISO) ----------
export const nowISO = () => new Date().toISOString();

// يحوّل ISO فيه منطقة زمنية (Z أو +hh:mm) لملي ثانية. بيقبل كسور الثانية لأي عدد أرقام
// (Postgres بيرجع ميكروثانية). أي نص من غير منطقة زمنية بيرجع NaN عن قصد.
export function isoMs(s) {
  if (typeof s !== 'string') return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(s.trim());
  if (!m) return NaN;
  const ms = m[7] ? Number((m[7] + '00').slice(0, 3)) : 0;
  let t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0), ms);
  if (m[8] !== 'Z') {
    const sign = m[8][0] === '-' ? -1 : 1;
    const digits = m[8].slice(1).replace(':', '');
    const oh = +digits.slice(0, 2);
    const om = digits.length > 2 ? +digits.slice(2, 4) : 0;
    t -= sign * (oh * 60 + om) * 60000;
  }
  return t;
}

// وقت تعديل جديد، دايمًا أكبر من وقت النسخة اللي بنعدّلها — حتى لو ساعة الجهاز متأخرة.
// كده تعديلك عمره ما يخسر قدام النسخة اللي إنت شايفها وبتعدل عليها.
export function nextStamp(prevIso) {
  const now = Date.now();
  const prev = isoMs(prevIso);
  const t = Number.isFinite(prev) && prev >= now ? prev + 1 : now;
  return new Date(t).toISOString();
}

// ---------- التواريخ (يوم من غير وقت: YYYY-MM-DD) ----------
// المهام ليها "يوم استحقاق" مش لحظة، فبيتخزن كتاريخ تقويمي بالشكل ده.
export function parseYMD(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

const ymdFromUTC = (t) => `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;

// النهارده بتوقيت الجهاز
export function today(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(s, n) {
  const p = parseYMD(s);
  return ymdFromUTC(new Date(Date.UTC(p.y, p.m - 1, p.d + n)));
}

// شهر قدام مع تثبيت اليوم: 31 يناير + شهر = 28/29 فبراير، والشهر اللي بعده يرجع 31 مارس
export function addMonths(s, n, anchorDay) {
  const p = parseYMD(s);
  const total = p.m - 1 + n;
  const y = p.y + Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const d = Math.min(anchorDay || p.d, dim);
  return ymdFromUTC(new Date(Date.UTC(y, m, d)));
}

// عدد الأيام من a لـ b (b - a)
export function daysBetween(a, b) {
  const x = parseYMD(a), y = parseYMD(b);
  return Math.round((Date.UTC(y.y, y.m - 1, y.d) - Date.UTC(x.y, x.m - 1, x.d)) / 86400000);
}

const dayFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
const dayFmtYear = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });

export function dayLabel(s) {
  const p = parseYMD(s);
  if (!p) return '';
  const diff = daysBetween(today(), s);
  if (diff === 0) return 'النهارده';
  if (diff === 1) return 'بكرة';
  if (diff === -1) return 'امبارح';
  const local = new Date(p.y, p.m - 1, p.d);
  return (p.y === new Date().getFullYear() ? dayFmt : dayFmtYear).format(local);
}

const tsFmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export function timeLabel(iso) {
  const t = isoMs(iso);
  return Number.isFinite(t) ? tsFmt.format(new Date(t)) : '';
}

// اليوم المحلي من وقت ISO (عشان "خلصت النهارده" تتحسب بتوقيت الجهاز مش UTC)
export function localDay(iso) {
  const t = isoMs(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------- متفرقات ----------
export function debounce(fn, ms) {
  let h = null;
  return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); };
}

export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) {
    if (k === null || k === undefined || k === false) continue;
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}

export const arNum = (n) => new Intl.NumberFormat('ar-EG').format(n);

// وقت فاضل بصيغة قصيرة: «١ س ٣٨ د» / «٣٨ د»
export function shortLeft(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const mins = Math.round(total / 60); // بنقرّب الدقايق الأول عشان مانطلعش «١ س ٦٠ د»
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m === 0) return `${arNum(h)} س`;
  if (h > 0) return `${arNum(h)} س ${arNum(m)} د`;
  if (m > 0) return `${arNum(m)} د`;
  return 'أقل من دقيقة';
}
