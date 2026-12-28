// js/views/reminders-view.js
// التذكيرات: إضافة/تعديل/حذف، تعليم كمكتمل، قايمة القادم، وحالة الإشعارات بصراحة
// (الإشعارات المجدولة مش مضمونة، والتطبيق بيوري «فات موعده» أول ما يتفتح).

import * as db from '../db.js';
import * as reminders from '../reminders.js';
import * as notify from '../notify.js';
import * as push from '../push.js';
import { el, arNum, debounce, today } from '../util.js';
import { toast, openSheet, sheetHeader, errMsg, busy } from '../ui.js';
import { cardHead, emptyState, bellIcon } from './common.js';

const RECUR_LABEL = { daily: 'يوم', weekly: 'أسبوع', monthly: 'شهر' };

function recurText(r) {
  if (!r) return '';
  const unit = RECUR_LABEL[r.freq];
  if (r.interval === 1) return 'كل ' + unit;
  if (r.interval === 2) return 'كل ' + { daily: 'يومين', weekly: 'أسبوعين', monthly: 'شهرين' }[r.freq];
  return `كل ${arNum(r.interval)} ${{ daily: 'أيام', weekly: 'أسابيع', monthly: 'شهور' }[r.freq]}`;
}

export function mountReminders(root) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);
  let showDone = false;

  const addBtn = el('button', { type: 'button', class: 'btn primary small', text: '+ تذكير' });
  addBtn.addEventListener('click', () => openSheet2(null, draw));

  const draw = async () => {
    const list = await reminders.allReminders();
    const { overdue, upcoming, done } = reminders.split(list);
    const perm = notify.permission();

    // ---------- الإشعارات ----------
    const permBtn = perm === 'denied' ? null : el('button', {
      type: 'button', class: 'btn small ' + (perm === 'granted' ? '' : 'primary'),
      text: perm === 'granted' ? 'جرّب إشعار' : 'اسمح بالإشعارات',
    });
    if (permBtn) permBtn.addEventListener('click', busy(permBtn, async () => {
      if (perm === 'granted') {
        const ok = await notify.testNotification();
        toast(ok ? 'بعتناه — شوف الإشعار' : 'المتصفح رفض يعرض الإشعار', { kind: ok ? 'ok' : 'warn' });
        return;
      }
      try {
        const p = await notify.requestPermission();
        if (p === 'granted') toast('تمام، الإشعارات مسموحة', { kind: 'ok' });
        else if (p === 'denied') toast('الإشعارات مرفوضة — تقدر تسمحها من إعدادات الموقع في المتصفح', { kind: 'warn' });
        draw();
      } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    }));

    const pst = await push.status();
    const notifyCard = el('section', { class: 'card accent-purple notify-box' },
      cardHead('الإشعارات', 'purple'),
      el('div', { class: 'notify-state' },
        el('span', { class: 'badge ' + (pst.subscribed ? 'ok' : perm === 'denied' ? 'late' : 'purple'),
          text: pst.subscribed ? 'شغالة والتطبيق مقفول' : notify.permissionText(perm) }),
        el('span', { class: 'muted', text: pst.subscribed ? 'التذكيرات بتوصل من السيرفر.' : (perm === 'granted' ? 'التنبيه بيظهر والتطبيق مفتوح بس.' : '') })),
      el('p', { class: 'muted', text: pst.subscribed
        ? 'الإشعارات شغالة على الجهاز ده: بتوصل والتطبيق مقفول. لو النظام قفل التطبيق من إعدادات البطارية ممكن تتأخر، وأي تذكير فات بيفضل ظاهر هنا بعلامة «فات موعده».'
        : 'من غير إشعارات الوصول، التنبيه بيظهر والتطبيق مفتوح بس. عشان التذكيرات توصل والتطبيق مقفول، شغّل إشعارات الوصول من الإعدادات.' }),
      el('div', { class: 'row wrap' },
        permBtn || el('p', { class: 'muted', text: 'عشان تسمح بالإشعارات: من المتصفح ← إعدادات الموقع ← الإشعارات ← السماح، وبعدين افتح الشاشة دي تاني.' }),
        pst.subscribed ? null : el('button', {
          type: 'button', class: 'btn small', text: 'إشعارات الوصول',
          onclick: () => { location.hash = '#settings'; },
        })));

    // ---------- القايمة ----------
    const rowFor = (r, late) => {
      const check = el('button', {
        type: 'button', class: 'check', role: 'checkbox',
        'aria-checked': r.completed_at ? 'true' : 'false',
        'aria-label': (r.completed_at ? 'رجّع ' : 'خلّص ') + r.title,
      }, r.completed_at ? '✓' : '');
      check.addEventListener('click', async () => {
        try {
          if (r.completed_at) { await reminders.uncompleteReminder(r.id); draw(); return; }
          const res = await reminders.completeReminder(r.id);
          draw();
          toast(res.recurring && res.next ? `اتعلم كمكتمل — الجاي ${reminders.fmtWhen(res.next)}` : 'اتعلم كمكتمل', {
            kind: 'ok', action: 'تراجع',
            onAction: async () => {
              if (res.recurring) await reminders.updateReminder(r.id, { remind_at: r.remind_at });
              else await reminders.uncompleteReminder(r.id);
              draw();
            },
          });
        } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
      });
      const body = el('button', { type: 'button', class: 'rmd-body', onclick: () => openSheet2(r, draw) },
        el('span', { class: 'rmd-title', text: r.title }),
        el('span', { class: 'rmd-when' },
          el('span', { text: reminders.fmtWhen(r.remind_at) }),
          r.recur ? el('span', { class: 'badge purple', text: recurText(r.recur) }) : null,
          late ? el('span', { class: 'badge late', text: reminders.agoLabel(r.remind_at) }) : null));
      return el('div', { class: 'rmd' + (late ? ' late' : '') + (r.completed_at ? ' is-done' : '') }, check, body);
    };

    const sections = [];
    if (overdue.length) {
      sections.push(el('h3', { class: 'group-title warn' }, 'فات موعده', el('span', { class: 'n', text: arNum(overdue.length) })));
      sections.push(...overdue.map((r) => rowFor(r, true)));
    }
    if (!list.length) {
      sections.push(emptyState(bellIcon(), 'مفيش تذكيرات لسه', 'اكتب تذكير بموعد، والتطبيق هينبهك وهو مفتوح ويوريك اللي فات أول ما تفتحه.', 'purple'));
    } else {
      sections.push(el('h3', { class: 'group-title' }, 'القادم', el('span', { class: 'n', text: arNum(upcoming.length) })));
      if (upcoming.length) sections.push(...upcoming.map((r) => rowFor(r, false)));
      else sections.push(el('p', { class: 'muted', text: 'مفيش تذكيرات جاية. أضف واحد من الزرار اللي فوق.' }));
    }

    if (done.length) {
      const toggle = el('button', {
        type: 'button', class: 'group-title toggle', 'aria-expanded': showDone ? 'true' : 'false',
        onclick: () => { showDone = !showDone; draw(); },
      }, (showDone ? '▾ ' : '◂ ') + 'خلصوا', el('span', { class: 'n', text: arNum(done.length) }));
      sections.push(toggle);
      if (showDone) sections.push(...done.map((r) => rowFor(r, false)));
    }

    const listCard = el('section', { class: 'card' }, cardHead('تذكيراتي', 'purple', addBtn), ...sections);
    view.replaceChildren(notifyCard, listCard);
  };

  const redraw = debounce(draw, 100);
  draw();
  const off = db.onChange((tables) => { if (tables.includes('reminders')) redraw(); });
  const timer = setInterval(redraw, 60e3);
  return () => { off(); clearInterval(timer); };
}

// ---------- لوحة تذكير ----------
function openSheet2(r, redraw) {
  const editing = !!r;
  const title = el('input', { type: 'text', maxlength: '200', placeholder: 'مثال: اتصل بالمريض', 'aria-label': 'عنوان التذكير' });
  title.value = r ? r.title : '';
  const when = el('input', { type: 'datetime-local', 'aria-label': 'الموعد' });
  when.value = r ? reminders.isoToLocalInput(r.remind_at) : reminders.defaultRemindInput();

  const freq = el('select', { 'aria-label': 'التكرار' },
    el('option', { value: '', text: 'مش بيتكرر' }),
    el('option', { value: 'daily', text: 'كل يوم' }),
    el('option', { value: 'weekly', text: 'كل أسبوع' }),
    el('option', { value: 'monthly', text: 'كل شهر' }));
  freq.value = r && r.recur ? r.recur.freq : '';
  const interval = el('input', { type: 'number', min: '1', max: '365', inputmode: 'numeric', class: 'num', 'aria-label': 'كل كام' });
  interval.value = r && r.recur ? String(r.recur.interval) : '1';
  const unitTxt = el('span', { text: ' ' + ({ daily: 'يوم', weekly: 'أسبوع', monthly: 'شهر' }[freq.value] || '') });
  const intervalWrap = el('label', { class: 'inline', hidden: !freq.value }, 'كل ', interval, unitTxt);
  freq.addEventListener('change', () => {
    intervalWrap.hidden = !freq.value;
    unitTxt.textContent = ' ' + ({ daily: 'يوم', weekly: 'أسبوع', monthly: 'شهر' }[freq.value] || '');
  });

  const err = el('p', { class: 'form-msg', role: 'alert' });
  const saveBtn = el('button', { type: 'button', class: 'btn primary grow', text: 'حفظ' });
  const delBtn = editing ? el('button', { type: 'button', class: 'btn danger', text: 'حذف' }) : null;

  openSheet((closeFn) => {
    saveBtn.addEventListener('click', busy(saveBtn, async () => {
      err.textContent = '';
      try {
        const iso = reminders.localInputToISO(when.value);
        if (!iso) throw new Error('اختار تاريخ ووقت صحيحين.');
        const recur = freq.value
          ? { freq: freq.value, interval: Math.max(1, Math.min(365, Math.trunc(Number(interval.value) || 1))) }
          : null;
        if (editing) await reminders.updateReminder(r.id, { title: title.value, remind_at: iso, recur });
        else await reminders.addReminder({ title: title.value, remind_at: iso, recur });
        closeFn(true);
        toast(editing ? 'اتحفظ التذكير' : 'اتضاف التذكير', { kind: 'ok' });
        redraw();
      } catch (e) { err.textContent = errMsg(e); }
    }));

    if (delBtn) {
      delBtn.addEventListener('click', busy(delBtn, async () => {
        const row = await reminders.removeReminder(r.id);
        closeFn(true);
        redraw();
        toast('اتحذف التذكير', {
          action: 'تراجع',
          onAction: () => reminders.restoreReminder(row).then(() => { redraw(); toast('رجع'); }).catch((e) => toast(errMsg(e), { kind: 'warn' })),
        });
      }));
    }

    return el('div', { class: 'sheet-body' },
      sheetHeader(editing ? 'تعديل التذكير' : 'تذكير جديد', closeFn),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'العنوان' }), title),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'التاريخ والوقت' }), when, err),
      el('div', { class: 'field' }, el('span', { class: 'label', text: 'التكرار' }),
        el('div', { class: 'row wrap' }, freq, intervalWrap)),
      el('div', { class: 'actions' }, saveBtn, delBtn),
      el('p', { class: 'muted', text: 'التذكير المتكرر بيتقدّم للموعد الجاي لما تعلّمه كمكتمل.' }));
  });
}

void today;
