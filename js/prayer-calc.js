// js/prayer-calc.js
// حساب مواقيت الصلاة على الجهاز (احتياطي لو مفيش نت) + تحويل الأوقات بين المناطق الزمنية.
// ملف خالص من غير أي اعتماد على المتصفح أو التخزين — عشان ينفع يتختبر لوحده.
//
// المرجع: نفس طريقة PrayTimes (زوايا الهيئة المصرية: الفجر 19.5°، العشاء 17.5°، العصر ظل ١،
// والمغرب عند غروب الشمس) — بتتحسب بتوقيت UTC وبعدين بتتعرض بتوقيت المدينة.

import { parseYMD } from './util.js';

const D = Math.PI / 180;
const dsin = (d) => Math.sin(d * D);
const dcos = (d) => Math.cos(d * D);
const dtan = (d) => Math.tan(d * D);
const darcsin = (x) => Math.asin(x) / D;
const darccos = (x) => Math.acos(x) / D;
const darctan2 = (y, x) => Math.atan2(y, x) / D;
const darccot = (x) => Math.atan(1 / x) / D;
const fix = (a, b) => { const r = a - b * Math.floor(a / b); return r < 0 ? r + b : r; };
const fixAngle = (a) => fix(a, 360);
const fixHour = (a) => fix(a, 24);

export function julian(y, m, d) {
  if (m <= 2) { y -= 1; m += 12; }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
}

export function sunPosition(jd) {
  const days = jd - 2451545.0;
  const g = fixAngle(357.529 + 0.98560028 * days);
  const q = fixAngle(280.459 + 0.98564736 * days);
  const L = fixAngle(q + 1.915 * dsin(g) + 0.02 * dsin(2 * g));
  const e = 23.439 - 0.00000036 * days;
  const RA = fixHour(darctan2(dcos(e) * dsin(L), dcos(L)) / 15);
  const decl = darcsin(dsin(e) * dsin(L));
  const eqt = q / 15 - RA;
  return { decl, eqt };
}

const tzFmtCache = new Map();
export function fmtInTZ(date, tz) {
  let f = tzFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    tzFmtCache.set(tz, f);
  }
  return f.format(date);
}

export function tzOffsetMs(tz, date) {
  try {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const p = {};
    for (const part of f.formatToParts(date)) p[part.type] = part.value;
    const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return asUTC - date.getTime();
  } catch { return 0; }
}

// وقت محلي ("HH:MM") في يوم معيّن بمنطقة زمنية معيّنة → لحظة مطلقة
export function zonedTimeToDate(day, hhmm, tz) {
  const p = parseYMD(day);
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
  if (!p || !m) return null;
  const base = Date.UTC(p.y, p.m - 1, p.d, +m[1], +m[2], 0);
  let ms = base;
  for (let i = 0; i < 2; i++) ms = base - tzOffsetMs(tz, new Date(ms));
  return new Date(ms);
}

// المواقيت: {fajr, sunrise, dhuhr, asr, maghrib, isha} كنصوص "HH:MM" بتوقيت tz
export function computeTimes(day, lat, lon, tz = 'Africa/Cairo') {
  const p = parseYMD(day);
  if (!p) return null;
  const jDate = julian(p.y, p.m, p.d) - lon / (15 * 24);
  const midDay = (portion) => fixHour(12 - sunPosition(jDate + portion).eqt);
  const angleTime = (angle, portion, ccw) => {
    const decl = sunPosition(jDate + portion).decl;
    const cosH = (-dsin(angle) - dsin(decl) * dsin(lat)) / (dcos(decl) * dcos(lat));
    if (cosH < -1 || cosH > 1) return null;
    const t = darccos(cosH) / 15;
    return midDay(portion) + (ccw ? -t : t);
  };
  const asrDecl = sunPosition(jDate + 13 / 24).decl;
  const asrAngle = -darccot(1 + dtan(Math.abs(lat - asrDecl)));
  const raw = {
    fajr: angleTime(19.5, 5 / 24, true),
    sunrise: angleTime(0.833, 6 / 24, true),
    dhuhr: midDay(12 / 24),
    asr: angleTime(asrAngle, 13 / 24, false),
    maghrib: angleTime(0.833, 18 / 24, false),
    isha: angleTime(17.5, 18 / 24, false),
  };
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v == null) { out[k] = null; continue; }
    const utcHours = v - lon / 15; // التوقيت الشمسي المحلي → UTC
    const ms = Date.UTC(p.y, p.m - 1, p.d) + Math.round((utcHours * 3600e3) / 60000) * 60000;
    out[k] = fmtInTZ(new Date(ms), tz);
  }
  return out;
}
