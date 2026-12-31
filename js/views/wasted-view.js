// js/views/wasted-view.js
// شاشة «الوقت الضايع»: رقم النهاردة (إدخال يومي واحد + تقسيم اختياري على التطبيقات)،
// والأسبوع والشهر، مخطط ٧ أيام، الأسبوع ده مقابل اللي فات.

import * as db from '../db.js';
import * as wasted from '../wasted.js';
import { el, today, addDays, parseYMD, arNum, debounce } from '../util.js';
import { toast, errMsg, busy } from '../ui.js';
import { cardHead, emptyState, stat, linkBtn } from './common.js';

const wdFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'short' });
const dFmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'short' });
// «٣٠ ديسمبر» — للتمييز بين النهاردة وامبارح
const shortDate = (day) => {
  const p = parseYMD(day);
  return p ? dFmt.format(new Date(p.y, p.m - 1, p.d)) : '';
};

export function mountWasted(root) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);
  let alive = true;
  let openParts = false; // خانة التقسيم مفتوحة ولا لأ (تفضل مفتوحة لو المستخدم فتحها)
  let selDay = null; // اليوم اللي بيتسجل عليه (افتراضيًا النهاردة) — بيتبدّل من شرائح النهاردة/امبارح

  const draw = async () => {
    const rows = await wasted.allWasted();
    if (!alive) return;
    const t = today();
    const st = wasted.stats(rows, t);
    const series = wasted.dailySeries(rows, 7, t);
    const max = Math.max(1, ...series.map((s) => s.minutes));
    const yesterday = addDays(t, -1);
    if (!selDay || !parseYMD(selDay) || selDay > t) selDay = t;
    const isToday = selDay === t;
    const isYesterday = selDay === yesterday;
    const selName = isToday ? 'النهاردة' : isYesterday ? 'امبارح' : shortDate(selDay);
    const selMinutes = wasted.dayTotal(rows, selDay);
    const parts = wasted.dayParts(rows, selDay);
    const recorded = st.todayMin > 0; // رقم النهاردة (للهيدر)
    const selRecorded = selMinutes > 0; // رقم اليوم المختار

    // ---------- الهيدر ----------
    const head = el('section', { class: 'card hero accent-coral' },
      cardHead('الوقت الضايع', 'coral', linkBtn('رجوع للرئيسية', () => { location.hash = '#home'; })),
      el('div', { class: 'now' },
        el('span', { class: 'eyebrow', text: 'النهاردة' }),
        el('span', { class: 'big' }, el('b', { text: recorded ? wasted.fmtMin(st.todayMin) : 'لسه مسجلش' }))),
      el('div', { class: 'stat-grid three' },
        stat('الأسبوع ده', wasted.fmtMin(st.weekMin), 'coral'),
        stat('الأسبوع اللي فات', wasted.fmtMin(st.lastWeekMin)),
        stat('الشهر', wasted.fmtMin(st.monthMin), 'orange')));

    // ---------- إدخال رقم اليوم (النهاردة أو امبارح) ----------
    const input = el('input', {
      type: 'text', inputmode: 'numeric', class: 'day-input', id: 'wasted-day',
      placeholder: 'مثال: ٤٠ أو ٢:٤٠', value: selRecorded ? String(selMinutes) : '',
      autocomplete: 'off', enterkeyhint: 'done',
    });
    const preview = el('span', { class: 'hint', text: '' });
    const setPreview = () => {
      const n = wasted.parseMinutes(input.value);
      preview.textContent = !input.value.trim() ? 'الدقايق (أو ساعات:دقايق)' : (Number.isFinite(n) ? `= ${wasted.fmtMin(n)}` : 'رقم مش مفهوم');
    };
    input.addEventListener('input', setPreview);
    setPreview();

    // التقسيم الاختياري
    const partInputs = wasted.APPS.map((a) => {
      const cur = parts.find((p) => p.tag === a.k);
      const inp = el('input', {
        type: 'text', inputmode: 'numeric', class: 'num', placeholder: '٠',
        value: cur ? String(cur.minutes) : '', 'aria-label': a.n,
      });
      return { a, inp, wrap: el('label', { class: 'part' }, el('span', { text: a.n }), inp) };
    });
    const partsBox = el('div', { class: 'parts' + (openParts ? ' open' : '') },
      el('p', { class: 'hint', text: 'اختياري — سيبها فاضية لو عندك رقم واحد بس.' }),
      el('div', { class: 'row wrap' }, ...partInputs.map((p) => p.wrap)));
    const partsToggle = el('button', {
      type: 'button', class: 'btn small ghost',
      text: openParts ? 'اقفل التقسيم' : 'قسّمه على التطبيقات (اختياري)',
      onclick: () => { openParts = !openParts; partsBox.classList.toggle('open', openParts); partsToggle.textContent = openParts ? 'اقفل التقسيم' : 'قسّمه على التطبيقات (اختياري)'; },
    });

    const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: selRecorded ? 'احفظ التعديل' : `سجّل رقم ${selName}` });
    saveBtn.addEventListener('click', busy(saveBtn, async () => {
      const m = wasted.parseMinutes(input.value);
      if (!Number.isFinite(m) || m < 1) { toast('اكتب رقم بالدقايق (أو ساعات:دقايق)', { kind: 'warn' }); return; }
      const p = partInputs.map(({ a, inp }) => ({ k: a.k, minutes: wasted.parseMinutes(inp.value) }))
        .filter((x) => Number.isFinite(x.minutes) && x.minutes > 0);
      try {
        await wasted.setDay(selDay, m, p);
        toast(`${isToday ? '' : selName + ': '}${selRecorded ? 'اتعدّل' : `اتسجل ${wasted.fmtMin(m)}`}`, { kind: 'ok' });
        draw();
      } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    }));

    const actions = el('div', { class: 'row wrap' }, saveBtn);
    if (selRecorded) {
      const delBtn = el('button', { type: 'button', class: 'btn small ghost', text: `امسح رقم ${selName}` });
      delBtn.addEventListener('click', busy(delBtn, async () => {
        try { await wasted.clearDay(selDay); toast('اتمسح'); draw(); }
        catch (e) { toast(errMsg(e), { kind: 'warn' }); }
      }));
      actions.append(delBtn);
    }

    const dayChip = (label, day, hint) => el('button', {
      type: 'button', class: 'chip' + (hint ? ' two-line' : '') + (selDay === day ? ' on' : ''), role: 'radio',
      'aria-checked': selDay === day ? 'true' : 'false',
      onclick: () => { selDay = day; draw(); },
    }, label, hint ? el('small', { class: 'chip-hint', text: hint }) : null);

    // اختيار أي يوم قديم: شرائح سريعة + خانة تاريخ لأي يوم فات
    const datePick = el('input', {
      type: 'date', class: 'num', value: selDay, max: t, 'aria-label': 'يوم تاني',
      onchange: (ev) => {
        const v = ev.currentTarget.value;
        if (!parseYMD(v) || v > t) { ev.currentTarget.value = selDay; return; }
        selDay = v;
        draw();
      },
    });
    const dayPicker = el('div', { class: 'day-pick' },
      el('div', { class: 'chips small', role: 'radiogroup', 'aria-label': 'اليوم' },
        dayChip('النهاردة', t), dayChip('امبارح', yesterday, shortDate(yesterday))),
      el('label', { class: 'pick-date' }, el('span', { class: 'hint', text: 'يوم تاني' }), datePick));

    const entryCard = el('section', { class: 'card accent-orange' },
      cardHead(`رقم ${selName}`, 'orange',
        el('span', { class: 'badge', text: selRecorded ? wasted.fmtMin(selMinutes) : 'مش مسجل' })),
      dayPicker,
      el('label', { class: 'field', for: 'wasted-day' },
        el('span', { class: 'hint', text: isToday
          ? 'من شاشة وقت الشاشة في الأندرويد — الدقايق اللي ضاعت في السوشيال.'
          : `بتسجّل رقم ${selName} وانت النهاردة — باقي الأيام مايتأثروش.` }),
        input),
      preview,
      partsToggle, partsBox,
      actions);

    // ---------- المقارنة ----------
    const diff = st.weekMin - st.lastWeekMin;
    const diffTxt = st.lastWeekMin === 0 && st.weekMin === 0
      ? 'مفيش تسجيل في الأسبوعين'
      : diff === 0
        ? 'زي الأسبوع اللي فات بالظبط'
        : diff > 0
          ? `أكتر من اللي فات بـ${wasted.fmtMin(Math.abs(diff))}`
          : `أقل من اللي فات بـ${wasted.fmtMin(Math.abs(diff))}`;
    const cmpCard = el('section', { class: 'card' },
      cardHead('الأسبوع ده مقابل اللي فات', null),
      el('p', { class: diff > 0 ? 'warn-text' : 'ok-text', text: diffTxt }),
      el('div', { class: 'money-line' },
        el('span', { class: 'k', text: 'أكتر تطبيق' }),
        el('span', { class: 'v', text: st.topTag ? `${st.topTag.n} · ${wasted.fmtMin(st.topTag.minutes)}` : 'مفيش تقسيم على تطبيقات' })));

    // ---------- المخطط الأسبوعي ----------
    const chart = el('section', { class: 'card' },
      cardHead('آخر ٧ أيام', 'sky', el('span', { class: 'badge', text: `المجموع ${wasted.fmtMin(series.reduce((a, s) => a + s.minutes, 0))}` })),
      el('p', { class: 'hint', style: 'margin:0 0 .35rem', text: 'دوس على أي عمود تعدّل رقم يومه.' }),
      el('div', { class: 'wchart' }, ...series.map((s) => el('button', {
        type: 'button',
        class: 'wbar' + (s.minutes ? ' on' : '') + (s.day === selDay ? ' sel' : ''),
        title: `${s.day} — ${wasted.fmtMin(s.minutes)}`,
        'aria-label': `${s.day} — ${wasted.fmtMin(s.minutes)}`,
        onclick: () => { selDay = s.day; draw(); entryCard.scrollIntoView({ block: 'center' }); },
      },
      el('small', { text: s.minutes ? wasted.fmtMin(s.minutes) : '' }),
      el('i', { style: `height:${Math.max(3, Math.round((s.minutes / max) * 78))}px` }),
      el('b', { text: wdFmt.format(new Date(s.day + 'T12:00:00')) })))));

    // ---------- تقسيم النهاردة ----------
    const partsCard = parts.length
      ? el('section', { class: 'card' },
        cardHead(`تقسيم ${selName}`, 'purple', el('span', { class: 'badge', text: wasted.fmtMin(parts.reduce((a, r) => a + (Number(r.minutes) || 0), 0)) })),
        el('div', {}, parts.map((r) => el('div', { class: 'money-line' },
          el('span', { class: 'k', text: wasted.tagName(r.tag) }),
          el('span', { class: 'v', text: wasted.fmtMin(r.minutes) })))))
      : el('section', { class: 'card' },
        cardHead(`تقسيم ${selName}`, 'purple'),
        emptyState('📱', selRecorded ? 'الرقم متسجل من غير تقسيم' : `لسه مفيش رقم لـ${selName}`,
          'لو حبيت تعرف أكتر تطبيق بياخد وقتك، افتح «قسّمه على التطبيقات» فوق.'));

    view.replaceChildren(head, entryCard, cmpCard, chart, partsCard);
  };

  const redraw = debounce(draw, 100);
  draw();
  const off = db.onChange((tables) => { if (tables.includes('wasted_logs')) redraw(); });
  return () => { alive = false; off(); };
}
