// supabase/functions/yawmi-push/index.ts
// مُرسل إشعارات «يومي» — Web Push والتطبيق مقفول.
//
// بيشتغل من cron كل دقيقة (شوف supabase/push-setup.sql). كل تشغيل:
//   ١) بيقرا التذكيرات المستحقة، وتذكيرات المهام، وإشعارات push_queue التجريبية، وتذكيرات الورد، ومواقيت الصلوات.
//   ٢) بيحجز كل إشعار في reminder_sends (الـprimary key بيمنع التكرار لو التشغيل اتكرر).
//   ٣) بيبعت push لكل اشتراك في push_subscriptions، وبيعلّم الاشتراك الميت (404/410) كـdeleted.
//
// GET ?op=key  → المفتاح العام VAPID (بيتولد هنا أول مرة ويتحفظ في push_config).
// POST         → التشغيل نفسه، ومحتاج هيدر x-yawmi-cron مطابق للمفتاح في push_config.
// المفتاح الخاص VAPID عمره ما بيطلع من قاعدة البيانات: مفيش secret في الريبو ولا في الواجهة.

const webpush: any = await (async () => {
  const mod: any = await import('npm:web-push@3.6.7');
  return mod.default ?? mod;
})();

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const SITE = 'https://hehiaicu.github.io/yawmi/';
const WINDOW_MS = 6 * 3600e3;     // أقدم حاجة ممكن تتبعت (لو المُرسل وقع فترة)
const PRAYER_LATE_MS = 5 * 60e3;  // صلاة أقدم من ٥ دقايق ماتتبعتش

const REST = (p: string) => `${SUPABASE_URL}/rest/v1/${p}`;
const H = () => ({ apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' });

// CORS: التطبيق على hehiaicu.github.io بينادي الدالة من المتصفح، فمحتاجة تسمح للـorigin
// وتجاوب على طلب الـpreflight (هيدر apikey بيعمل preflight).
const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-yawmi-cron',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });

async function q(path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(REST(path), { ...init, headers: { ...H(), ...((init.headers as Record<string, string>) || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`REST ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

// ---------- الإعداد على السيرفر ----------
async function getConfig(id: string): Promise<any | null> {
  const rows = await q(`push_config?select=value&id=eq.${encodeURIComponent(id)}`);
  return rows && rows.length ? rows[0].value : null;
}

async function setConfig(id: string, value: unknown) {
  await q('push_config', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{ id, value }]),
  });
}

type Vapid = { public: string; private: string; subject: string };
let vapid: Vapid | null = null;

async function ensureVapid(): Promise<Vapid> {
  if (vapid) return vapid;
  const cur = await getConfig('vapid');
  if (cur && cur.public && cur.private) {
    vapid = { public: cur.public, private: cur.private, subject: cur.subject || SITE };
  } else {
    const keys = webpush.generateVAPIDKeys();
    vapid = { public: keys.publicKey, private: keys.privateKey, subject: SITE };
    await setConfig('vapid', vapid);
  }
  webpush.setVapidDetails(vapid.subject, vapid.public, vapid.private);
  return vapid;
}

// ---------- معرّفات ثابتة (زي stableId في الواجهة) ----------
async function stableUuid(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('yawmi:' + text));
  const b = new Uint8Array(buf).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---------- مواقيت الصلاة (نفس حساب prayer-calc.js في الواجهة) ----------
const D = Math.PI / 180;
const dsin = (d: number) => Math.sin(d * D);
const dcos = (d: number) => Math.cos(d * D);
const dtan = (d: number) => Math.tan(d * D);
const darcsin = (x: number) => Math.asin(x) / D;
const darccos = (x: number) => Math.acos(x) / D;
const darctan2 = (y: number, x: number) => Math.atan2(y, x) / D;
const darccot = (x: number) => Math.atan(1 / x) / D;
const fix = (a: number, b: number) => { const r = a - b * Math.floor(a / b); return r < 0 ? r + b : r; };
const fixAngle = (a: number) => fix(a, 360);
const fixHour = (a: number) => fix(a, 24);

function parseYMD(s: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}

function julian(y: number, m: number, d: number) {
  if (m <= 2) { y -= 1; m += 12; }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
}

function sunPosition(jd: number) {
  const days = jd - 2451545.0;
  const g = fixAngle(357.529 + 0.98560028 * days);
  const qq = fixAngle(280.459 + 0.98564736 * days);
  const L = fixAngle(qq + 1.915 * dsin(g) + 0.02 * dsin(2 * g));
  const e = 23.439 - 0.00000036 * days;
  const RA = fixHour(darctan2(dcos(e) * dsin(L), dcos(L)) / 15);
  const decl = darcsin(dsin(e) * dsin(L));
  const eqt = qq / 15 - RA;
  return { decl, eqt };
}

// الهيئة المصرية العامة للمساحة: الفجر 19.5°، العشاء 17.5°، العصر ظل ١
export function computeTimesUTC(day: string, lat: number, lon: number): Record<string, Date> | null {
  const p = parseYMD(day);
  if (!p) return null;
  const jDate = julian(p.y, p.m, p.d) - lon / (15 * 24);
  const midDay = (portion: number) => fixHour(12 - sunPosition(jDate + portion).eqt);
  const angleTime = (angle: number, portion: number, ccw: boolean) => {
    const decl = sunPosition(jDate + portion).decl;
    const cosH = (-dsin(angle) - dsin(decl) * dsin(lat)) / (dcos(decl) * dcos(lat));
    if (cosH < -1 || cosH > 1) return null;
    const t = darccos(cosH) / 15;
    return midDay(portion) + (ccw ? -t : t);
  };
  const asrDecl = sunPosition(jDate + 13 / 24).decl;
  const asrAngle = -darccot(1 + dtan(Math.abs(lat - asrDecl)));
  const raw: Record<string, number | null> = {
    fajr: angleTime(19.5, 5 / 24, true),
    sunrise: angleTime(0.833, 6 / 24, true),
    dhuhr: midDay(12 / 24),
    asr: angleTime(asrAngle, 13 / 24, false),
    maghrib: angleTime(0.833, 18 / 24, false),
    isha: angleTime(17.5, 18 / 24, false),
  };
  const out: Record<string, Date> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v == null) continue;
    const utcHours = v - lon / 15;
    out[k] = new Date(Date.UTC(p.y, p.m - 1, p.d) + Math.round((utcHours * 3600e3) / 60000) * 60000);
  }
  return out;
}

const PRAYERS: { k: string; n: string }[] = [
  { k: 'fajr', n: 'الفجر' },
  { k: 'dhuhr', n: 'الظهر' },
  { k: 'asr', n: 'العصر' },
  { k: 'maghrib', n: 'المغرب' },
  { k: 'isha', n: 'العشاء' },
];

const WIRD: Record<string, { n: string; unit: string; pref: string }> = {
  quran: { n: 'ورد القرآن', unit: 'صفحة', pref: 'wird_quran' },
  book: { n: 'ورد الكتاب', unit: 'صفحة', pref: 'wird_book' },
  names: { n: 'أسماء الله', unit: 'اسم', pref: 'wird_names' },
};

// ---------- التوقيت ----------
export function tzOffsetMs(tz: string, date: Date) {
  try {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const p: Record<string, string> = {};
    for (const part of f.formatToParts(date)) p[part.type] = part.value;
    const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return asUTC - date.getTime();
  } catch { return 0; }
}

export function zonedTimeToDate(day: string, hhmm: string, tz: string): Date | null {
  const p = parseYMD(day);
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
  if (!p || !m) return null;
  const base = Date.UTC(p.y, p.m - 1, p.d, +m[1], +m[2], 0);
  let ms = base;
  for (let i = 0; i < 2; i++) ms = base - tzOffsetMs(tz, new Date(ms));
  return new Date(ms);
}

export function localDay(tz: string, d: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function fmtTime(tz: string, d: Date) {
  const s = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  const [h, mm] = s.split(':').map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mm).padStart(2, '0')} ${h >= 12 ? 'م' : 'ص'}`;
}

const addDaysYMD = (day: string, n: number) => {
  const p = parseYMD(day)!;
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

// ---------- الإرسال ----------
type Sub = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string };
type Item = { id: string; userId: string; fireAt: string; kind: string; payload: Record<string, unknown>; testId?: string };

async function claim(id: string, userId: string, fireAt: string) {
  const res = await fetch(REST('reminder_sends'), {
    method: 'POST',
    headers: { ...H(), Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify([{ reminder_id: id, fire_at: fireAt, user_id: userId, status: 'pending' }]),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`claim ${res.status}: ${text.slice(0, 200)}`);
  const rows = text ? JSON.parse(text) : [];
  return Array.isArray(rows) && rows.length > 0;
}

async function markSend(id: string, fireAt: string, status: string, error: string | null) {
  await q(`reminder_sends?reminder_id=eq.${id}&fire_at=eq.${encodeURIComponent(fireAt)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ status, error }),
  });
}

async function sendTo(subs: Sub[], payload: Record<string, unknown>) {
  let ok = 0;
  let failed = 0;
  const dead: string[] = [];
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 3600, urgency: 'high' },
      );
      ok++;
    } catch (e: any) {
      failed++;
      const code = e && (e.statusCode || e.status);
      if (code === 404 || code === 410) dead.push(s.id);
      else console.error('push', code, String(e && e.message).slice(0, 200));
    }
  }
  if (dead.length) {
    try {
      await q(`push_subscriptions?id=in.(${dead.map((x) => `"${x}"`).join(',')})`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ deleted: true, client_updated_at: new Date().toISOString() }),
      });
    } catch (e) { console.error('prune', String(e)); }
  }
  return { ok, failed };
}

// ---------- التشغيل ----------
Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (req.method === 'GET' && url.searchParams.get('op') === 'key') {
    try {
      const v = await ensureVapid();
      return json({ key: v.public });
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  }
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  const cron = await getConfig('cron');
  if (!cron || !cron.key || req.headers.get('x-yawmi-cron') !== cron.key) {
    return json({ error: 'unauthorized' }, 401);
  }

  try {
    await ensureVapid();
  } catch (e) {
    return json({ error: 'vapid: ' + String(e) }, 500);
  }

  const now = Date.now();
  const nowISO = new Date(now).toISOString();
  const fromISO = new Date(now - WINDOW_MS).toISOString();
  const out = { due: 0, sent: 0, failed: 0, skipped: 0 };

  try {
    const subs: Sub[] = (await q('push_subscriptions?select=id,user_id,endpoint,p256dh,auth&deleted=eq.false')) || [];
    const byUser = new Map<string, Sub[]>();
    for (const s of subs) {
      if (!s.endpoint || !s.p256dh || !s.auth) continue;
      const list = byUser.get(s.user_id) || [];
      list.push(s);
      byUser.set(s.user_id, list);
    }
    if (!byUser.size) return json({ ...out, note: 'no subscriptions' });

    const settingsRows: any[] = (await q(
      'settings?select=user_id,key,value&deleted=eq.false&key=in.(worship_location,prayer_alerts,wird_reminders,wird_quran,wird_book,wird_names)',
    )) || [];
    const prefs = new Map<string, Record<string, any>>();
    for (const r of settingsRows) {
      const o = prefs.get(r.user_id) || {};
      o[r.key] = r.value;
      prefs.set(r.user_id, o);
    }

    const items: Item[] = [];

    // ١) التذكيرات المستحقة
    const rems: any[] = (await q(
      `reminders?select=id,user_id,title,remind_at&deleted=eq.false&completed_at=is.null&remind_at=lte.${encodeURIComponent(nowISO)}&remind_at=gte.${encodeURIComponent(fromISO)}`,
    )) || [];
    for (const r of rems) {
      if (!byUser.has(r.user_id)) continue;
      const tz = (prefs.get(r.user_id) || {}).worship_location?.tz || 'Africa/Cairo';
      const at = new Date(r.remind_at);
      items.push({
        id: r.id,
        userId: r.user_id,
        fireAt: r.remind_at,
        kind: 'reminder',
        payload: {
          title: r.title,
          body: `تذكير — ${fmtTime(tz, at)}`,
          url: './#reminders',
          tag: `reminder:${r.id}:${r.remind_at}`,
        },
      });
    }

    // ١.٥) تذكيرات المهام — الأوقات محفوظة على صف المهمة نفسه (remind_times) على يوم due_date
    //      بالتوقيت المحلي بتاعه، وremind_every_min = تذكير كل N دقيقة لحد ما المهمة تتعمل.
    //      المهمة اللي اتعلّمت خلصت أو اتحذفت مش بتوصل (الفلتر في الاستعلام).
    const dayFrom = localDay('UTC', new Date(now - 2 * 864e5));
    const dayTo = localDay('UTC', new Date(now + 2 * 864e5));
    const tRows: any[] = (await q(
      `tasks?select=id,user_id,title,due_date,remind_times,remind_every_min&deleted=eq.false&completed_at=is.null&remind_times=not.is.null&due_date=gte.${encodeURIComponent(dayFrom)}&due_date=lte.${encodeURIComponent(dayTo)}`,
    )) || [];
    for (const t of tRows) {
      if (!byUser.has(t.user_id)) continue;
      const p = prefs.get(t.user_id) || {};
      const tz = (p.worship_location && p.worship_location.tz) || 'Africa/Cairo';
      const times: string[] = Array.isArray(t.remind_times) ? t.remind_times.slice(0, 8) : [];
      const every = Number.isFinite(Number(t.remind_every_min)) ? Math.trunc(Number(t.remind_every_min)) : 0;
      const fires: number[] = [];
      for (const hm of times) {
        const at = zonedTimeToDate(t.due_date, hm, tz);
        if (!at) continue;
        const f = at.getTime();
        if (f <= now && now - f <= WINDOW_MS) fires.push(f);
        if (every >= 5) {
          for (let k = 1; k <= 6; k++) {
            const g = f + k * every * 60e3;
            if (g > now) break;
            if (now - g <= WINDOW_MS) fires.push(g);
          }
        }
      }
      for (const f of fires) {
        const at = new Date(f);
        items.push({
          id: await stableUuid(`taskrem:${t.id}:${at.toISOString()}`),
          userId: t.user_id,
          fireAt: at.toISOString(),
          kind: 'task',
          payload: {
            title: t.title,
            body: `تذكير مهمة · ${fmtTime(tz, at)}`,
            url: './#tasks',
            tag: `task:${t.id}:${at.toISOString()}`,
          },
        });
      }
    }

    // ٢) إشعارات تجريبية مجدولة من التطبيق
    const tests: any[] = (await q(
      `push_queue?select=id,user_id,title,body,url,fire_at&sent_at=is.null&fire_at=lte.${encodeURIComponent(nowISO)}&fire_at=gte.${encodeURIComponent(fromISO)}`,
    )) || [];
    for (const t of tests) {
      if (!byUser.has(t.user_id)) continue;
      items.push({
        id: await stableUuid(`test:${t.id}`),
        userId: t.user_id,
        fireAt: t.fire_at,
        kind: 'test',
        testId: t.id,
        payload: { title: t.title, body: t.body, url: t.url, tag: `test:${t.id}` },
      });
    }

    // ٣) الصلوات وتذكيرات الورد — لكل مستخدم عنده اشتراك وموقعه محفوظ
    for (const [userId, userSubs] of byUser) {
      const p = prefs.get(userId) || {};
      const loc = p.worship_location;
      const tz = (loc && loc.tz) || 'Africa/Cairo';
      const today = localDay(tz, new Date(now));

      if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon))) {
        const lead = Number.isFinite(Number(p.prayer_lead_min)) ? Math.max(0, Math.min(30, Math.trunc(Number(p.prayer_lead_min)))) : 1;
        const alerts = (p.prayer_alerts && typeof p.prayer_alerts === 'object') ? p.prayer_alerts : {};
        for (const day of [addDaysYMD(today, -1), today]) {
          const times = computeTimesUTC(day, Number(loc.lat), Number(loc.lon));
          if (!times) continue;
          for (const pr of PRAYERS) {
            const at = times[pr.k];
            if (!at) continue;
            const fire = at.getTime() - lead * 60e3;
            if (fire > now || now - fire > PRAYER_LATE_MS) continue;
            if (alerts[pr.k] === false) continue;
            items.push({
              id: await stableUuid(`prayer:${day}:${pr.k}`),
              userId,
              fireAt: new Date(fire).toISOString(),
              kind: 'prayer',
              payload: {
                title: lead > 0 ? `فاضل ${lead} دقيقة على ${pr.n}` : `حان وقت صلاة ${pr.n}`,
                body: `${fmtTime(tz, at)} — ${loc.label || ''}`.trim(),
                url: './#worship',
                tag: `prayer:${day}:${pr.k}`,
              },
            });
          }
        }
      }

      const wrem = Array.isArray(p.wird_reminders) ? p.wird_reminders : [];
      for (const w of wrem) {
        if (!w || w.on === false) continue;
        const meta = WIRD[w.kind];
        if (!meta) continue;
        const at = zonedTimeToDate(today, w.at, tz);
        if (!at) continue;
        const fire = at.getTime();
        if (fire > now || now - fire > PRAYER_LATE_MS) continue;
        const target = Number(p[meta.pref]);
        items.push({
          id: await stableUuid(`wird:${today}:${w.kind}:${w.at}`),
          userId,
          fireAt: new Date(fire).toISOString(),
          kind: 'wird',
          payload: {
            title: meta.n,
            body: Number.isFinite(target) && target > 0 ? `${target} ${meta.unit} النهارده` : 'وقت الورد',
            url: './#worship',
            tag: `wird:${today}:${w.kind}:${w.at}`,
          },
        });
      }
    }

    out.due = items.length;

    // ٤) الحجز والإرسال (الحجز بيمنع أي تكرار)
    for (const it of items) {
      const userSubs = byUser.get(it.userId) || [];
      if (!userSubs.length) continue;
      let claimed = false;
      try { claimed = await claim(it.id, it.userId, it.fireAt); } catch (e) { console.error('claim', String(e)); continue; }
      if (!claimed) { out.skipped++; continue; }
      const r = await sendTo(userSubs, it.payload);
      out.sent += r.ok;
      out.failed += r.failed;
      try { await markSend(it.id, it.fireAt, r.ok > 0 ? 'sent' : 'failed', r.ok > 0 ? null : 'push failed'); } catch (e) { console.error('mark', String(e)); }
      if (it.kind === 'test' && it.testId) {
        try {
          await q(`push_queue?id=eq.${it.testId}`, {
            method: 'PATCH', headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({ sent_at: new Date().toISOString() }),
          });
        } catch (e) { console.error('test mark', String(e)); }
      }
    }

    return json(out);
  } catch (e) {
    console.error('yawmi-push', String(e));
    return json({ error: String(e), ...out }, 500);
  }
});
