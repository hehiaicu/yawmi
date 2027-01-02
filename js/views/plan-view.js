// js/views/plan-view.js
// شاشة خطة الهدف: توزيع الكمية على الأيام، تعديل يدوي لكل يوم، متابعة الإنجاز اليومي،
// مقارنة المنجز بالمطلوب، وإعادة توزيع باقتراح — بتتطبق بس لما المستخدم يوافق.

import * as db from '../db.js';
import * as goals from '../goals.js';
import { el, today, arNum, daysBetween, parseYMD, debounce } from '../util.js';
import { toast, errMsg, busy } from '../ui.js';
import { cardHead, progressRow, stat, emptyState, dotsRow, weekLetters, dayLetter } from './common.js';

const dfmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long' });
const dfmtYear = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
const wfmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'short' });

function fmtDay(s) {
  const p = parseYMD(s);
  if (!p) return '';
  const d = new Date(p.y, p.m - 1, p.d);
  return (p.y === new Date().getFullYear() ? dfmt : dfmtYear).format(d);
}

const STATE_LABEL = {
  ahead: (d) => `متقدم بـ ${arNum(d)}`,
  behind: (d) => `متأخر بـ ${arNum(Math.abs(d))}`,
  ontrack: () => 'في الخطة',
  done: () => 'خلصت الهدف',
};

export function mountPlan(root, goalId) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);
  let dismissed = '';

  const draw = async () => {
    const goal = goalId ? await goals.getGoal(goalId) : null;
    if (!goal) {
      view.replaceChildren(el('section', { class: 'card' },
        emptyState('؟', 'الهدف ده مش موجود', 'يمكن اتحذف. ارجع لشاشة الأهداف.'),
        el('button', { type: 'button', class: 'btn', text: 'رجوع للأهداف', onclick: () => { location.hash = '#goals'; } })));
      return;
    }
    const days = await goals.goalDays(goal.id);
    if (goal.start_date <= today() && goal.end_date >= today()) await goals.ensureTodayTask(goal, days.find((d) => d.day === today()) || null);

    const p = goals.progress(goal, days);
    const red = goals.redistribution(goal, days);
    const period = goals.periodOf(goal);
    const stateCls = p.state === 'behind' ? 'orange' : p.state === 'ahead' ? 'sky' : 'green';

    const head = el('section', { class: 'card hero plan-head' },
      el('div', { class: 'card-head' },
        el('button', { type: 'button', class: 'link-btn', text: '→ الأهداف', onclick: () => { location.hash = '#goals'; } }),
        el('h2', { style: 'flex:1', text: goal.title })),
      el('div', { class: 'wrap-row goal-sub' },
        el('span', { class: 'pill-tag ' + period, text: goals.periodLabel(period) }),
        el('span', { text: `${fmtDay(goal.start_date)} — ${fmtDay(goal.end_date)}` })),
      progressRow(p.pct),
      el('div', { class: 'wrap-row goal-sub' },
        el('span', { text: `المنجز ${arNum(p.done)} من ${arNum(p.target)}${goal.unit ? ' ' + goal.unit : ''}` }),
        el('span', { text: '·' }),
        el('span', { text: `المتبقي ${arNum(p.remaining)}` })),
      el('div', { class: 'stat-grid three' },
        stat('المطلوب اليوم', arNum(p.todayPlanned), 'sky'),
        stat('منجز اليوم', arNum(p.todayDone), 'green'),
        stat('المتبقي', arNum(p.remaining), 'orange')),
      el('div', { class: 'stat-grid three' },
        stat('أيام مكتملة', arNum(p.daysDone)),
        stat(p.finished ? 'انتهت الفترة' : 'أيام متبقية', arNum(p.finished ? 0 : p.daysLeft)),
        stat('المؤشر', STATE_LABEL[p.state](p.diff), stateCls)),
      el('div', { class: 'card tight', style: 'background:var(--bg)' },
        el('div', { class: 'wrap-row goal-sub' },
          el('span', { text: `المنجز ${arNum(p.done)} مقابل المطلوب ${arNum(p.expectedBeforeToday)} لحد امبارح` }),
          el('span', {
            class: 'badge ' + (p.state === 'behind' ? 'late' : p.state === 'ahead' ? 'sky' : 'ok'),
            text: p.state === 'behind' ? `متأخر بـ ${arNum(Math.abs(p.diff))}` : p.state === 'ahead' ? `متقدم بـ ${arNum(p.diff)}` : 'ماشي في الخطة',
          })),
        p.missedDays ? el('div', { class: 'wrap-row goal-sub' },
          el('span', { class: 'badge warn', text: `${arNum(p.missedDays)} يوم فات ناقص ${arNum(p.missedQty)}` })) : null));

    // ---------- آخر ٧ أيام: تحقق/تفويت من غير ما يفتح حاجة ----------
    const t = today();
    const week = goals.weekStates(goal, days, t);
    const okDays = week.filter((w) => w.state === 'done').length;
    const missDays = week.filter((w) => w.state === 'miss').length;
    const todayState = week.length ? week[week.length - 1].state : 'none';
    const weekCard = el('section', { class: 'card' },
      cardHead('آخر ٧ أيام', 'sky', el('span', {
        class: 'badge ' + (missDays ? 'sky' : 'ok'),
        text: `${arNum(okDays)} مكتملة`,
      })),
      weekLetters(week.map((w) => ({ letter: dayLetter(w.day) })), { big: true }),
      dotsRow(week.map((w) => ({ state: w.state, title: fmtDay(w.day) })), { big: true, label: 'آخر ٧ أيام' }),
      el('p', { class: 'goal-sub', text: [
        `${arNum(okDays)} ${okDays === 1 ? 'يوم مكتمل' : 'أيام مكتملة'}`,
        missDays ? `${arNum(missDays)} ${missDays === 1 ? 'فات' : 'فاتوا'}` : '',
        todayState === 'today' ? 'النهاردة لسه' : '',
      ].filter(Boolean).join(' · ') }),
      el('div', { class: 'wlegend' },
        el('span', {}, el('span', { class: 'sw ok' }), 'خلص'),
        el('span', {}, el('span', { class: 'sw miss' }), 'فات'),
        el('span', {}, el('span', { class: 'sw today' }), 'النهاردة')));

    // ---------- اقتراح إعادة التوزيع ----------
    const key = `${red.remaining}|${red.futurePlanned || 0}|${red.changes.length}|${red.blocked ? 1 : 0}`;
    const showRedist = red.needed && key !== dismissed;
    const redistBox = showRedist ? el('section', { class: 'redistribute' },
      el('div', { class: 'card-head' }, el('h3', { text: 'إعادة توزيع مقترحة' })),
      el('p', { class: 'goal-sub', text: red.blocked
        ? red.reason
        : `المتبقي ${arNum(red.remaining)}${goal.unit ? ' ' + goal.unit : ''}، ومحتاج يتوزّع ${arNum(red.needPlanned)} على ${arNum(red.freeCount)} يوم متبقي${red.manualSum ? ` (فيه ${arNum(red.manualSum)} محجوز لأيام عدّلتها بإيدك)` : ''}. الخطة مش هتتغير غير لما توافق.` }),
      red.blocked ? null : el('div', { class: 'preview' },
        red.changes.slice(0, 10).map((c) => el('span', { text: `${fmtDay(c.day)}: ${arNum(c.to)}` })),
        red.changes.length > 10 ? el('span', { text: `+${arNum(red.changes.length - 10)}` }) : null),
      el('div', { class: 'row wrap' },
        red.blocked ? null : (() => {
          const b = el('button', { type: 'button', class: 'btn primary small', text: 'طبّق التوزيع' });
          b.addEventListener('click', busy(b, async () => {
            const n = await goals.applyRedistribution(goal, red.changes);
            toast(`اتوزّعت من جديد على ${arNum(n)} يوم`);
            draw();
          }));
          return b;
        })(),
        el('button', {
          type: 'button', class: 'btn small', text: 'سيبها زي ما هي',
          onclick: () => { dismissed = key; draw(); },
        }))) : null;

    // ---------- أيام الخطة ----------
    const rows = days.map((d) => dayRow(goal, d, t, draw));
    const todayTaskId = p.todayRow ? await goals.dayTaskId(p.todayRow.id) : null;
    const todayTask = todayTaskId ? await db.get('tasks', todayTaskId) : null;
    const taskLine = (todayTask && !todayTask.deleted)
      ? el('button', {
        type: 'button', class: 'link-btn', text: `مهمة النهارده في المهام: ${todayTask.title}`,
        onclick: () => { location.hash = '#tasks'; },
      })
      : null;

    const autoBtn = el('button', { type: 'button', class: 'btn small', text: 'اقتراح تلقائي' });
    autoBtn.addEventListener('click', busy(autoBtn, async () => {
      const r = await goals.generatePlan(goal);
      toast(`اتوزّع الباقي على ${arNum(r.days)} يوم`);
      draw();
    }));

    const daysCard = el('section', { class: 'card' },
      cardHead('أيام الخطة', 'sky', autoBtn),
      el('p', { class: 'muted', text: 'عدّل «مطلوب» لأي يوم وهو مش هيتغيّر تلقائيًا بعد كده. «منجز» هو اللي بتحسبه بنفسك أو لما تعلّم مهمة اليوم كمكتملة.' }),
      taskLine,
      days.length ? el('div', { class: 'day-list' }, rows) : emptyState('◎', 'مفيش أيام', 'دوس «اقتراح تلقائي» عشان الخطة تتولد.'));

    view.replaceChildren(head, weekCard, ...(redistBox ? [redistBox] : []), daysCard);
  };

  const redraw = debounce(draw, 100);
  draw();
  const off = db.onChange((tables) => {
    if (tables.some((x) => ['goals', 'goal_days', 'tasks'].includes(x))) redraw();
  });
  const timer = setInterval(() => { if (draw.day !== today()) { draw.day = today(); redraw(); } }, 60e3);
  draw.day = today();
  return () => { off(); clearInterval(timer); };
}

function dayRow(goal, d, t, redraw) {
  const p = parseYMD(d.day);
  const date = new Date(p.y, p.m - 1, p.d);
  const isToday = d.day === t;
  const isPast = d.day < t;
  const full = d.planned_qty > 0 && d.done_qty >= d.planned_qty;
  const missed = isPast && d.planned_qty > 0 && d.done_qty < d.planned_qty;
  const cls = ['day-row', isToday ? 'is-today' : '', full ? 'is-done' : '', missed ? 'is-missed' : '', !isToday && !isPast ? 'is-future' : '']
    .filter(Boolean).join(' ');

  const planInput = el('input', {
    type: 'number', min: '0', max: '1000000', inputmode: 'numeric', value: String(d.planned_qty || 0),
    'aria-label': 'مطلوب ' + d.day,
  });
  planInput.addEventListener('change', busy(planInput, async () => {
    await goals.setDayPlanned(d.id, planInput.value);
    redraw();
  }));

  const doneInput = el('input', {
    type: 'number', min: '0', max: '1000000', inputmode: 'numeric', value: String(d.done_qty || 0),
    'aria-label': 'منجز ' + d.day,
  });
  doneInput.addEventListener('change', busy(doneInput, async () => {
    await goals.recordDone(d.id, doneInput.value);
    redraw();
  }));

  let stateText = '';
  let stateCls = 'badge';
  if (isToday) { stateText = 'النهارده'; stateCls = 'badge sky'; }
  else if (full) { stateText = 'مكتمل'; stateCls = 'badge ok'; }
  else if (missed) { stateText = `ناقص ${arNum(d.planned_qty - d.done_qty)}`; stateCls = 'badge late'; }
  else if (!isPast) { stateText = 'قادم'; }
  else { stateText = '—'; }

  return el('div', { class: cls },
    el('div', { class: 'd' }, el('b', { text: String(p.d) }), el('span', { text: wfmt.format(date) })),
    el('div', { class: 'fields' },
      el('label', {}, 'مطلوب', planInput),
      el('label', {}, 'منجز', doneInput),
      d.is_manual ? el('span', { class: 'manual', text: 'يدوي' }) : null),
    el('span', { class: stateCls, text: stateText }));
}
