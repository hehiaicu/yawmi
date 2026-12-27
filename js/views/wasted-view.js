// js/views/wasted-view.js
// شاشة «الوقت الضايع»: رقم النهاردة (إدخال يومي واحد + تقسيم اختياري على التطبيقات)،
// والأسبوع والشهر، مخطط ٧ أيام، الأسبوع ده مقابل اللي فات.

import * as db from '../db.js';
import * as wasted from '../wasted.js';
import { el, today, arNum, debounce } from '../util.js';
import { toast, errMsg, busy } from '../ui.js';
import { cardHead, emptyState, stat, linkBtn } from './common.js';

const wdFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'short' });

export function mountWasted(root) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);
  let alive = true;
  let openParts = false; // خانة التقسيم مفتوحة ولا لأ (تفضل مفتوحة لو المستخدم فتحها)

  const draw = async () => {
    const rows = await wasted.allWasted();
    if (!alive) return;
    const t = today();
    const st = wasted.stats(rows, t);
    const series = wasted.dailySeries(rows, 7, t);
    const max = Math.max(1, ...series.map((s) => s.minutes));
    const parts = wasted.dayParts(rows, t);
    const recorded = st.todayMin > 0;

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

    // ---------- إدخال النهاردة ----------
    const input = el('input', {
      type: 'text', inputmode: 'numeric', class: 'day-input', id: 'wasted-day',
      placeholder: 'مثال: ٤٠ أو ٢:٤٠', value: recorded ? String(st.todayMin) : '',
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

    const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: recorded ? 'احفظ التعديل' : 'سجّل رقم النهاردة' });
    saveBtn.addEventListener('click', busy(saveBtn, async () => {
      const m = wasted.parseMinutes(input.value);
      if (!Number.isFinite(m) || m < 1) { toast('اكتب رقم بالدقايق (أو ساعات:دقايق)', { kind: 'warn' }); return; }
      const p = partInputs.map(({ a, inp }) => ({ k: a.k, minutes: wasted.parseMinutes(inp.value) }))
        .filter((x) => Number.isFinite(x.minutes) && x.minutes > 0);
      try {
        await wasted.setDay(t, m, p);
        toast(recorded ? 'اتعدّل' : `اتسجل ${wasted.fmtMin(m)}`, { kind: 'ok' });
        draw();
      } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    }));

    const actions = el('div', { class: 'row wrap' }, saveBtn);
    if (recorded) {
      const delBtn = el('button', { type: 'button', class: 'btn small ghost', text: 'امسح رقم النهاردة' });
      delBtn.addEventListener('click', busy(delBtn, async () => {
        try { await wasted.clearDay(t); toast('اتمسح'); draw(); }
        catch (e) { toast(errMsg(e), { kind: 'warn' }); }
      }));
      actions.append(delBtn);
    }

    const entryCard = el('section', { class: 'card accent-orange' },
      cardHead('رقم النهاردة', 'orange', el('span', { class: 'badge', text: recorded ? wasted.fmtMin(st.todayMin) : 'مش مسجل' })),
      el('label', { class: 'field', for: 'wasted-day' },
        el('span', { class: 'hint', text: 'من شاشة وقت الشاشة في الأندرويد — الدقايق اللي ضاعت في السوشيال.' }),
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
      el('div', { class: 'wchart' }, ...series.map((s) => el('div', { class: 'wbar' + (s.minutes ? ' on' : ''), title: `${s.day} — ${wasted.fmtMin(s.minutes)}` },
        el('small', { text: s.minutes ? wasted.fmtMin(s.minutes) : '' }),
        el('i', { style: `height:${Math.max(3, Math.round((s.minutes / max) * 78))}px` }),
        el('b', { text: wdFmt.format(new Date(s.day + 'T12:00:00')) })))));

    // ---------- تقسيم النهاردة ----------
    const partsCard = parts.length
      ? el('section', { class: 'card' },
        cardHead('تقسيم النهاردة', 'purple', el('span', { class: 'badge', text: wasted.fmtMin(parts.reduce((a, r) => a + (Number(r.minutes) || 0), 0)) })),
        el('div', {}, parts.map((r) => el('div', { class: 'money-line' },
          el('span', { class: 'k', text: wasted.tagName(r.tag) }),
          el('span', { class: 'v', text: wasted.fmtMin(r.minutes) })))))
      : el('section', { class: 'card' },
        cardHead('تقسيم النهاردة', 'purple'),
        emptyState('📱', recorded ? 'النهاردة رقم واحد من غير تقسيم' : 'لسه مفيش رقم للنهاردة',
          'لو حبيت تعرف أكتر تطبيق بياخد وقتك، افتح «قسّمه على التطبيقات» فوق.'));

    view.replaceChildren(head, entryCard, cmpCard, chart, partsCard);
  };

  const redraw = debounce(draw, 100);
  draw();
  const off = db.onChange((tables) => { if (tables.includes('wasted_logs')) redraw(); });
  return () => { alive = false; off(); };
}
