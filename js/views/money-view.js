// js/views/money-view.js
// المالية: عمليات دخل/مصروف بالقروش، تصنيفات قابلة للإضافة والتعديل والحذف، فلتر فترة،
// وإجماليات لكل تصنيف. كل رقم هنا عدد صحيح بالقروش — مفيش float.
// + المصروف المتكرر: بيظهر في إجمالي الشهر من أول الشهر (متوقع)، وحركته بتتسجل لوحدها في يومها.

import * as db from '../db.js';
import * as money from '../money.js';
import * as recurring from '../recurring.js';
import { el, today, arNum, parseYMD, debounce } from '../util.js';
import { toast, openSheet, sheetHeader, errMsg, busy } from '../ui.js';
import { cardHead, emptyState, stat, linkBtn } from './common.js';
import { save as saveRow } from '../rows.js';

const dfmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long' });
const dfmtYear = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
const mfmt = new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric' });

function fmtDay(s) {
  const p = parseYMD(s);
  if (!p) return '';
  const d = new Date(p.y, p.m - 1, p.d);
  return (p.y === new Date().getFullYear() ? dfmt : dfmtYear).format(d);
}

function fmtMonth(m) {
  const b = money.monthBounds(m);
  const p = parseYMD(b.from);
  return mfmt.format(new Date(p.y, p.m - 1, 1));
}

const state = {
  period: 'month',
  month: money.currentMonth(),
  day: today(),
  from: today(),
  to: today(),
};

const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

// منتقي شهر بعناصر التطبيق (مش حقل المتصفح) — عشان يبان عربي دايمًا
function monthPicker(value, onChange) {
  const [y0, m0] = value.split('-').map(Number);
  const nowY = new Date().getFullYear();
  const years = [];
  for (let y = nowY - 3; y <= nowY + 1; y++) years.push(y);
  if (!years.includes(y0)) years.push(y0);
  years.sort((a, b) => a - b);

  const mSel = el('select', { 'aria-label': 'الشهر', style: 'flex:1 1 8rem' },
    ...MONTH_NAMES.map((n, i) => el('option', { value: String(i + 1), text: n })));
  mSel.value = String(m0);
  const ySel = el('select', { 'aria-label': 'السنة', style: 'flex:0 1 6rem' },
    ...years.map((y) => el('option', { value: String(y), text: arNum(y) })));
  ySel.value = String(y0);

  const fire = () => onChange(`${ySel.value}-${String(mSel.value).padStart(2, '0')}`);
  mSel.addEventListener('change', fire);
  ySel.addEventListener('change', fire);
  return el('div', { class: 'row' }, mSel, ySel);
}

// الشهر اللي بيتعرض دلوقتي (لو الفترة مش شهرية، بنستخدم الشهر الحالي)
const shownMonth = () => (state.period === 'month' ? state.month : money.currentMonth());

const STATUS = {
  posted: ['اتسجل', 'ok'],
  expected: ['متوقع', 'sky'],
  skipped: ['ملغي الشهر ده', 'warn'],
  off: ['موقوف', ''],
};

export function mountMoney(root) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);

  const addBtn = el('button', { type: 'button', class: 'btn primary small', text: '+ عملية' });
  addBtn.addEventListener('click', () => { openTxSheet(null, draw).catch((e) => toast(errMsg(e), { kind: 'warn' })); });

  const recBtn = el('button', { type: 'button', class: 'btn small', text: 'مصروف متكرر' });
  recBtn.addEventListener('click', () => { openRecurringSheet(draw).catch((e) => toast(errMsg(e), { kind: 'warn' })); });

  const draw = async () => {
    const [all, cats, recList] = await Promise.all([money.allTx(), money.moneyCategories(), recurring.allRecurring()]);
    const bounds = money.periodBounds(state);
    const list = all.filter((t) => money.inPeriod(t, bounds));
    const nameOf = new Map(cats.map((c) => [c.id, c.name]));

    // ---------- المتكرر: اللي لسه ماتسجلش الشهر ده ----------
    const monthMode = state.period === 'month';
    const exp = monthMode ? await recurring.expected(state.month, recList) : [];
    const expTotal = exp.reduce((a, e) => a + (Number(e.amount_piasters) || 0), 0);

    const actual = money.summarize(list);
    const sum = {
      income: actual.income,
      expense: actual.expense + expTotal,
      net: actual.income - actual.expense - expTotal,
    };
    const total = money.summarize(all);
    const recIds = monthMode ? await recurring.postedIdSet(list) : new Set();

    // ---------- الهيدر ----------
    const head = el('section', { class: 'card hero' },
      el('div', { class: 'card-head' },
        el('h2', {}, el('span', { class: 'dot orange' }), 'المالية'),
        el('div', { class: 'row' }, recBtn, addBtn)),
      el('p', { class: 'muted', text: 'كل المبالغ بتتحسب بالقروش (أعداد صحيحة) — مفيش كسور عشرية بتضيع.' }));

    // ---------- فلتر الفترة ----------
    const periodSeg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'الفترة' },
      ...money.PERIODS.map((p) => el('button', {
        type: 'button', class: 'seg-btn' + (state.period === p.v ? ' on' : ''), role: 'radio',
        'aria-checked': state.period === p.v ? 'true' : 'false', text: p.label,
        onclick: () => { state.period = p.v; draw(); },
      })));

    const label = state.period === 'day' ? fmtDay(bounds.from) : state.period === 'month' ? fmtMonth(state.month) : `${fmtDay(bounds.from)} — ${fmtDay(bounds.to)}`;
    const prevBtn = el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'الفترة السابقة', text: '›' });
    const nextBtn = el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'الفترة التالية', text: '‹' });
    const move = (d) => { Object.assign(state, money.shiftPeriod(state, d)); draw(); };
    prevBtn.addEventListener('click', () => move(1));
    nextBtn.addEventListener('click', () => move(-1));

    let navRow;
    let extraInput = null;
    if (state.period === 'custom') {
      const f = el('input', { type: 'date', value: state.from, 'aria-label': 'من تاريخ' });
      f.addEventListener('change', () => { state.from = f.value; draw(); });
      const t2 = el('input', { type: 'date', value: state.to, 'aria-label': 'لتاريخ' });
      t2.addEventListener('change', () => { state.to = t2.value; draw(); });
      navRow = el('div', { class: 'row wrap' }, f, t2);
    } else {
      navRow = el('div', { class: 'row', style: 'justify-content:space-between' },
        prevBtn, el('span', { style: 'font-weight:600;color:var(--title)', text: label }), nextBtn);
      extraInput = state.period === 'month'
        ? monthPicker(state.month, (v) => { state.month = v; draw(); })
        : el('input', { type: 'date', value: state.day, 'aria-label': 'اليوم', onchange: (e) => { state.day = e.target.value || today(); draw(); } });
    }

    const filterCard = el('section', { class: 'card tight' }, periodSeg, navRow, extraInput);

    // ---------- الإجماليات ----------
    const expenseLine = el('div', { class: 'money-line' },
      el('span', { class: 'k' }, 'إجمالي المصروف',
        expTotal
          ? el('span', { class: 'badge sky', style: 'margin-inline-start:.4rem', text: 'متكرر' })
          : null),
      el('span', { class: 'v out', text: money.formatPiasters(sum.expense, { currency: true }) }));

    // سطر «متكرر» جانب الإجمالي: الجزء اللي لسه ماتسجلش في الشهر ده
    const recLine = expTotal
      ? el('div', { class: 'money-line sub' },
        el('span', { class: 'k', text: `منه متكرر (متوقع) · ${arNum(exp.length)}` }),
        el('span', { class: 'v out', text: money.formatPiasters(expTotal, { currency: true }) }))
      : null;

    const summaryCard = el('section', { class: 'card accent-orange' },
      cardHead('إجماليات الفترة', 'orange'),
      el('div', { class: 'money-summary' },
        el('div', { class: 'money-line' }, el('span', { class: 'k', text: 'إجمالي الدخل' }), el('span', { class: 'v in', text: money.formatPiasters(sum.income, { currency: true }) })),
        expenseLine,
        recLine,
        el('div', { class: 'money-line big' }, el('span', { class: 'k', text: 'الفرق' }), el('span', { class: 'v ' + (sum.net >= 0 ? 'net-pos' : 'net-neg'), text: money.formatPiasters(sum.net, { currency: true }) }))),
      el('div', { class: 'card tight', style: 'background:var(--bg)' },
        el('div', { class: 'money-line' },
          el('span', { class: 'k', text: 'الرصيد الكلي (كل الفترات)' }),
          el('span', { class: 'v ' + (total.net >= 0 ? 'net-pos' : 'net-neg'), text: money.formatPiasters(total.net, { currency: true }) })),
        el('div', { class: 'stat-grid two' },
          stat('دخل كلي', money.formatPiasters(total.income), 'green'),
          stat('مصروف كلي', money.formatPiasters(total.expense), 'coral'))));

    // ---------- المصروف المتكرر (الشهر ده) ----------
    const recCard = monthMode ? await recurringCard(recList, state.month, draw) : null;

    // ---------- مجاميع التصنيفات ----------
    // المتكرر المتوقع بيدخل معاها عشان مجموع التصنيفات يطابق الإجمالي
    const catBase = exp.length
      ? list.concat(exp.map((e) => ({ kind: 'expense', category_id: e.r.category_id, amount_piasters: e.amount_piasters })))
      : list;
    const catTotals = [...money.byCategory(catBase, cats, 'income'), ...money.byCategory(catBase, cats, 'expense')]
      .sort((a, b) => b.total - a.total);
    const maxTotal = catTotals.reduce((m, c) => Math.max(m, c.total), 0) || 1;
    const catRow = (c) => {
      const kind = c.kind;
      const label = c.name === 'بدون تصنيف' ? `بدون تصنيف (${money.kindLabel(kind)})` : c.name;
      return el('div', { class: 'cat-row ' + (kind === 'income' ? 'in' : 'out') },
        el('span', { class: 'nm', text: label }),
        el('span', { class: 'bar' }, el('i', { style: `width:${Math.max(4, Math.round((c.total / maxTotal) * 100))}%` })),
        el('span', { class: 'amt', text: money.formatPiasters(c.total) }));
    };
    const catsCard = el('section', { class: 'card' },
      cardHead('مجاميع التصنيفات في الفترة', 'sky', linkBtn('التصنيفات', () => openCatsSheet(draw))),
      catTotals.length
        ? el('div', {}, catTotals.map(catRow))
        : el('p', { class: 'muted', text: 'مفيش عمليات في الفترة دي.' }));

    // ---------- العمليات ----------
    const txRows = list.map((t) => txRow(t, nameOf.get(t.category_id), draw, recIds.has(t.id)));
    const txCard = el('section', { class: 'card' },
      cardHead('العمليات', 'coral', el('span', { class: 'badge', text: arNum(list.length) })),
      list.length ? el('div', {}, txRows) : emptyState('＋', 'مفيش عمليات في الفترة دي', 'غيّر الفترة أو أضف عملية جديدة.'));

    view.replaceChildren(...[head, filterCard, summaryCard, recCard, catsCard, txCard].filter(Boolean));
  };

  const redraw = debounce(draw, 100);
  recurring.postDue().catch((e) => console.warn('recurring', e)).then(() => draw());
  const off = db.onChange((tables) => {
    if (tables.includes('transactions') || tables.includes('categories') || tables.includes('recurring_expenses')) redraw();
  });
  return () => off();
}

// ---------- كارت المتكرر ----------
async function recurringCard(recList, month, redraw) {
  const rows = await Promise.all(recList.map(async (r) => ({ r, st: await recurring.monthStatus(r, month) })));
  const openManage = () => { openRecurringSheet(redraw).catch((e) => toast(errMsg(e), { kind: 'warn' })); };

  const head = cardHead('المصروف المتكرر', 'purple',
    el('div', { class: 'row' }, linkBtn('إدارة', openManage),
      el('button', { type: 'button', class: 'btn small', text: '+', 'aria-label': 'مصروف متكرر جديد', onclick: openManage })));

  if (!rows.length) {
    return el('section', { class: 'card accent-purple' }, head,
      emptyState('↻', 'مفيش مصاريف متكررة', 'أضف مصروف بييجي كل شهر مرة واحدة (إيجار، اشتراك…) عشان يتحسب لوحده.'),
      el('button', { type: 'button', class: 'btn primary grow', text: '+ مصروف شهري متكرر', onclick: openManage }));
  }

  return el('section', { class: 'card accent-purple' }, head,
    el('p', { class: 'muted', text: 'بيتحسب في إجمالي الشهر من أول الشهر، والحركة بتتسجل لوحدها في يومها.' }),
    el('div', {}, rows.map(({ r, st }) => recRow(r, st, month, redraw))));
}

function recRow(r, st, month, redraw) {
  const [txt, cls] = STATUS[st] || STATUS.expected;
  const name = r.note || 'مصروف متكرر';
  return el('button', {
    type: 'button', class: 'tx out',
    onclick: () => { openRecurringSheet(redraw, r.id).catch((e) => toast(errMsg(e), { kind: 'warn' })); },
  },
  el('span', { class: 'ic', text: '↻' }),
  el('span', { class: 'body' },
    el('span', { class: 't' }, name, el('span', { class: 'badge ' + cls, style: 'margin-inline-start:.35rem', text: txt })),
    el('span', { class: 's', text: `يوم ${arNum(r.day_of_month)} من كل شهر` })),
  el('span', { class: 'amt', text: '−' + money.formatPiasters(r.amount_piasters) }));
}

function txRow(t, catName, redraw, isRecurring) {
  const isIn = t.kind === 'income';
  const title = catName || (t.note ? t.note : isIn ? 'دخل' : 'مصروف');
  const sub = [fmtDay(t.occurred_on), catName && t.note ? t.note : ''].filter(Boolean).join(' · ');
  return el('button', { type: 'button', class: 'tx' + (isIn ? '' : ' out'), onclick: () => { openTxSheet(t, redraw).catch((e) => toast(errMsg(e), { kind: 'warn' })); } },
    el('span', { class: 'ic', text: isIn ? '↓' : (isRecurring ? '↻' : '↑') }),
    el('span', { class: 'body' },
      el('span', { class: 't' }, title,
        isRecurring ? el('span', { class: 'badge purple', style: 'margin-inline-start:.35rem', text: 'متكرر' }) : null),
      el('span', { class: 's', text: sub })),
    el('span', { class: 'amt', text: (isIn ? '+' : '−') + money.formatPiasters(t.amount_piasters) }));
}

// ---------- لوحة عملية ----------
// بنحمّل التصنيفات الأول وبعدين نفتح اللوحة — عشان القايمة ما تبقاش فاضية لحظة الفتح
async function openTxSheet(tx, redraw) {
  const editing = !!tx;
  let kind = tx ? tx.kind : 'expense';
  let cats = [];
  try { cats = await money.moneyCategories(); } catch (e) { toast(errMsg(e), { kind: 'warn' }); }

  const amount = el('input', {
    type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00',
    'aria-label': 'المبلغ', dir: 'ltr',
  });
  amount.value = tx ? money.piastersToInput(tx.amount_piasters) : '';
  const err = el('p', { class: 'form-msg', role: 'alert' });

  const kindSeg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'النوع' });
  const cat = el('select', { 'aria-label': 'التصنيف' });

  const drawCatOptions = () => {
    const opts = [el('option', { value: '', text: 'بدون تصنيف' })];
    for (const c of cats.filter((x) => x.kind === kind)) opts.push(el('option', { value: c.id, text: c.name }));
    opts.push(el('option', { value: '__new', text: '+ تصنيف جديد…' }));
    const keep = cat.value && cat.value !== '__new' ? cat.value : null;
    cat.replaceChildren(...opts);
    const valid = keep && cats.some((c) => c.id === keep && c.kind === kind);
    cat.value = valid ? keep : (tx && tx.category_id && cats.some((c) => c.id === tx.category_id && c.kind === kind) ? tx.category_id : '');
  };

  const drawKind = () => kindSeg.replaceChildren(...money.KINDS.map((k) => el('button', {
    type: 'button', class: 'seg-btn ' + k.v + (kind === k.v ? ' on' : ''), role: 'radio',
    'aria-checked': kind === k.v ? 'true' : 'false', text: k.label,
    onclick: () => { kind = k.v; drawKind(); drawCatOptions(); },
  })));

  cat.addEventListener('change', async () => {
    if (cat.value !== '__new') return;
    const name = prompt('اسم التصنيف الجديد:');
    if (!name || !name.trim()) { drawCatOptions(); return; }
    try {
      const c = await money.addMoneyCategory(kind, name);
      cats.push(c);
      drawCatOptions();
      cat.value = c.id;
    } catch (e) { toast(errMsg(e), { kind: 'warn' }); drawCatOptions(); }
  });

  const when = el('input', { type: 'date', 'aria-label': 'التاريخ' });
  when.value = tx ? tx.occurred_on : today();
  const note = el('input', { type: 'text', maxlength: '500', placeholder: 'وصف (اختياري)', 'aria-label': 'وصف' });
  note.value = tx ? tx.note : '';

  const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: 'حفظ' });
  const delBtn = editing ? el('button', { type: 'button', class: 'btn danger', text: 'حذف' }) : null;

  drawKind();
  drawCatOptions();

  openSheet((closeFn) => {
    saveBtn.addEventListener('click', busy(saveBtn, async () => {
      err.textContent = '';
      try {
        const piasters = money.parseAmount(amount.value);
        const fields = {
          kind,
          amount_piasters: piasters,
          category_id: cat.value && cat.value !== '__new' ? cat.value : null,
          occurred_on: when.value || today(),
          note: note.value,
        };
        if (editing) await money.updateTx(tx.id, fields);
        else await money.addTx(fields);
        closeFn(true);
        toast(editing ? 'اتحفظت العملية' : 'اتضافت العملية', { kind: 'ok' });
        redraw();
      } catch (e) {
        err.textContent = errMsg(e);
        amount.focus();
      }
    }));

    if (delBtn) {
      delBtn.addEventListener('click', busy(delBtn, async () => {
        const row = await money.removeTx(tx.id);
        closeFn(true);
        redraw();
        toast('اتحذفت العملية', {
          action: 'تراجع',
          onAction: () => money.restoreTx(row).then(() => { redraw(); toast('رجعت'); }).catch((e) => toast(errMsg(e), { kind: 'warn' })),
        });
      }));
    }

    return el('div', { class: 'sheet-body' },
      sheetHeader(editing ? 'تعديل عملية' : 'عملية جديدة', closeFn),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'النوع' }), kindSeg),
      el('div', { class: 'field' },
        el('span', { class: 'label', text: 'المبلغ (بالجنيه — مثال: 1250.75)' }), amount, err),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'التصنيف' }), cat),
      el('div', { class: 'row wrap' },
        el('div', { class: 'field', style: 'flex:1 1 140px' }, el('span', { class: 'label', text: 'التاريخ' }), when)),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'وصف' }), note),
      el('div', { class: 'actions' }, saveBtn, delBtn));
  });
}

// ---------- لوحة المصروف المتكرر ----------
// focusId: لو جاي من صف معيّن، بنفتح تعديله على طول
async function openRecurringSheet(redraw, focusId) {
  let cats = [];
  try { cats = await money.moneyCategories(); } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
  const month = shownMonth();
  const close = openSheet((closeFn) => {
    const box = el('div', { class: 'stack' });

    const paint = async () => {
      const list = await recurring.allRecurring();
      if (!list.length) {
        box.replaceChildren(el('p', { class: 'muted', text: 'مفيش مصاريف متكررة لسه. أضف واحد من تحت.' }));
        return;
      }
      const rows = await Promise.all(list.map(async (r) => ({ r, st: await recurring.monthStatus(r, month) })));
      box.replaceChildren(...rows.map(({ r, st }) => {
        const [txt, cls] = STATUS[st] || STATUS.expected;
        const catName = cats.find((c) => c.id === r.category_id);
        return el('button', {
          type: 'button', class: 'tx out',
          onclick: () => { closeFn(true); openRecurringEdit(r, redraw).catch((e) => toast(errMsg(e), { kind: 'warn' })); },
        },
        el('span', { class: 'ic', text: '↻' }),
        el('span', { class: 'body' },
          el('span', { class: 't' }, r.note || catName && catName.name || 'مصروف متكرر'),
          el('span', { class: 's', text: `يوم ${arNum(r.day_of_month)} من كل شهر · ${txt}` })),
        el('span', { class: 'amt', text: '−' + money.formatPiasters(r.amount_piasters) }));
      }));
    };

    const addBtn = el('button', { type: 'button', class: 'btn primary grow', text: '+ مصروف متكرر' });
    addBtn.addEventListener('click', () => { closeFn(true); openRecurringEdit(null, redraw).catch((e) => toast(errMsg(e), { kind: 'warn' })); });

    paint();
    return el('div', { class: 'sheet-body' },
      sheetHeader('المصروف المتكرر', closeFn),
      el('p', { class: 'muted', text: `بيتحسب في إجمالي الشهر من أول يومه، وحركته بتتسجل لوحدها في يومها. الشهور اللي فوق بتتعرض لشهر ${fmtMonth(month)}.` }),
      box,
      el('div', { class: 'actions' }, addBtn));
  });
  if (focusId) {
    const r = await recurring.getRecurring(focusId);
    if (r) { try { close(true); } catch {} await openRecurringEdit(r, redraw); }
  }
  return close;
}

// لوحة إضافة/تعديل قالب متكرر
async function openRecurringEdit(r, redraw) {
  const editing = !!r;
  const month = shownMonth();
  let cats = [];
  try { cats = await money.moneyCategories(); } catch (e) { toast(errMsg(e), { kind: 'warn' }); }

  const amount = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', 'aria-label': 'المبلغ', dir: 'ltr' });
  amount.value = r ? money.piastersToInput(r.amount_piasters) : '';
  const err = el('p', { class: 'form-msg', role: 'alert' });

  const cat = el('select', { 'aria-label': 'التصنيف' });
  const drawCats = () => {
    const opts = [el('option', { value: '', text: 'بدون تصنيف' })];
    for (const c of cats.filter((x) => x.kind === 'expense')) opts.push(el('option', { value: c.id, text: c.name }));
    opts.push(el('option', { value: '__new', text: '+ تصنيف جديد…' }));
    cat.replaceChildren(...opts);
    cat.value = r && r.category_id ? r.category_id : '';
  };
  drawCats();
  cat.addEventListener('change', async () => {
    if (cat.value !== '__new') return;
    const name = prompt('اسم التصنيف الجديد:');
    if (!name || !name.trim()) { drawCats(); return; }
    try {
      const c = await money.addMoneyCategory('expense', name);
      cats.push(c);
      drawCats();
      cat.value = c.id;
    } catch (e) { toast(errMsg(e), { kind: 'warn' }); drawCats(); }
  });

  const day = el('select', { 'aria-label': 'يوم الشهر' },
    ...Array.from({ length: 31 }, (_, i) => el('option', { value: String(i + 1), text: arNum(i + 1) })));
  day.value = String(r ? r.day_of_month : Math.min(new Date().getDate(), 31));

  const note = el('input', { type: 'text', maxlength: '500', placeholder: 'زي: إيجار الشقة', 'aria-label': 'ملاحظة' });
  note.value = r ? r.note : '';

  const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: 'حفظ' });
  const delBtn = editing ? el('button', { type: 'button', class: 'btn danger', text: 'حذف' }) : null;
  const toggleBtn = editing ? el('button', { type: 'button', class: 'btn small', text: r.active ? 'إيقاف المتكرر' : 'تفعيل المتكرر' }) : null;
  const skipped = editing ? recurring.isSkipped(r, month) : false;
  const skipBtn = editing ? el('button', { type: 'button', class: 'btn small', text: skipped ? `رجّع شهر ${fmtMonth(month)}` : `إلغاء شهر ${fmtMonth(month)}` }) : null;

  openSheet((closeFn) => {
    saveBtn.addEventListener('click', busy(saveBtn, async () => {
      err.textContent = '';
      try {
        const piasters = money.parseAmount(amount.value);
        const fields = {
          amount_piasters: piasters,
          category_id: cat.value && cat.value !== '__new' ? cat.value : null,
          day_of_month: Number(day.value),
          note: note.value,
        };
        if (editing) await recurring.updateRecurring(r.id, fields);
        else await recurring.addRecurring(fields);
        closeFn(true);
        toast(editing ? 'اتحفظ المصروف المتكرر' : 'اتضاف المصروف المتكرر', { kind: 'ok' });
        redraw();
      } catch (e) {
        err.textContent = errMsg(e);
        amount.focus();
      }
    }));

    if (delBtn) {
      delBtn.addEventListener('click', busy(delBtn, async () => {
        const prev = await recurring.removeRecurring(r.id);
        closeFn(true);
        redraw();
        toast('اتحذف المصروف المتكرر', {
          action: 'تراجع',
          onAction: () => recurring.restoreRecurring(prev).then(() => { redraw(); toast('رجع'); }).catch((e) => toast(errMsg(e), { kind: 'warn' })),
        });
      }));
    }

    if (toggleBtn) {
      toggleBtn.addEventListener('click', busy(toggleBtn, async () => {
        await recurring.updateRecurring(r.id, { active: !r.active });
        closeFn(true);
        redraw();
        toast(r.active ? 'اتوقف المتكرر' : 'اتفعّل المتكرر');
      }));
    }

    if (skipBtn) {
      skipBtn.addEventListener('click', busy(skipBtn, async () => {
        if (skipped) {
          await recurring.unskipMonth(r.id, month);
          closeFn(true);
          redraw();
          toast(`رجّع شهر ${fmtMonth(month)}`);
        } else {
          const res = await recurring.skipMonth(r.id, month);
          closeFn(true);
          redraw();
          toast(`اتلغى شهر ${fmtMonth(month)} من المتكرر`, {
            action: 'تراجع',
            onAction: async () => {
              await recurring.unskipMonth(r.id, month);
              if (res && res.removed) await saveRow('transactions', { ...res.removed, deleted: false }, res.removed);
              redraw();
              toast('رجع');
            },
          });
        }
      }));
    }

    return el('div', { class: 'sheet-body' },
      sheetHeader(editing ? 'تعديل مصروف متكرر' : 'مصروف شهري متكرر', closeFn),
      el('div', { class: 'field' },
        el('span', { class: 'label', text: 'المبلغ (بالجنيه — مثال: 1250.75)' }), amount, err),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'التصنيف' }), cat),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'يوم الشهر (١–٣١) — لو الشهر أقصر بيتحسب آخر يوم فيه' }), day),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'ملاحظة' }), note),
      editing ? el('div', { class: 'row wrap' }, skipBtn, toggleBtn) : null,
      el('div', { class: 'actions' }, saveBtn, delBtn));
  });
}

// ---------- لوحة التصنيفات ----------
function openCatsSheet(redraw) {
  openSheet((closeFn) => {
    const box = el('div', { class: 'stack' });
    const addKind = { v: 'expense' };
    const name = el('input', { type: 'text', maxlength: '60', placeholder: 'اسم تصنيف جديد', 'aria-label': 'اسم تصنيف جديد' });
    const addSeg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'نوع التصنيف' },
      ...money.KINDS.map((k) => el('button', {
        type: 'button', class: 'seg-btn ' + k.v + (addKind.v === k.v ? ' on' : ''), role: 'radio',
        text: k.label, onclick: () => { addKind.v = k.v; redrawAddSeg(); },
      })));
    const redrawAddSeg = () => {
      [...addSeg.children].forEach((b, i) => b.classList.toggle('on', money.KINDS[i].v === addKind.v));
    };
    const addBtn = el('button', { type: 'button', class: 'btn small', text: 'إضافة' });
    addBtn.addEventListener('click', busy(addBtn, async () => {
      try {
        await money.addMoneyCategory(addKind.v, name.value);
        name.value = '';
        await paint();
        redraw();
      } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    }));

    const paint = async () => {
      const cats = await money.moneyCategories();
      if (!cats.length) {
        box.replaceChildren(el('p', { class: 'muted', text: 'مفيش تصنيفات لسه. أضف واحد من تحت.' }));
        return;
      }
      box.replaceChildren(...cats.map((c) => {
        const row = el('div', { class: 'cat-row' },
          el('span', { class: 'nm' }, c.name, el('span', { class: 'badge ' + (c.kind === 'income' ? 'ok' : 'warn'), style: 'margin-inline-start:.4rem', text: money.kindLabel(c.kind) })),
          el('button', {
            type: 'button', class: 'icon-btn', 'aria-label': 'تعديل ' + c.name, text: '✎',
            onclick: async () => {
              const nn = prompt('الاسم الجديد:', c.name);
              if (!nn || !nn.trim()) return;
              try { await money.renameCategory(c.id, nn); await paint(); redraw(); toast('اتغيّر الاسم'); } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
            },
          }),
          el('button', {
            type: 'button', class: 'icon-btn', 'aria-label': 'حذف ' + c.name, text: '✕',
            onclick: async () => {
              const used = await money.categoryUsage(c.id);
              const msg = used
                ? `التصنيف ده عليه ${arNum(used)} عملية. لو حذفته العمليات هتفضل زي ما هي بس من غير تصنيف. تحذف؟`
                : 'تحذف التصنيف ده؟';
              if (!confirm(msg)) return;
              const row2 = await money.removeCategory(c.id);
              await paint();
              redraw();
              toast('اتحذف التصنيف', {
                action: 'تراجع',
                onAction: async () => {
                  if (row2) await saveRow('categories', { ...row2, deleted: false }, row2);
                  await paint();
                  redraw();
                },
              });
            },
          }));
        return row;
      }));
    };

    paint();
    return el('div', { class: 'sheet-body' },
      sheetHeader('تصنيفات المالية', closeFn),
      el('p', { class: 'muted', text: 'التصنيف بيخص نوعه: تصنيف دخل مش بيظهر في المصروف والعكس.' }),
      box,
      el('div', { class: 'field', style: 'margin-top:.5rem' },
        el('span', { class: 'label', text: 'تصنيف جديد' }),
        addSeg,
        el('div', { class: 'row' }, name, addBtn)));
  });
}
