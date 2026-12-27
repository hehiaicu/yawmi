// js/views/home-view.js
// الرئيسية: ملخص مهام اليوم، أهم ٣ أولويات، المطلوب اليوم من خطة الأهداف، الأهداف الجارية،
// والتذكيرات القادمة. مفيش أي أرقام مالية هنا (ولا حتى رصيد أو مجموع).

import * as db from '../db.js';
import * as tasks from '../tasks.js';
import * as goals from '../goals.js';
import * as reminders from '../reminders.js';
import { el, today, dayLabel, arNum, daysBetween, debounce, localDay } from '../util.js';
import { cardHead, progressRow, stat, emptyState, linkBtn, bellIcon } from './common.js';

const dateFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const PRI_LABEL = { 3: 'عالية', 2: 'متوسطة', 1: 'منخفضة' };

const greeting = () => (new Date().getHours() < 15 ? 'صباح الخير' : 'مساء الخير');

export function mountHome(root) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);
  let alive = true;

  const draw = async () => {
    const [list, goalList, days, rmdList] = await Promise.all([
      tasks.allTasks(), goals.allGoals(), goals.allDays(), reminders.allReminders(),
    ]);
    if (!alive) return;
    const t = today();
    const open = list.filter((x) => !x.completed_at && !x.parent_id);
    const todays = open.filter((x) => x.due_date === t);
    const overdue = open.filter((x) => x.due_date && daysBetween(x.due_date, t) > 0);
    const doneToday = list.filter((x) => x.completed_at && localDay(x.completed_at) === t);
    const activeGoals = goalList.filter((g) => !g.archived && g.start_date <= t && g.end_date >= t);
    const { overdue: rmLate, upcoming: rmNext } = reminders.split(rmdList);

    // ---------- ملخص مهام اليوم ----------
    const summary = el('section', { class: 'card hero' },
      el('div', { class: 'hero-title' },
        el('span', { class: 'greet', text: greeting() }),
        el('span', { class: 'sub', text: dateFmt.format(new Date()) })),
      el('div', { class: 'stat-grid three' },
        stat('مهام النهارده', arNum(todays.length), 'sky'),
        stat('متأخرة', arNum(overdue.length), overdue.length ? 'coral' : ''),
        stat('خلصت النهارده', arNum(doneToday.length), 'green')),
      el('div', { class: 'hero-row' },
        el('button', { type: 'button', class: 'btn primary grow', text: 'افتح المهام', onclick: () => { location.hash = '#tasks'; } }),
        todays.length || overdue.length
          ? null
          : el('span', { class: 'muted', text: 'يومك فاضي — ابدأ بمهمة واحدة صغيرة.' })));

    // ---------- أهم ٣ أولويات ----------
    const sorted = open.slice().sort((a, b) => (b.priority || 0) - (a.priority || 0)
      || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'))
      || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    const top = sorted.slice(0, 3);
    const priCard = el('section', { class: 'card accent-orange' },
      cardHead('أهم ٣ أولويات', 'orange', linkBtn('كل المهام', () => { location.hash = '#tasks'; })),
      top.length
        ? el('div', {}, top.map((x) => el('div', { class: 'mini-task' },
          el('span', { class: 'pri pri' + (x.priority || 0) }),
          el('span', { class: 't', text: x.title }),
          el('span', { class: 'w', text: x.due_date ? dayLabel(x.due_date) : '' }))))
        : el('p', { class: 'muted', text: 'مفيش مهام مفتوحة. أضف مهمة من شاشة المهام.' }));

    // ---------- المطلوب اليوم من خطة الأهداف ----------
    const planRows = activeGoals.map((g) => ({ g, row: days.find((d) => d.goal_id === g.id && d.day === t) }))
      .filter((x) => x.row && x.row.planned_qty > 0);
    const planCard = activeGoals.length ? el('section', { class: 'card accent-green' },
      cardHead('المطلوب اليوم من خطة الأهداف', null, linkBtn('الخطة', () => { location.hash = '#goals'; })),
      planRows.length
        ? el('div', {}, planRows.map(({ g, row }) => {
          const pct = row.planned_qty ? Math.min(100, Math.round((row.done_qty / row.planned_qty) * 100)) : 0;
          return el('div', { class: 'goal-mini' },
            el('div', { class: 'top-row' },
              el('span', { class: 'name', text: g.title }),
              el('span', { class: 'qty', text: `${arNum(row.done_qty)} من ${arNum(row.planned_qty)}${g.unit ? ' ' + g.unit : ''}` })),
            progressRow(pct));
        }))
        : el('p', { class: 'muted', text: 'مفيش مطلوب لليوم في خطة الأهداف.' })) : null;

    // ---------- الأهداف الجارية ----------
    const goalCard = el('section', { class: 'card accent-sky' },
      cardHead('الأهداف الجارية', 'sky', linkBtn('كل الأهداف', () => { location.hash = '#goals'; })),
      activeGoals.length
        ? el('div', {}, activeGoals.slice(0, 3).map((g) => {
          const gd = days.filter((d) => d.goal_id === g.id);
          const p = goals.progress(g, gd);
          return el('div', { class: 'goal-mini' },
            el('div', { class: 'top-row' },
              el('span', { class: 'name', text: g.title }),
              el('span', { class: 'qty', text: `${arNum(p.done)} / ${arNum(p.target)}${g.unit ? ' ' + g.unit : ''}` })),
            progressRow(p.pct, 'sky'),
            el('span', { class: 'qty', text: p.finished ? 'خلصت فترته' : `فاضل ${arNum(p.daysLeft)} يوم` }));
        }))
        : el('p', { class: 'muted', text: 'مفيش أهداف جارية. اعمل هدف من شاشة الأهداف.' }));

    // ---------- التذكيرات القادمة ----------
    const rmdCard = el('section', { class: 'card accent-purple' },
      cardHead('التذكيرات القادمة', 'purple', linkBtn('الكل', () => { location.hash = '#reminders'; })),
      rmLate.length
        ? el('button', {
          type: 'button', class: 'link-btn', text: `فيه ${arNum(rmLate.length)} تذكير فات موعده — شوفهم`,
          onclick: () => { location.hash = '#reminders'; },
        })
        : null,
      rmNext.length
        ? el('div', {}, rmNext.slice(0, 3).map((r) => el('div', { class: 'rmd-mini' },
          el('span', { class: 'ic' }, bellIcon()),
          el('span', { class: 't', text: r.title }),
          el('span', { class: 'w', text: reminders.fmtWhen(r.remind_at) }))))
        : el('p', { class: 'muted', text: 'مفيش تذكيرات جاية.' }));

    view.replaceChildren(summary, priCard, ...(planCard ? [planCard] : []), goalCard, rmdCard);
  };

  const redraw = debounce(draw, 120);
  draw();
  const off = db.onChange((tables) => {
    if (tables.some((t) => ['tasks', 'goals', 'goal_days', 'reminders'].includes(t))) redraw();
  });
  const timer = setInterval(redraw, 60e3);
  return () => { alive = false; off(); clearInterval(timer); };
}
