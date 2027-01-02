// js/views/tasks-view.js
// شاشة المهام: إضافة سريعة (كتابة أو صوت)، قايمة متقسمة بالأيام، ولوحة تعديل كاملة.

import * as tasks from '../tasks.js';
import * as goals from '../goals.js';
import * as db from '../db.js';
import { el, today, addDays, dayLabel, daysBetween, arNum } from '../util.js';
import { toast, openSheet, sheetHeader, errMsg, busy } from '../ui.js';
import * as tr from '../task-reminders.js';

const PRI = [
  { v: 0, label: 'بدون' },
  { v: 1, label: 'منخفضة' },
  { v: 2, label: 'متوسطة' },
  { v: 3, label: 'عالية' },
];
const RECUR_LABEL = { daily: 'يوم', weekly: 'أسبوع', monthly: 'شهر' };

function recurText(r) {
  if (!r) return '';
  const unit = RECUR_LABEL[r.freq];
  if (r.interval === 1) return 'كل ' + unit;
  if (r.interval === 2) return 'كل ' + { daily: 'يومين', weekly: 'أسبوعين', monthly: 'شهرين' }[r.freq];
  return `كل ${arNum(r.interval)} ${{ daily: 'أيام', weekly: 'أسابيع', monthly: 'شهور' }[r.freq]}`;
}

const state = { cat: 'all', showDone: false, quickDue: 'none', quickDate: null, quickRemind: { times: null, every: null } };

export function mountTasks(root) {
  const listBox = el('div', { class: 'task-list' });
  const filterBox = el('div', { class: 'chips filter', role: 'toolbar', 'aria-label': 'فلتر التصنيف' });

  // ---------- الإضافة السريعة (تحت، قريبة من الصباع) ----------
  const input = el('input', {
    class: 'qa-input', type: 'text', placeholder: 'مهمة جديدة…', maxlength: '300',
    'aria-label': 'عنوان مهمة جديدة', enterkeyhint: 'done', autocomplete: 'off',
  });
  const hint = el('div', { class: 'qa-hint', hidden: true });
  const addBtn = el('button', { class: 'btn primary', type: 'submit', text: 'إضافة' });
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = SR ? el('button', { class: 'icon-btn mic', type: 'button', 'aria-label': 'إضافة بالصوت' }) : null;
  if (mic) mic.append(micIcon());

  const dueChips = el('div', { class: 'chips small', role: 'radiogroup', 'aria-label': 'ميعاد المهمة الجديدة' });
  const dueOpts = [['none', 'بدون تاريخ'], ['today', 'النهارده'], ['tomorrow', 'بكرة']];
  // الشريحة الرابعة: أي تاريخ بعد كده. الخانة نفسها شفافة فوق الشريحة، فدوس عليها
  // بيفتح منتقي التاريخ بتاع النظام (من غير مكتبة ولا نافذة زيادة).
  const dateInput = el('input', { type: 'date', class: 'qa-date', 'aria-label': 'تاريخ المهمة', min: today() });
  dateInput.addEventListener('focus', () => { dateInput.min = today(); });
  dateInput.addEventListener('change', () => {
    const v = dateInput.value || '';
    if (!v) { state.quickDue = 'none'; state.quickDate = null; }
    else { state.quickDate = v; state.quickDue = 'date'; }
    drawDue();
  });
  const drawDue = () => {
    const dateTxt = state.quickDue === 'date' && state.quickDate ? dayLabel(state.quickDate) : 'تاريخ…';
    dueChips.replaceChildren(
      ...dueOpts.map(([v, l]) => el('button', {
        type: 'button', class: 'chip' + (state.quickDue === v ? ' on' : ''), role: 'radio',
        'aria-checked': state.quickDue === v ? 'true' : 'false', text: l,
        onclick: () => { state.quickDue = v; drawDue(); },
      })),
      el('label', {
        class: 'chip date-chip' + (state.quickDue === 'date' ? ' on' : ''),
        role: 'radio', 'aria-checked': state.quickDue === 'date' ? 'true' : 'false',
        title: 'اختار تاريخ المهمة',
      }, el('span', { text: dateTxt }), dateInput));
  };
  drawDue();

  // ---------- وقت وتذكير: السطر نفسه بيتداس، مفيش زرار تعديل ----------
  const remindRow = el('button', { type: 'button', class: 'remind-row', 'aria-label': 'وقت وتذكير' });
  const drawRemind = () => drawRemindRow(remindRow, state.quickRemind);
  drawRemind();
  remindRow.addEventListener('click', () => openRemindSheet({
    times: state.quickRemind.times,
    every: state.quickRemind.every,
    due: state.quickDue === 'date' ? (state.quickDate || 'today') : state.quickDue,
    onSave: (v) => {
      state.quickRemind = v;
      if (v.times && state.quickDue === 'none') { state.quickDue = 'today'; drawDue(); }
      drawRemind();
    },
  }));

  const form = el('form', { class: 'quick-add' },
    hint,
    dueChips,
    remindRow,
    el('div', { class: 'qa-row' }, input, mic, addBtn));

  form.addEventListener('submit', busy(addBtn, async (e) => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title) { input.focus(); return; }
    const due = state.quickDue === 'today' ? today()
      : state.quickDue === 'tomorrow' ? addDays(today(), 1)
        : state.quickDue === 'date' ? (state.quickDate || null)
          : null;
    await tasks.addTask({
      title, due_date: due, category_id: state.cat !== 'all' ? state.cat : null,
      remind_times: state.quickRemind.times, remind_every_min: state.quickRemind.every,
    });
    input.value = '';
    hint.hidden = true;
    state.quickRemind = { times: null, every: null };
    drawRemind();
    input.focus();
  }));

  // ---------- الصوت: النص بيتحط في الخانة للمراجعة، عمره ما بيتحفظ لوحده ----------
  if (mic) {
    let rec = null;
    const stop = () => { if (rec) { try { rec.stop(); } catch {} } };
    mic.addEventListener('click', () => {
      if (rec) { stop(); return; }
      rec = new SR();
      rec.lang = 'ar-EG';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      let heard = '';
      mic.classList.add('on');
      mic.setAttribute('aria-label', 'وقف التسجيل');
      hint.hidden = false;
      hint.textContent = 'بسمعك… اتكلم دلوقتي';
      rec.onresult = (ev) => {
        heard = Array.from(ev.results).map((r) => r[0].transcript).join(' ').trim();
        input.value = heard;
      };
      rec.onerror = (ev) => {
        const m = {
          'not-allowed': 'المايك مقفول. اسمح للمايك من إعدادات المتصفح، أو اكتب المهمة.',
          'service-not-allowed': 'التعرف على الصوت مش متاح هنا — اكتب المهمة.',
          'network': 'التعرف على الصوت محتاج نت — اكتب المهمة بإيدك.',
          'no-speech': 'ماسمعتش حاجة. جرّب تاني أو اكتب.',
          'audio-capture': 'مفيش مايك شغال على الجهاز — اكتب المهمة.',
          'language-not-supported': 'العربي مش مدعوم في التعرف على الصوت هنا — اكتب المهمة.',
        }[ev.error] || 'الصوت ماشتغلش — اكتب المهمة.';
        hint.textContent = m;
      };
      rec.onend = () => {
        rec = null;
        mic.classList.remove('on');
        mic.setAttribute('aria-label', 'إضافة بالصوت');
        if (heard) hint.textContent = 'راجع النص وعدّله لو محتاج، وبعدين اضغط «إضافة».';
        else if (hint.textContent === 'بسمعك… اتكلم دلوقتي') hint.textContent = 'ماسمعتش حاجة. جرّب تاني أو اكتب.';
        input.focus();
      };
      try { rec.start(); }
      catch { rec = null; mic.classList.remove('on'); hint.textContent = 'الصوت ماشتغلش — اكتب المهمة.'; }
    });
  }

  root.replaceChildren(el('section', { class: 'tasks-view' }, filterBox, listBox), form);

  const redraw = async () => {
    const [list, cats] = await Promise.all([tasks.allTasks(), tasks.categories()]);
    drawFilter(filterBox, cats, list, redraw);
    drawList(listBox, list, cats, redraw);
  };
  redraw();
  const off = db.onChange((tables) => { if (tables.includes('tasks') || tables.includes('categories')) redraw(); });
  // يوم جديد وإنت فاتح التطبيق → الأقسام تتظبط
  const dayTimer = setInterval(() => { if (redraw.day !== today()) { redraw.day = today(); redraw(); } }, 60e3);
  redraw.day = today();
  return () => { off(); clearInterval(dayTimer); };
}

function drawFilter(box, cats, list, redraw) {
  if (!cats.length) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  if (state.cat !== 'all' && !cats.some((c) => c.id === state.cat)) state.cat = 'all';
  const open = list.filter((t) => !t.parent_id && !t.completed_at);
  const chip = (id, label, n) => el('button', {
    type: 'button', class: 'chip' + (state.cat === id ? ' on' : ''), 'aria-pressed': state.cat === id ? 'true' : 'false',
    onclick: () => { state.cat = id; redraw(); },
  }, label, n ? el('span', { class: 'n', text: arNum(n) }) : null);
  box.replaceChildren(
    chip('all', 'الكل', open.length),
    ...cats.map((c) => chip(c.id, c.name, open.filter((t) => t.category_id === c.id).length)),
  );
}

function sortTasks(a, b) {
  return (b.priority || 0) - (a.priority || 0)
    || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'))
    || String(a.created_at || '').localeCompare(String(b.created_at || ''));
}

function drawList(box, list, cats, redraw) {
  const t0 = today();
  const t1 = addDays(t0, 1);
  const catName = Object.fromEntries(cats.map((c) => [c.id, c.name]));
  const subsOf = {};
  for (const t of list) if (t.parent_id) (subsOf[t.parent_id] = subsOf[t.parent_id] || []).push(t);
  let top = list.filter((t) => !t.parent_id);
  if (state.cat !== 'all') top = top.filter((t) => t.category_id === state.cat);

  const groups = [
    { key: 'over', title: 'متأخرة', cls: 'warn', items: [] },
    { key: 'today', title: 'النهارده', items: [] },
    { key: 'tom', title: 'بكرة', items: [] },
    { key: 'later', title: 'بعدين', items: [] },
    { key: 'none', title: 'من غير تاريخ', items: [] },
  ];
  const done = [];
  for (const t of top) {
    if (t.completed_at) { done.push(t); continue; }
    if (!t.due_date) groups[4].items.push(t);
    else if (daysBetween(t.due_date, t0) > 0) groups[0].items.push(t);
    else if (t.due_date === t0) groups[1].items.push(t);
    else if (t.due_date === t1) groups[2].items.push(t);
    else groups[3].items.push(t);
  }

  const out = [];
  const openCount = groups.reduce((a, g) => a + g.items.length, 0);
  if (!openCount && !done.length) {
    out.push(el('div', { class: 'empty' },
      el('div', { class: 'empty-icon', text: '✓' }),
      el('p', { class: 'empty-title', text: state.cat === 'all' ? 'مفيش مهام لسه' : 'مفيش مهام في التصنيف ده' }),
      el('p', { text: 'اكتب أول مهمة تحت، أو دوس على المايك وقولها.' })));
  } else if (!openCount) {
    out.push(el('div', { class: 'empty' },
      el('div', { class: 'empty-icon ok', text: '✓' }),
      el('p', { class: 'empty-title', text: 'خلّصت كل المهام' })));
  }

  for (const g of groups) {
    if (!g.items.length) continue;
    g.items.sort(sortTasks);
    out.push(el('h3', { class: 'group-title ' + (g.cls || '') }, g.title, el('span', { class: 'n', text: arNum(g.items.length) })));
    out.push(el('ul', { class: 'tasks' }, g.items.map((t) => taskRow(t, subsOf[t.id] || [], catName))));
  }

  if (done.length) {
    done.sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)));
    out.push(el('button', {
      type: 'button', class: 'group-title toggle', 'aria-expanded': state.showDone ? 'true' : 'false',
      onclick: () => { state.showDone = !state.showDone; redraw(); },
    }, (state.showDone ? '▾ ' : '◂ ') + 'المكتملة', el('span', { class: 'n', text: arNum(done.length) })));
    if (state.showDone) out.push(el('ul', { class: 'tasks done' }, done.map((t) => taskRow(t, subsOf[t.id] || [], catName))));
  }
  box.replaceChildren(...out);
}

async function toggleDone(t) {
  try {
    const wasDone = !!t.completed_at;
    const res = await tasks.setDone(t.id, !wasDone);
    // مهمة من خطة هدف: إنجاز اليوم في الخطة بيتحرك معاها
    const goalMark = t.goal_day_id ? await goals.onGoalTaskToggle(t, !wasDone) : null;
    if (!wasDone) {
      const msg = res.next ? `خلصت ✓ — الجاية ${dayLabel(res.next.due_date)}` : 'خلصت ✓';
      toast(msg, {
        kind: 'ok', action: 'تراجع',
        onAction: async () => {
          try {
            await tasks.undoDone(res);
            if (goalMark) await goals.restoreDayDone(goalMark.dayId, goalMark.prevDone);
          } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
        },
      });
    }
  } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
}

function taskRow(t, subs, catName) {
  const liveSubs = subs.filter((s) => !s.deleted);
  const doneSubs = liveSubs.filter((s) => s.completed_at).length;
  const meta = [];
  if (t.due_date && !t.completed_at) {
    const late = daysBetween(t.due_date, today()) > 0;
    meta.push(el('span', { class: 'badge' + (late ? ' warn' : '') , text: dayLabel(t.due_date) }));
  }
  if (t.recur) meta.push(el('span', { class: 'badge', text: recurText(t.recur) }));
  if (t.priority) meta.push(el('span', { class: 'badge pri' + t.priority, text: PRI[t.priority].label }));
  if (t.goal_day_id) meta.push(el('span', { class: 'badge ok', text: 'من خطة هدف' }));
  if (t.category_id && catName[t.category_id]) meta.push(el('span', { class: 'badge cat', text: catName[t.category_id] }));
  if (liveSubs.length) meta.push(el('span', { class: 'badge', text: `مهام فرعية ${arNum(doneSubs)}/${arNum(liveSubs.length)}` }));
  if (t.postponed_count >= 3 && !t.completed_at) meta.push(el('span', { class: 'badge warn', text: `اتأجلت ${arNum(t.postponed_count)} مرات` }));
  const rem = tr.remindBadges(t);
  if (rem.length) {
    meta.unshift(...rem.map((b) => el('span', { class: 'badge ' + b.kind },
      el('span', { class: 'clk' }, clockIcon(12)), b.text)));
  }

  return el('li', { class: 'task' + (t.completed_at ? ' is-done' : '') + (t.priority === 3 ? ' p3' : '') + (t.goal_day_id ? ' from-goal' : '') },
    el('button', {
      class: 'check', type: 'button', role: 'checkbox', 'aria-checked': t.completed_at ? 'true' : 'false',
      'aria-label': (t.completed_at ? 'رجّع ' : 'خلّص ') + t.title,
      onclick: () => toggleDone(t),
    }, t.completed_at ? '✓' : ''),
    el('button', { class: 'task-body', type: 'button', onclick: () => openEditor(t.id) },
      el('span', { class: 'task-title', text: t.title }),
      meta.length ? el('span', { class: 'task-meta' }, meta) : null));
}

// ---------- لوحة التعديل ----------
async function openEditor(id) {
  const t = await db.get('tasks', id);
  if (!t || t.deleted) { toast('المهمة دي اتحذفت.', { kind: 'warn' }); return; }
  const cats = await tasks.categories();
  let dirty = false;
  const mark = () => { dirty = true; };

  const title = el('textarea', { class: 'f-title', rows: '2', maxlength: '300', 'aria-label': 'العنوان', oninput: mark });
  title.value = t.title;
  const notes = el('textarea', { rows: '3', maxlength: '4000', placeholder: 'ملاحظات (اختياري)', 'aria-label': 'ملاحظات', oninput: mark });
  notes.value = t.notes || '';

  let pri = t.priority || 0;
  const priBox = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'الأولوية' });
  const drawPri = () => priBox.replaceChildren(...PRI.map((p) => el('button', {
    type: 'button', class: 'seg-btn' + (pri === p.v ? ' on' : '') + ' pri' + p.v, role: 'radio',
    'aria-checked': pri === p.v ? 'true' : 'false', text: p.label,
    onclick: () => { pri = p.v; mark(); drawPri(); },
  })));
  drawPri();

  const due = el('input', { type: 'date', 'aria-label': 'تاريخ الاستحقاق', onchange: mark });
  due.value = t.due_date || '';
  const setDue = (v) => { due.value = v; mark(); };
  const dueRow = el('div', { class: 'row wrap' }, due,
    el('button', { type: 'button', class: 'chip', text: 'النهارده', onclick: () => setDue(today()) }),
    el('button', { type: 'button', class: 'chip', text: 'بكرة', onclick: () => setDue(addDays(today(), 1)) }),
    el('button', { type: 'button', class: 'chip', text: 'مسح', onclick: () => setDue('') }));

  // وقت وتذكير جوه المهمة نفسها: نفس السطر، وبيتحفظ مع «حفظ» زي باقي الحقول
  let rem = { times: tr.cleanTimes(t.remind_times), every: tr.cleanEvery(t.remind_every_min) };
  const remRow = el('button', { type: 'button', class: 'remind-row', 'aria-label': 'وقت وتذكير' });
  drawRemindRow(remRow, rem);
  remRow.addEventListener('click', () => openRemindSheet({
    times: rem.times, every: rem.every, due: due.value,
    onSave: (v) => { rem = v; mark(); drawRemindRow(remRow, rem); },
  }));

  const unitTxt = el('span');
  const drawUnit = () => { unitTxt.textContent = ' ' + ({ daily: 'يوم', weekly: 'أسبوع', monthly: 'شهر' }[freq.value] || ''); };
  const freq = el('select', { 'aria-label': 'التكرار', onchange: () => { mark(); intervalWrap.hidden = !freq.value; drawUnit(); if (freq.value && !due.value) due.value = today(); } },
    el('option', { value: '', text: 'مش بتتكرر' }),
    el('option', { value: 'daily', text: 'يومي' }),
    el('option', { value: 'weekly', text: 'أسبوعي' }),
    el('option', { value: 'monthly', text: 'شهري' }));
  freq.value = t.recur ? t.recur.freq : '';
  const interval = el('input', { type: 'number', min: '1', max: '365', inputmode: 'numeric', class: 'num', 'aria-label': 'كل كام', oninput: mark });
  interval.value = t.recur ? t.recur.interval : 1;
  const intervalWrap = el('label', { class: 'inline', hidden: !t.recur }, 'كل ', interval, unitTxt);
  drawUnit();
  const recurRow = el('div', { class: 'row wrap' }, freq, intervalWrap);

  const cat = el('select', { 'aria-label': 'التصنيف', onchange: async () => {
    mark();
    if (cat.value !== '__new') return;
    const name = prompt('اسم التصنيف الجديد:');
    if (!name || !name.trim()) { cat.value = t.category_id || ''; return; }
    try {
      const c = await tasks.addCategory(name);
      if (![...cat.options].some((o) => o.value === c.id)) cat.insertBefore(el('option', { value: c.id, text: c.name }), cat.lastChild);
      cat.value = c.id;
    } catch (e) { toast(errMsg(e), { kind: 'warn' }); cat.value = t.category_id || ''; }
  } },
    el('option', { value: '', text: 'بدون تصنيف' }),
    ...cats.map((c) => el('option', { value: c.id, text: c.name })),
    el('option', { value: '__new', text: '+ تصنيف جديد…' }));
  cat.value = t.category_id && cats.some((c) => c.id === t.category_id) ? t.category_id : '';

  // المهام الفرعية بتتحفظ فورًا (كل واحدة صف لوحدها)
  const subList = el('ul', { class: 'subs' });
  const subInput = el('input', { type: 'text', placeholder: 'مهمة فرعية…', maxlength: '300', 'aria-label': 'مهمة فرعية جديدة', enterkeyhint: 'done' });
  const subAdd = el('button', { type: 'submit', class: 'btn', text: 'إضافة' });
  const subForm = el('form', { class: 'row' }, subInput, subAdd);
  const drawSubs = async () => {
    const subs = (await tasks.allTasks()).filter((s) => s.parent_id === t.id)
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
    subList.replaceChildren(...subs.map((s) => el('li', { class: 'sub' + (s.completed_at ? ' is-done' : '') },
      el('button', {
        type: 'button', class: 'check small', role: 'checkbox', 'aria-checked': s.completed_at ? 'true' : 'false',
        'aria-label': (s.completed_at ? 'رجّع ' : 'خلّص ') + s.title,
        onclick: async () => { try { await tasks.setDone(s.id, !s.completed_at); drawSubs(); } catch (e) { toast(errMsg(e), { kind: 'warn' }); } },
      }, s.completed_at ? '✓' : ''),
      el('span', { class: 'sub-title', text: s.title }),
      el('button', {
        type: 'button', class: 'icon-btn', 'aria-label': 'احذف ' + s.title, text: '✕',
        onclick: async () => {
          const ids = await tasks.removeTask(s.id);
          drawSubs();
          toast('اتحذفت', { action: 'تراجع', onAction: async () => { await tasks.restoreTasks(ids); drawSubs(); } });
        },
      }))));
  };
  subForm.addEventListener('submit', busy(subAdd, async (e) => {
    e.preventDefault();
    if (!subInput.value.trim()) return;
    await tasks.addTask({ title: subInput.value, parent_id: t.id });
    subInput.value = '';
    await drawSubs();
    subInput.focus();
  }));
  drawSubs();

  const patch = () => ({
    title: title.value,
    notes: notes.value,
    priority: pri,
    due_date: due.value || null,
    recur: freq.value ? { freq: freq.value, interval: Math.max(1, Math.min(365, Math.trunc(Number(interval.value) || 1))) } : null,
    category_id: cat.value && cat.value !== '__new' ? cat.value : null,
    remind_times: rem.times,
    remind_every_min: rem.every,
  });

  const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: 'حفظ' });
  const postponeBtn = el('button', { type: 'button', class: 'btn', text: 'تأجيل' });
  const delBtn = el('button', { type: 'button', class: 'btn danger', text: 'حذف' });
  const postponeBox = el('div', { class: 'postpone', hidden: true });

  const close = openSheet((closeFn) => {
    const doSave = async () => {
      if (!title.value.trim()) { title.focus(); throw new Error('العنوان مايبقاش فاضي.'); }
      await tasks.updateTask(t.id, patch());
      dirty = false;
    };
    saveBtn.addEventListener('click', busy(saveBtn, async () => { await doSave(); closeFn(true); toast('اتحفظت'); }));

    const doPostpone = async (to) => {
      if (!title.value.trim()) { title.focus(); throw new Error('العنوان مايبقاش فاضي.'); }
      await tasks.updateTask(t.id, patch());
      await tasks.postpone(t.id, to);
      dirty = false;
      closeFn(true);
      toast('اتأجلت لـ' + dayLabel(to));
    };
    const otherDate = el('input', { type: 'date', 'aria-label': 'تأجيل لتاريخ', min: addDays(today(), 1) });
    const base = () => (due.value && daysBetween(today(), due.value) >= 0 ? due.value : today());
    postponeBox.replaceChildren(
      el('button', { type: 'button', class: 'chip', text: 'بكرة', onclick: () => doPostpone(addDays(today(), 1)).catch((e) => toast(errMsg(e), { kind: 'warn' })) }),
      el('button', { type: 'button', class: 'chip', text: 'بعد أسبوع', onclick: () => doPostpone(addDays(base(), 7)).catch((e) => toast(errMsg(e), { kind: 'warn' })) }),
      el('label', { class: 'inline' }, 'يوم تاني: ', otherDate),
      el('button', { type: 'button', class: 'chip', text: 'أجّل', onclick: () => {
        if (!otherDate.value) { otherDate.focus(); return; }
        doPostpone(otherDate.value).catch((e) => toast(errMsg(e), { kind: 'warn' }));
      } }));
    postponeBtn.addEventListener('click', () => { postponeBox.hidden = !postponeBox.hidden; });

    delBtn.addEventListener('click', busy(delBtn, async () => {
      const ids = await tasks.removeTask(t.id);
      closeFn(true);
      toast('اتحذفت المهمة', { action: 'تراجع', onAction: () => tasks.restoreTasks(ids).catch((e) => toast(errMsg(e), { kind: 'warn' })) });
    }));

    return el('div', { class: 'sheet-body' },
      sheetHeader('تعديل المهمة', closeFn),
      title,
      notes,
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'الأولوية' }), priBox),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'التاريخ' }), dueRow),
      remRow,
      t.parent_id ? null : el('div', { class: 'field' }, el('span', { class: 'label', text: 'التكرار' }), recurRow),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'التصنيف' }), cat),
      t.parent_id ? null : el('div', { class: 'field' }, el('span', { class: 'label', text: 'مهام فرعية' }), subList, subForm),
      t.goal_day_id ? el('p', { class: 'muted', text: 'المهمة دي متولدة من خطة هدف — كميتها وحالتها بتتظبط من شاشة خطة الهدف.' }) : null,
      el('div', { class: 'actions' }, saveBtn, postponeBtn, delBtn),
      postponeBox);
  }, () => (dirty ? confirm('فيه تعديلات ماتحفظتش. تخرج من غير حفظ؟') : true));
  void close;
}

function micIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  const r = document.createElementNS(ns, 'rect');
  r.setAttribute('x', '9'); r.setAttribute('y', '2'); r.setAttribute('width', '6'); r.setAttribute('height', '11');
  r.setAttribute('rx', '3');
  const p1 = document.createElementNS(ns, 'path');
  p1.setAttribute('d', 'M5 10v1a7 7 0 0 0 14 0v-1');
  const p2 = document.createElementNS(ns, 'path');
  p2.setAttribute('d', 'M12 19v3');
  svg.append(r, p1, p2);
  return svg;
}

// ---------- وقت وتذكير: السطر المشترك ----------
function drawRemindRow(btn, val) {
  const summary = tr.remindSummary({ remind_times: val.times, remind_every_min: val.every });
  btn.className = 'remind-row' + (summary ? ' has' : '');
  btn.replaceChildren(
    el('span', { class: 'ric' }, clockIcon(19)),
    el('span', { class: 'rt', text: 'وقت وتذكير' }),
    el('span', { class: 'rv', text: summary || 'بدون وقت' }),
  );
}

function pad2(n) { return String(n).padStart(2, '0'); }

function hhmm(total) {
  const t = ((total % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(t / 60))}:${pad2(t % 60)}`;
}

// ---------- لوحة وقت وتذكير ----------
// نفس اللوحة في الإضافة السريعة وفي تعديل المهمة: اختيار «تذكير واحد / أكتر من وقت»،
// الوقت نفسه بيتظبط بالدوس عليه (منتقي الوقت الأصلي)، و«+ وقت تاني» بضغطة.
function openRemindSheet({ times, every, due, onSave }) {
  const dueDay = due === 'today' ? today()
    : due === 'tomorrow' ? addDays(today(), 1)
      : (due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : today());
  let list = tr.cleanTimes(times) || tr.defaultTimes(dueDay);
  let rep = tr.cleanEvery(every);

  const segOne = el('button', { type: 'button', class: 'seg-btn', role: 'radio', text: 'تذكير واحد' });
  const segMany = el('button', { type: 'button', class: 'seg-btn', role: 'radio', text: 'أكتر من وقت' });
  const seg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'نوع التذكير' }, segOne, segMany);
  const timeField = el('div', { class: 'field' });
  const addBtn = el('button', { type: 'button', class: 'chip add2', text: '+ وقت تاني' });
  const chk = el('input', { type: 'checkbox' });
  const repN = el('b');
  const repRow = el('label', { class: 'check-row' }, chk,
    el('span', {}, 'وكرّرها كل ', repN, ' دقيقة لحد ما أخلّصها'));
  const repChips = el('div', { class: 'chips small', role: 'radiogroup', 'aria-label': 'كل كام دقيقة' });

  const nextTime = () => {
    const last = tr.parseHHMM(list[list.length - 1]) || { h: 9, m: 0 };
    let total = last.h * 60 + last.m;
    for (let i = 0; i < 48; i++) {
      total += 30;
      const s = hhmm(total);
      if (!list.includes(s)) return s;
    }
    return '09:00';
  };

  const draw = () => {
    const multi = list.length > 1;
    segOne.className = 'seg-btn' + (multi ? '' : ' on');
    segMany.className = 'seg-btn' + (multi ? ' on' : '');
    segOne.setAttribute('aria-checked', String(!multi));
    segMany.setAttribute('aria-checked', String(multi));

    const rows = list.map((tm, i) => {
      const pick = el('input', { type: 'time', class: 'tin', value: tm, 'aria-label': 'وقت التذكير' });
      pick.addEventListener('change', () => {
        const v = tr.cleanTimes([pick.value]);
        if (!v) { pick.value = tm; return; }
        const copy = list.slice();
        copy[i] = v[0];
        list = tr.cleanTimes(copy) || list;
        draw();
      });
      return el('div', { class: 'rtime' },
        el('span', { class: 'tt', text: tr.fmtHHMM(tm) }),
        pick,
        el('button', {
          type: 'button', class: 'icon-btn rm', 'aria-label': 'امسح الوقت', text: '✕',
          onclick: () => {
            list = list.filter((_, k) => k !== i);
            if (!list.length) list = tr.defaultTimes(dueDay);
            draw();
          },
        }));
    });

    timeField.replaceChildren(
      el('span', { class: 'label' }, 'المواعيد ', el('span', { class: 'muted', text: '· ' + dayLabel(dueDay) })),
      ...rows,
      addBtn,
    );

    chk.checked = !!rep;
    repN.textContent = arNum(rep || 15);
    repChips.hidden = !rep;
    repChips.replaceChildren(...tr.EVERY_CHOICES.map((n) => el('button', {
      type: 'button', class: 'chip' + (rep === n ? ' on' : ''), role: 'radio',
      'aria-checked': String(rep === n), text: `${arNum(n)} دقيقة`,
      onclick: () => { rep = n; draw(); },
    })));
  };

  segOne.addEventListener('click', () => { list = [list[0]]; draw(); });
  segMany.addEventListener('click', () => {
    if (list.length > 1) return;
    list = tr.cleanTimes([...list, nextTime()]) || list;
    draw();
  });
  addBtn.addEventListener('click', () => {
    if (list.length >= tr.MAX_TIMES) { toast(`أقصى ${arNum(tr.MAX_TIMES)} أوقات للمهمة الواحدة`); return; }
    list = tr.cleanTimes([...list, nextTime()]) || list;
    draw();
  });
  chk.addEventListener('change', () => { rep = chk.checked ? (rep || 15) : null; draw(); });
  draw();

  const doneBtn = el('button', { type: 'button', class: 'btn primary grow', text: 'تم' });
  const clearBtn = el('button', { type: 'button', class: 'btn', text: 'مسح التذكيرات' });

  openSheet((closeFn) => {
    doneBtn.addEventListener('click', () => {
      const clean = tr.cleanTimes(list);
      onSave({ times: clean, every: clean ? rep : null });
      closeFn(true);
    });
    clearBtn.addEventListener('click', () => { onSave({ times: null, every: null }); closeFn(true); });
    return el('div', { class: 'sheet-body' },
      sheetHeader('وقت وتذكير', closeFn),
      seg,
      timeField,
      repRow,
      repChips,
      el('div', { class: 'actions' }, doneBtn, clearBtn),
      el('p', { class: 'sheet-note', text: 'الإشعار بيوصل والتطبيق مقفول. التكرار بيقف أول ما تعلّم المهمة خلصت.' }));
  }, null, 'remindSheet');
}

function clockIcon(size) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size || 20));
  svg.setAttribute('height', String(size || 20));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const c = document.createElementNS(ns, 'circle');
  c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '9');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 7.5V12l3 1.8');
  svg.append(c, path);
  return svg;
}
