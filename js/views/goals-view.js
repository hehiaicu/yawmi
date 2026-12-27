// js/views/goals-view.js
// شاشة الأهداف: إضافة/تعديل/حذف هدف (سنوي/شهري/أسبوعي)، ونسبة التقدم، ومدخل خطة الهدف.

import * as db from '../db.js';
import * as goals from '../goals.js';
import { el, today, arNum, daysBetween, parseYMD } from '../util.js';
import { toast, openSheet, sheetHeader, errMsg, busy } from '../ui.js';
import { cardHead, progressRow, emptyState } from './common.js';

const dfmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long' });
const dfmtYear = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });

function fmtDay(s) {
  const p = parseYMD(s);
  if (!p) return '';
  const d = new Date(p.y, p.m - 1, p.d);
  return (p.y === new Date().getFullYear() ? dfmt : dfmtYear).format(d);
}

function rangeText(g) {
  return `${fmtDay(g.start_date)} — ${fmtDay(g.end_date)}`;
}

export function mountGoals(root) {
  const list = el('div', { class: 'view' });
  const archivedBox = el('div', { class: 'view' });
  let showArchived = false;

  const newBtn = el('button', { type: 'button', class: 'btn primary small', text: '+ هدف جديد' });
  newBtn.addEventListener('click', () => openGoalSheet(null));

  const head = el('section', { class: 'card hero' },
    el('div', { class: 'card-head' },
      el('h2', {}, el('span', { class: 'dot' }), 'الأهداف'),
      newBtn),
    el('p', { class: 'muted', text: 'حدد هدف لفترة (أسبوع/شهر/سنة) بكمية، وقسّمها على الأيام من شاشة الخطة.' }));

  root.replaceChildren(list, archivedBox);
  list.append(head);

  const draw = async () => {
    const [all, days] = await Promise.all([goals.allGoals(), goals.allDays()]);
    const active = all.filter((g) => !g.archived);
    const archived = all.filter((g) => g.archived);

    const cards = active.map((g) => goalCard(g, days.filter((d) => d.goal_id === g.id)));
    if (!active.length) {
      list.replaceChildren(head, emptyState('◎', 'مفيش أهداف لسه',
        'ابدأ بهدف واحد بسيط: كام صفحة في الشهر، أو كام مرة في الأسبوع.', 'ok'));
    } else {
      list.replaceChildren(head, ...cards);
    }

    if (archived.length) {
      const toggle = el('button', {
        type: 'button', class: 'group-title toggle', 'aria-expanded': showArchived ? 'true' : 'false',
        onclick: () => { showArchived = !showArchived; draw(); },
      }, (showArchived ? '▾ ' : '◂ ') + 'أهداف مؤرشفة', el('span', { class: 'n', text: arNum(archived.length) }));
      const items = showArchived ? archived.map((g) => goalCard(g, days.filter((d) => d.goal_id === g.id), draw)) : [];
      archivedBox.replaceChildren(toggle, ...items);
    } else {
      archivedBox.replaceChildren();
    }
  };

  draw();
  const off = db.onChange((tables) => { if (tables.includes('goals') || tables.includes('goal_days')) draw(); });
  return () => off();
}

function goalCard(g, days) {
  const p = goals.progress(g, days);
  const period = goals.periodOf(g);
  const tag = el('span', { class: 'pill-tag ' + period, text: goals.periodLabel(period) });
  const actions = el('div', { class: 'goal-actions' },
    el('button', {
      type: 'button', class: 'btn primary small', text: 'الخطة',
      onclick: () => { location.hash = '#plan/' + g.id; },
    }),
    el('button', { type: 'button', class: 'btn small', text: 'تعديل', onclick: () => openGoalSheet(g) }));

  const bits = [
    el('span', { text: `${arNum(p.done)} من ${arNum(p.target)}${g.unit ? ' ' + g.unit : ''}` }),
    el('span', { text: '·' }),
    el('span', { text: `أيام مكتملة ${arNum(p.daysDone)}` }),
    el('span', { text: '·' }),
    el('span', { text: p.finished ? 'خلصت فترته' : `فاضل ${arNum(Math.max(0, p.daysLeft))} يوم` }),
  ];
  if (p.missedDays) bits.push(el('span', { class: 'badge late', text: `فات ${arNum(p.missedDays)} يوم` }));

  return el('section', { class: 'card goal-card' + (g.archived ? ' muted-card' : '') },
    el('div', { class: 'goal-top' },
      el('div', { class: 'col grow' },
        el('div', { class: 'wrap-row' },
          el('span', { class: 'goal-name', text: g.title }),
          tag,
          g.archived ? el('span', { class: 'pill-tag archived', text: 'مؤرشف' }) : null),
        el('span', { class: 'goal-sub', text: rangeText(g) }))),
    progressRow(p.pct, p.state === 'behind' ? 'orange' : ''),
    el('div', { class: 'wrap-row goal-sub' }, bits),
    actions);
}

// ---------- لوحة الإضافة/التعديل ----------
function openGoalSheet(goal) {
  const editing = !!goal;
  let period = goal ? goals.periodOf(goal) : 'month';
  const ref = goal ? goal.start_date : today();

  const title = el('input', { type: 'text', maxlength: '200', placeholder: 'مثال: أقرأ كتب', 'aria-label': 'اسم الهدف' });
  title.value = goal ? goal.title : '';
  const unit = el('input', { type: 'text', maxlength: '40', placeholder: 'الوحدة (صفحة، مرة، كيلو…)', 'aria-label': 'الوحدة' });
  unit.value = goal ? goal.unit : '';
  const target = el('input', { type: 'number', min: '1', max: '1000000', inputmode: 'numeric', class: 'num', 'aria-label': 'الكمية المستهدفة' });
  target.value = goal ? String(goal.target_qty) : '';
  const refInput = el('input', { type: 'date', 'aria-label': 'يوم داخل الفترة' });
  refInput.value = ref;
  const range = el('p', { class: 'muted' });

  const periodSeg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'الفترة' });
  const drawPeriod = () => periodSeg.replaceChildren(...goals.PERIODS.map((p) => el('button', {
    type: 'button', class: 'seg-btn' + (period === p.v ? ' on' : ''), role: 'radio',
    'aria-checked': period === p.v ? 'true' : 'false', text: p.label,
    onclick: () => { period = p.v; drawPeriod(); drawRange(); },
  })));
  const drawRange = () => {
    const r = goals.periodRange(period, refInput.value || today());
    range.textContent = `الفترة: ${fmtDay(r.start)} — ${fmtDay(r.end)}`;
  };
  drawPeriod();
  drawRange();
  refInput.addEventListener('change', drawRange);

  const archived = el('input', { type: 'checkbox', id: 'goalArch' });
  archived.checked = !!(goal && goal.archived);

  const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: 'حفظ' });
  const delBtn = editing ? el('button', { type: 'button', class: 'btn danger', text: 'حذف' }) : null;

  const close = openSheet((closeFn) => {
    saveBtn.addEventListener('click', busy(saveBtn, async () => {
      const fields = {
        title: title.value, unit: unit.value, target_qty: target.value,
        period, ref: refInput.value || today(), archived: archived.checked,
      };
      if (editing) {
        await goals.updateGoal(goal.id, fields);
        closeFn(true);
        toast('اتحفظ الهدف');
      } else {
        const row = await goals.addGoal(fields);
        closeFn(true);
        toast('اتعمل الهدف — دي الخطة المقترحة');
        location.hash = '#plan/' + row.id;
      }
    }));

    if (delBtn) {
      delBtn.addEventListener('click', busy(delBtn, async () => {
        if (!confirm('تحذف الهدف ده وكل أيام خطته؟ مهامه المفتوحة بتتشال معاه.')) return;
        const saved = await goals.removeGoal(goal.id);
        closeFn(true);
        toast('اتحذف الهدف', {
          action: 'تراجع', ms: 8000,
          onAction: () => goals.restoreGoal(saved).then(() => toast('رجع الهدف')).catch((e) => toast(errMsg(e), { kind: 'warn' })),
        });
      }));
    }

    return el('div', { class: 'sheet-body' },
      sheetHeader(editing ? 'تعديل الهدف' : 'هدف جديد', closeFn),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'اسم الهدف' }), title),
      el('div', { class: 'row' },
        el('div', { class: 'field', style: 'flex:1' }, el('span', { class: 'label', text: 'الكمية المستهدفة' }), target),
        el('div', { class: 'field', style: 'flex:2' }, el('span', { class: 'label', text: 'الوحدة' }), unit)),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'الفترة' }), periodSeg, refInput, range),
      editing ? el('label', { class: 'inline' }, archived, ' مؤرشف') : null,
      el('div', { class: 'actions' }, saveBtn, delBtn),
      editing ? el('p', { class: 'muted', text: 'لو غيّرت الفترة، الأيام اللي بره الفترة الجديدة بتتشال من الخطة.' }) : null);
  });
  void close;
}
