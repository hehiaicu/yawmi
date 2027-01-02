// js/views/worship-view.js
// عبادتي: المواقيت (Aladhan method=5 أو حساب على الجهاز لو مفيش نت)، الصلاة القادمة والعد التنازلي،
// تنبيه لكل صلاة (تشغيل/إيقاف)، ومتابعة خفيفة للأداء.

import * as db from '../db.js';
import * as worship from '../worship.js';
import * as notify from '../notify.js';
import { el, today, arNum, debounce, addDays } from '../util.js';
import { toast, openSheet, sheetHeader, errMsg, busy } from '../ui.js';
import { cardHead, emptyState, openPrayerSheet, dotsRow, weekLetters, dayLetter } from './common.js';

const wfmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'short' });
const dfmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long' });
const mfmt = new Intl.DateTimeFormat('ar-EG', { month: 'long' });
const RANGES = [['week', 'أسبوع'], ['month', 'شهر'], ['year', 'سنة']];
const ymdDate = (s) => { const p = String(s).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };

const pad2 = (n) => String(n).padStart(2, '0');

function countdownText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const fmt = (x) => String(x).padStart(2, '0');
  return h > 0 ? `${fmt(h)}:${fmt(m)}:${fmt(s)}` : `${fmt(m)}:${fmt(s)}`;
}

export function mountWorship(root) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);
  let nextAt = null;
  let cdEl = null;
  let cdTimer = null;
  let wRangeKind = 'week';

  const startCountdown = () => {
    clearInterval(cdTimer);
    if (!nextAt) return;
    const paint = () => {
      if (!cdEl) return;
      const ms = nextAt - Date.now();
      cdEl.textContent = ms > 0 ? countdownText(ms) : 'دلوقتي';
      if (ms <= 0) { clearInterval(cdTimer); draw(); }
    };
    paint();
    cdTimer = setInterval(paint, 1000);
  };

  const draw = async () => {
    let st;
    try {
      st = await worship.status();
    } catch (e) {
      view.replaceChildren(el('section', { class: 'card' },
        emptyState('!', 'مش قادر أجيب المواقيت', errMsg(e))));
      return;
    }
    const t = today();
    const loc = st.loc;

    // ---------- الموقع ----------
    const locCard = el('section', { class: 'card hero accent-purple' },
      cardHead('عبادتي', 'purple', el('button', {
        type: 'button', class: 'btn small', text: 'تغيير الموقع', onclick: () => { openLocationSheet(draw).catch((e) => toast(errMsg(e), { kind: 'warn' })); },
      })),
      loc ? el('div', { class: 'muted' },
        el('div', { text: `المواقيت محسوبة على: ${loc.label} — طريقة الهيئة المصرية العامة للمساحة.` }),
        el('div', { class: 'num-ltr', style: 'font-size:.8rem;opacity:.85', text: `lat ${loc.lat.toFixed(3)} · lon ${loc.lon.toFixed(3)}` }))
        : el('p', { class: 'muted', text: 'حدّد موقعك عشان المواقيت تتحسب صح — مفيش أي أوقات ثابتة في التطبيق.' }));

    if (!loc) {
      const cta = el('button', { type: 'button', class: 'btn primary', text: 'حدّد مدينتك' });
      cta.addEventListener('click', () => { openLocationSheet(draw).catch((e) => toast(errMsg(e), { kind: 'warn' })); });
      view.replaceChildren(locCard, el('section', { class: 'card' },
        emptyState('◎', 'محتاجين موقعك', 'المواقيت بتتغير من مكان لمكان. اختار مدينتك أو استخدم موقعك الحالي.', 'purple'), cta));
      return;
    }

    // ---------- الصلاة القادمة ----------
    nextAt = st.next ? st.next.at.getTime() : null;
    cdEl = el('span', { class: 'big', text: '—' });
    const nextCard = el('section', { class: 'card accent-purple' },
      cardHead('الصلاة القادمة', 'purple'),
      st.next
        ? el('div', { class: 'next-prayer' },
          el('div', { style: 'flex:1;min-width:0;display:flex;flex-direction:column;gap:.1rem' },
            el('span', { class: 'nm', text: st.next.name }),
            el('span', { class: 'muted', text: `${worship.fmtTime(st.next.time)} — ${dfmt.format(st.next.at)}` })),
          cdEl)
        : el('p', { class: 'muted', text: 'مفيش مواقيت متاحة دلوقتي.' }),
      el('p', { class: 'muted', text: st.source === 'calc'
        ? 'المواقيت دي محسوبة على الجهاز (مفيش اتصال بالخدمة) — نفس طريقة الهيئة المصرية.'
        : `المواقيت من Aladhan (method 5) ومحفوظة على الجهاز لأسبوع. آخر تحديث: ${st.fetched_at ? dfmt.format(new Date(st.fetched_at)) : '—'}` }),
      el('div', { class: 'row wrap' },
        (() => {
          const b = el('button', { type: 'button', class: 'btn small', text: 'حدّث المواقيت' });
          b.addEventListener('click', busy(b, async () => {
            await worship.refresh(true);
            toast('اتحدّثت المواقيت');
            draw();
          }));
          return b;
        })()));

    // ---------- صلوات اليوم ----------
    const now = Date.now();
    const rows = worship.PRAYERS.map((p) => {
      const hhmm = st.times ? st.times[p.k] : null;
      const at = hhmm ? worship.zonedTimeToDate(today(), hhmm, loc.tz) : null;
      const passed = at ? at.getTime() < now : false;
      const isNext = st.next && st.next.kind === p.k;
      const bell = el('button', {
        type: 'button', class: 'bell' + (st.alerts[p.k] ? ' on' : ''), 'aria-pressed': st.alerts[p.k] ? 'true' : 'false',
        'aria-label': (st.alerts[p.k] ? 'اقفل تنبيه ' : 'شغّل تنبيه ') + p.n, title: st.alerts[p.k] ? 'التنبيه شغال' : 'التنبيه مقفول',
        onclick: async () => {
          await worship.toggleAlert(p.k, !st.alerts[p.k]);
          await notify.reschedule();
          draw();
        },
      });
      bell.append(svgBell());
      const mode = (st.modes && st.modes[p.k]) || null;
      const done = el('button', {
        type: 'button',
        class: 'done-toggle' + (mode ? ' on' : '') + (mode === 'jamaa' ? ' jamaa' : '') + (mode === 'missed' ? ' missed' : ''),
        'aria-pressed': mode ? 'true' : 'false',
        'aria-label': `${p.n} — ${mode ? worship.modeName(mode) : 'مش متسجلة'}`,
        title: 'حالة الصلاة: فرد / جماعة / فاتت',
        onclick: () => openPrayerSheet(p.k, today(), draw),
      }, mode === 'jamaa' ? 'ج' : mode === 'alone' ? '✓' : mode === 'missed' ? '—' : '');
      return el('div', { class: 'prayer' + (passed ? ' passed' : '') + (isNext ? ' next' : '') },
        el('span', { class: 'nm', text: p.n }),
        el('span', { class: 'tm', text: hhmm ? worship.fmtTime(hhmm) : '—' }),
        bell, done);
    });

    const prayersCard = el('section', { class: 'card' },
      cardHead('صلوات النهارده', 'green'),
      el('p', { class: 'muted', text: 'الجرس بيشغّل أو يقفل تنبيه الصلاة، والزر الأخير بيسجّل حالتها: فرد · جماعة · فاتت.' }),
      el('div', { class: 'prayer-list' }, rows));

    // ---------- متابعة الأسبوع ----------
    const total = st.week.reduce((a, d) => a + d.count, 0);
    const max = st.week.length * worship.PRAYERS.length;
    const grid = el('div', { class: 'week-grid' }, ...st.week.map((d) => {
      const p = d.day.split('-').map(Number);
      return el('div', { class: 'col' + (d.day === today() ? ' today' : '') },
        el('span', { class: 'd', text: wfmt.format(new Date(p[0], p[1] - 1, p[2])) }),
        ...d.cells.map((c) => el('span', {
          class: 'cell' + (c.on ? ' on' : '') + (c.mode === 'jamaa' ? ' jamaa' : '') + (c.mode === 'missed' ? ' missed' : ''),
          title: `${worship.prayerName(c.k)} — ${c.mode ? worship.modeName(c.mode) : 'مش متسجلة'}`,
        })),
        el('span', { class: 'd', text: arNum(d.count) }));
    }));
    const weekCard = el('section', { class: 'card' },
      cardHead('آخر ٧ أيام', 'sky', el('span', { class: 'badge', text: `${arNum(total)} من ${arNum(max)}` })),
      grid,
      el('div', { class: 'money-line' },
        el('span', { class: 'k', text: 'جماعة' }),
        el('span', { class: 'v', text: `${arNum(st.jamaa.thisWeek)} من ${arNum(st.jamaa.max)}` })),
      el('p', { class: 'muted', text: st.jamaa.lastWeek
        ? `الأسبوع اللي فات: ${arNum(st.jamaa.lastWeek)} من ${arNum(st.jamaa.max)} — الفرق ${st.jamaa.thisWeek >= st.jamaa.lastWeek ? '+' : '−'}${arNum(Math.abs(st.jamaa.thisWeek - st.jamaa.lastWeek))}.`
        : 'الأسبوع اللي فات: مفيش صلاة جماعة متسجلة.' }),
      el('div', { class: 'week-legend' },
        el('span', {}, el('span', { class: 'swatch' }), 'اتسجلت'),
        el('span', {}, el('span', { class: 'swatch off' }), 'مش متسجلة')),
      el('p', { class: 'muted', text: 'المتابعة خفيفة: علامة على كل صلاة، من غير أي حساب أو تقييم.' }));

    // ---------- ورد النهارده ----------
    let wird = [];
    try { wird = await worship.wirdToday(t); } catch (e) { wird = []; }
    const wDone = wird.filter((x) => x.doneAll).length;
    const wirdCard = el('section', { class: 'card accent-sky' },
      cardHead('ورد النهارده', 'sky', el('span', { class: 'badge sky', text: `${arNum(wDone)} من ${arNum(wird.length)}` })));
    if (!wird.length) {
      wirdCard.append(el('p', { class: 'muted', text: 'مفيش ورد متاح.' }));
    } else {
      for (const x of wird) {
        const box = el('button', {
          type: 'button', class: 'check small', 'aria-checked': x.doneAll ? 'true' : 'false', 'aria-label': x.n,
        }, x.doneAll ? '✓' : '');
        box.addEventListener('click', busy(box, async () => {
          try {
            await worship.setWird(x.k, !x.doneAll);
            toast(x.doneAll ? `اتشال تيك ${x.n}` : `تمام — ${x.n} خلص`, { kind: 'ok' });
            draw();
          } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
        }));
        wirdCard.append(el('div', { class: 'step-row' + (x.doneAll ? ' is-done' : '') }, box,
          el('div', { class: 'body' },
            el('span', { class: 't', text: x.n }),
            el('span', {
              class: 's',
              text: `${arNum(x.done)} من ${arNum(x.target)}${x.doneAll ? ' · خلص' : ` · فاضل ${arNum(Math.max(0, x.target - x.done))}`}`,
            }))));
      }
    }

    // ---------- سجل الورد: أسبوع · شهر · سنة ----------
    // بيقرا نفس صفوف worship_logs (مفيش جدول ولا حساب جديد)، والأيام اللي قبل أول تسجيل
    // بتتعرض «مفيش سجل» بدل ما تتحسب «فوّت».
    const range = worship.wirdRange(wRangeKind, t);
    let log = null;
    try { log = await worship.wirdLog(range.from, range.to); } catch (e) { log = null; }

    const rangeChips = el('div', { class: 'chips small', role: 'radiogroup', 'aria-label': 'مدى سجل الورد' },
      ...RANGES.map(([k, l]) => el('button', {
        type: 'button', class: 'chip' + (wRangeKind === k ? ' on' : ''), role: 'radio',
        'aria-checked': wRangeKind === k ? 'true' : 'false', text: l,
        onclick: () => { wRangeKind = k; draw(); },
      })));

    const stateOf = (day, kind) => {
      if (!log) return 'none';
      if (log.first && day < log.first) return 'none';
      const v = log.values.get(`${day}|${kind}`) || 0;
      return worship.wirdState(v, log.targets[kind], day, t);
    };

    // يوم في السجل بيتفتح ويتعدّل بالدوس عليه (خلّص · جزئي · فوّت)
    const openDay = (kind, day, name, target, value) => openWirdDaySheet({
      kind, day, name, target, value, onDone: draw,
    });

    const cellFor = (k, day, state) => {
      const title = dfmt.format(ymdDate(day));
      const dot = el('span', { class: 'dot-d ' + state, title, 'aria-hidden': 'true' });
      if (state === 'future') return dot;
      const b = el('button', {
        type: 'button', class: 'dot-btn', title,
        'data-day': day, 'data-kind': k.k,
        'aria-label': `${log.names[k.k]} — ${title}`,
      }, dot);
      b.addEventListener('click', () => openDay(k.k, day, log.names[k.k], log.targets[k.k], log.values.get(`${day}|${k.k}`) || 0));
      return b;
    };

    const logCard = el('section', { class: 'card accent-purple' });

    if (!log || !log.first) {
      logCard.append(cardHead('سجل الورد', 'purple'), rangeChips,
        emptyState('◎', 'مفيش سجل لسه', 'أول ما تعلّم ورد، الأيام هتبان هنا يوم بيوم.', 'purple'));
    } else {
      const fullDays = log.days.filter((d) => d <= t && d >= log.first
        && worship.WIRD.every((k) => stateOf(d, k.k) === 'done')).length;
      logCard.append(
        cardHead('سجل الورد', 'purple', el('span', { class: 'badge ok', text: `${arNum(fullDays)} ${fullDays === 1 ? 'يوم كامل' : 'أيام كاملة'}` })),
        rangeChips);

      const firstP = log.from.split('-').map(Number);
      const y = firstP[0];
      for (const k of worship.WIRD) {
        const name = log.names[k.k];
        if (wRangeKind === 'week') {
          const cells = log.days.map((day) => ({ day, state: stateOf(day, k.k) }));
          const doneN = cells.filter((c) => c.state === 'done').length;
          logCard.append(el('div', { class: 'wlog-kind' },
            el('div', { class: 'hd' },
              el('span', { text: name }),
              el('span', { class: 'vv', text: `${arNum(doneN)} من ${arNum(cells.length)}` })),
            weekLetters(cells.map((c) => ({ letter: dayLetter(c.day) })), { big: true }),
            dotsRow(cells.map((c) => ({
              day: c.day, state: c.state,
              title: dfmt.format(ymdDate(c.day)),
              aria: `${name} — ${dfmt.format(ymdDate(c.day))}`,
            })), {
              big: true, label: name,
              onPick: (x) => openDay(k.k, x.day, name, log.targets[k.k], log.values.get(`${x.day}|${k.k}`) || 0),
            })));
        } else if (wRangeKind === 'month') {
          const lead = (new Date(Date.UTC(y, firstP[1] - 1, 1)).getUTCDay() + 1) % 7;
          const doneN = log.days.filter((d) => stateOf(d, k.k) === 'done').length;
          logCard.append(el('div', { class: 'wlog-kind' },
            el('div', { class: 'hd' },
              el('span', { text: name }),
              el('span', { class: 'vv', text: `${arNum(doneN)} من ${arNum(log.days.length)}` })),
            el('div', { class: 'wgrid whead', 'aria-hidden': 'true' },
              ...['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'].map((l) => el('span', { class: 'l', text: l }))),
            el('div', { class: 'wgrid' },
              ...Array.from({ length: lead }, () => el('span', { class: 'dot-d blank', 'aria-hidden': 'true' })),
              ...log.days.map((day) => cellFor(k, day, stateOf(day, k.k))))));
        } else {
          const months = [];
          for (let m = 1; m <= 12; m++) {
            const mm = String(m).padStart(2, '0');
            const from = `${y}-${mm}-01`;
            const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
            const to = `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;
            const elapsed = log.days.filter((d) => d >= from && d <= to && d <= t && d >= log.first);
            let state = 'none';
            if (elapsed.length) {
              state = elapsed.every((d) => stateOf(d, k.k) === 'done') ? 'done' : 'miss';
            } else if (from > t) state = 'later';
            months.push({ m, state, title: mfmt.format(new Date(y, m - 1, 1)) });
          }
          const doneMonths = months.filter((x) => x.state === 'done').length;
          logCard.append(el('div', { class: 'wlog-kind' },
            el('div', { class: 'hd' },
              el('span', { text: name }),
              el('span', { class: 'vv', text: `${arNum(doneMonths)} من ${arNum(12)} شهر` })),
            el('div', { class: 'wyear' },
              ...months.map((x) => el('div', { class: 'mo' },
                el('span', { class: 'dot-d ' + x.state, title: x.title, 'aria-hidden': 'true' }),
                el('span', { text: arNum(x.m) }))))));
        }
      }

      logCard.append(el('div', { class: 'wlegend' },
        el('span', {}, el('span', { class: 'sw ok' }), 'خلص'),
        el('span', {}, el('span', { class: 'sw miss' }), 'فوّت'),
        el('span', {}, el('span', { class: 'sw today' }), 'النهارده'),
        el('span', {}, el('span', { class: 'sw part' }), 'جزئي')));
    }

    view.replaceChildren(locCard, nextCard, prayersCard, weekCard, wirdCard, logCard);
    startCountdown();
  };

  const redraw = debounce(draw, 150);
  draw();
  const off = db.onChange((tables) => {
    if (tables.some((x) => ['worship_logs', 'settings'].includes(x))) redraw();
  });
  return () => { off(); clearInterval(cdTimer); };
}

function svgBell() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p1 = document.createElementNS(ns, 'path');
  p1.setAttribute('d', 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8');
  const p2 = document.createElementNS(ns, 'path');
  p2.setAttribute('d', 'M13.7 21a2 2 0 0 1-3.4 0');
  svg.append(p1, p2);
  return svg;
}

// ---------- تعديل يوم في سجل الورد ----------
// أي يوم يعدّي من غير تسجيل بيتحسب «فوّت» تلقائيًا، واللي بيتحفظ هنا (حتى الصفر)
// بيغلب الحساب التلقائي، فالنقط والأرقام بتتغير على طول.
function openWirdDaySheet({ kind, day, name, target, value, onDone }) {
  const unitPlural = (worship.WIRD.find((w) => w.k === kind) || {}).unitPlural || '';
  openSheet((close) => {
    const put = async (v, msg) => {
      try {
        await worship.setLog(kind, v, day);
        close(true);
        toast(msg, { kind: 'ok' });
        if (onDone) onDone();
      } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    };
    const half = Math.max(1, Math.ceil(target / 2));
    const doneBtn = el('button', { type: 'button', class: 'btn primary grow', text: `خلّص · ${arNum(target)}` });
    const partBtn = el('button', { type: 'button', class: 'btn grow', text: `جزئي · ${arNum(half)}` });
    const missBtn = el('button', { type: 'button', class: 'btn ghost grow', text: 'فوّت' });
    const num = el('input', {
      type: 'number', min: '0', max: '1000', inputmode: 'numeric',
      value: String(value || 0), 'aria-label': 'المنجز',
    });
    const saveNum = el('button', { type: 'button', class: 'btn small', text: 'حفظ الرقم' });
    doneBtn.addEventListener('click', busy(doneBtn, () => put(target, `${name}: خلص`)));
    partBtn.addEventListener('click', busy(partBtn, () => put(half, `${name}: ${arNum(half)}`)));
    missBtn.addEventListener('click', busy(missBtn, () => put(0, `${name}: فوّت`)));
    saveNum.addEventListener('click', busy(saveNum, () => {
      const v = Math.max(0, Math.min(1000, Math.trunc(Number(num.value) || 0)));
      return put(v, `${name}: ${arNum(v)} من ${arNum(target)}`);
    }));
    return el('div', { class: 'sheet-body' },
      sheetHeader(`${name} — ${dfmt.format(ymdDate(day))}`, close),
      el('p', { class: 'hint', text: `الهدف ${arNum(target)} ${unitPlural}. أي يوم يعدّي من غير تسجيل بيتحسب «فوّت»، وأي تعديل هنا بيغلب الحساب التلقائي.` }),
      el('div', { class: 'row wrap' }, doneBtn),
      el('div', { class: 'row wrap' }, partBtn, missBtn),
      el('div', { class: 'field' },
        el('span', { class: 'label', text: 'أو اكتب المنجز' }),
        el('div', { class: 'row wrap' }, num, saveNum)));
  });
}

// ---------- اختيار الموقع ----------
// بنقرا الموقع الحالي الأول (await) وبعدين نفتح اللوحة، عشان الاختيار الافتراضي
// ما يتكتبش فوق اختيار المستخدم لو وصل متأخر.
async function openLocationSheet(onDone) {
  const current = await worship.getLocation();
  const sel = el('select', { 'aria-label': 'المدينة' },
    ...worship.CITIES.map((c, i) => el('option', { value: String(i), text: c.name })));
  if (current) {
    const i = worship.CITIES.findIndex((c) => Math.abs(c.lat - current.lat) < 0.01 && Math.abs(c.lon - current.lon) < 0.01);
    if (i >= 0) sel.value = String(i);
  }
  const err = el('p', { class: 'form-msg', role: 'alert' });
  const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: 'حفظ المدينة' });
  const geoBtn = el('button', { type: 'button', class: 'btn grow', text: 'استخدم موقعي الحالي' });

  openSheet((closeFn) => {
    saveBtn.addEventListener('click', busy(saveBtn, async () => {
      const city = worship.CITIES[Number(sel.value)] || worship.CITIES[0];
      await worship.setLocation(worship.cityLocation(city));
      await notify.reschedule();
      closeFn(true);
      toast(`اتحفظ الموقع: ${city.name}`, { kind: 'ok' });
      onDone();
    }));

    geoBtn.addEventListener('click', busy(geoBtn, async () => {
      err.textContent = '';
      try {
        const loc = await worship.geolocate();
        await worship.setLocation(loc);
        await notify.reschedule();
        closeFn(true);
        toast('اتحفظ موقعك', { kind: 'ok' });
        onDone();
      } catch (e) { err.textContent = errMsg(e); }
    }));

    return el('div', { class: 'sheet-body' },
      sheetHeader('موقع المواقيت', closeFn),
      el('p', { class: 'muted', text: 'المواقيت بتتغير بحسب المكان. اختار أقرب مدينة ليك، أو استخدم موقعك الحالي.' }),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'المدينة' }), sel),
      el('div', { class: 'row wrap' }, saveBtn),
      el('div', { class: 'row wrap' }, geoBtn),
      err);
  });
}

void addDays;
void pad2;
