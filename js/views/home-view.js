// js/views/home-view.js
// الرئيسية «النهارده»: الخطوة الجاية (أهم مهمة بقاعدة معلنة)، ورد النهارده، شريط الصلوات الخمس،
// وباقي يومك (تذكيرات/خطة/متأخرات/أهداف) — كل حاجة كانت في الرئيسية القديمة ليها مكان واضح هنا.
// كل حاجة بتترسم من البيانات المحلية، فالصفحة بتشتغل أوفلاين بالكامل (المواقيت من الكاش).

import * as db from '../db.js';
import * as tasks from '../tasks.js';
import * as goals from '../goals.js';
import * as reminders from '../reminders.js';
import * as worship from '../worship.js';
import * as wasted from '../wasted.js';
import { el, today, addDays, dayLabel, arNum, daysBetween, debounce, localDay, shortLeft } from '../util.js';
import { toast, openSheet, sheetHeader, errMsg, busy } from '../ui.js';
import { cardHead, emptyState, linkBtn, bellIcon, openPrayerSheet, dotsRow } from './common.js';
import { getPref, setPref, clearPref } from '../prefs.js';

const dateFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const PRI_LABEL = { 3: 'عالية', 2: 'متوسطة', 1: 'منخفضة' };

const greeting = () => (new Date().getHours() < 15 ? 'صباح الخير' : 'مساء الخير');

// ---------- جملة الترحيب القابلة للتعديل ----------
// الضغط على الجملة نفسها بيفتح خانة كتابة في مكانها (مفيش زرار تعديل)،
// وبتتحفظ في settings فبتتزامن بين الأجهزة. فاضية = ترجع الافتراضية (صباح/مساء الخير).
const GREET_PREF = 'greeting_text';
const GREET_MAX = 80;
const cleanGreet = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, GREET_MAX);

function greetBlock(custom, onSaved) {
  const wrap = el('div', { class: 'greet-wrap' });
  const btn = el('button', {
    type: 'button', class: 'greet-btn', text: custom || greeting(),
    'aria-label': 'جملة الترحيب — اضغط عشان تعدّلها',
  });
  btn.addEventListener('click', () => {
    const input = el('input', {
      type: 'text', class: 'tap-input greet-input', value: custom || greeting(),
      maxlength: String(GREET_MAX), autocomplete: 'off', enterkeyhint: 'done',
      'aria-label': 'اكتب جملة الترحيب',
    });
    const saveBtn = el('button', { type: 'button', class: 'btn primary small', text: 'تمام' });
    const resetBtn = el('button', { type: 'button', class: 'btn small ghost', text: 'رجّع الافتراضي' });
    const editor = el('div', { class: 'greet-edit' }, input,
      el('div', { class: 'greet-actions' }, saveBtn, custom ? resetBtn : null));
    let closed = false;
    const cancel = () => { if (closed) return; closed = true; editor.replaceWith(btn); };
    const commit = async (raw) => {
      if (closed) return;
      const txt = cleanGreet(raw);
      closed = true;
      try {
        if (txt) await setPref(GREET_PREF, txt);
        else await clearPref(GREET_PREF);
      } catch (e) {
        closed = false;
        toast(errMsg(e), { kind: 'warn' });
        return;
      }
      editor.replaceWith(btn);
      if (onSaved) onSaved(txt);
    };
    // mousedown بالسالب عشان الضغط على الزرار مايشغّلش blur قبل الـclick
    saveBtn.addEventListener('mousedown', (e) => e.preventDefault());
    resetBtn.addEventListener('mousedown', (e) => e.preventDefault());
    saveBtn.addEventListener('click', () => commit(input.value));
    resetBtn.addEventListener('click', () => commit(''));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    input.addEventListener('blur', () => { commit(input.value); });
    btn.replaceWith(editor);
    input.focus();
    input.select();
  });
  wrap.append(btn);
  return wrap;
}

// ---------- قاعدة «الخطوة الجاية» ----------
// ١) أهم مهمة مستحقة النهارده  ٢) لو مفيش: المتأخرة (الأقدم الأول)  ٣) لو مفيش: الأقرب موعد
// ٤) لو مفيش مواعيد خالص: الأعلى أولوية. القاعدة دي مكتوبة تحت الكارت عشان تبقى معلنة.
export function nextStep(list, t = today()) {
  const open = list.filter((x) => !x.completed_at && !x.deleted && !x.parent_id);
  const byImp = (a, b) => (b.priority || 0) - (a.priority || 0)
    || String(a.created_at || '').localeCompare(String(b.created_at || ''));
  const todayList = open.filter((x) => x.due_date === t).sort(byImp);
  if (todayList.length) return { task: todayList[0], why: 'مستحقة النهارده' };
  const late = open.filter((x) => x.due_date && x.due_date < t)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || byImp(a, b));
  if (late.length) return { task: late[0], why: 'متأخرة' };
  const next = open.filter((x) => x.due_date && x.due_date > t)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || byImp(a, b));
  if (next.length) return { task: next[0], why: 'أقرب موعد' };
  const rest = open.slice().sort(byImp);
  if (rest.length) return { task: rest[0], why: 'أهم مهمة مفتوحة' };
  return { task: null, why: '' };
}

export function mountHome(root) {
  const view = el('div', { class: 'view' });
  root.replaceChildren(view);
  let alive = true;

  const draw = async () => {
    const t = today();
    const [list, goalList, days, rmdList, st, greetPref] = await Promise.all([
      tasks.allTasks(),
      goals.allGoals(),
      goals.allDays(),
      reminders.allReminders(),
      worship.status().catch(() => null),
      getPref(GREET_PREF, '').catch(() => ''),
    ]);
    if (!alive) return;

    const open = list.filter((x) => !x.completed_at && !x.deleted && !x.parent_id);
    const overdue = open.filter((x) => x.due_date && daysBetween(x.due_date, t) > 0);
    const activeGoals = goalList.filter((g) => !g.archived && g.start_date <= t && g.end_date >= t);
    const { overdue: rmLate, upcoming: rmNext } = reminders.split(rmdList);
    let wStats = null;
    try {
      const wRows = await wasted.allWasted();
      wStats = wasted.stats(wRows, t);
    } catch (e) { console.warn('wasted', e); }

    const next = st && st.next ? st.next : null;
    const leftMs = next ? next.at.getTime() - Date.now() : 0;
    const logs = (st && st.logs) || {};
    const times = st && st.times ? st.times : null;
    // لو الصلاة الجاية اتسجلت بدري: السطر يقول «اتصلّت العصر · الجاية المغرب ٥:٠٠ م»
    // ولو لسه ماتسجلتش: العدّاد. ولو فات وقتها ومااتسجلتش، اللي جاية بعدها بتبقى «الجاية» والعدّاد عليها.
    const modes = (st && st.modes) || {};
    const nextMode = next ? modes[next.kind] || null : null;
    const nextLogged = nextMode === 'alone' || nextMode === 'jamaa';
    const nextIdx = next ? worship.PRAYERS.findIndex((p) => p.k === next.kind) : -1;
    const afterPrayer = nextIdx >= 0 && times ? worship.PRAYERS.slice(nextIdx + 1).find((p) => times[p.k]) : null;
    // «اتصلّت العصر جماعة · الجاية المغرب ٥:٠٠ م» / «اتصلّت العصر · …» / «فاتت العصر · …» / عدّاد
    const nextVerb = next
      ? (nextMode === 'jamaa' ? `اتصلّت ${next.name} جماعة`
        : nextMode === 'alone' ? `اتصلّت ${next.name}`
          : nextMode === 'missed' ? `فاتت ${next.name}` : null)
      : null;
    const prayLine = !next
      ? 'حدّد موقعك من «عبادي» عشان مواقيت الصلاة تظهر هنا.'
      : nextVerb
        ? (afterPrayer
          ? `${nextVerb} · الجاية ${afterPrayer.n} ${worship.fmtTime(times[afterPrayer.k])}`
          : `${nextVerb} · خلص النهارده`)
        : (next.day === t ? `فاضل على ${next.name} ${shortLeft(leftMs)}` : `فاضل على ${next.name} (بكرة) ${shortLeft(leftMs)}`);

    // ---------- الهيدر: تحية + تاريخ + سطر الصلاة الجاية ----------
    const head = el('section', { class: 'card hero' },
      el('div', { class: 'hero-title' },
        greetBlock(cleanGreet(greetPref), draw),
        el('span', { class: 'sub', text: dateFmt.format(new Date()) })),
      el('span', { class: 'day-line' + (next ? '' : ' muted'), text: prayLine }));

    // ---------- ١) الخطوة الجاية ----------
    const step = nextStep(list, t);
    const stepCard = el('section', { class: 'card accent-green' },
      cardHead('الخطوة الجاية', null, el('span', { class: 'badge sky', text: step.why || '—' })));

    if (step.task) {
      const task = step.task;
      const startBtn = el('button', { type: 'button', class: 'btn primary small', text: 'ابدأ' });
      startBtn.addEventListener('click', () => openStepSheet(task, draw));
      stepCard.append(el('div', { class: 'next-big' },
        el('span', { class: 't', text: task.title }),
        startBtn));
      const meta = [];
      if (task.due_date) meta.push(el('span', { class: 'badge' + (task.due_date < t ? ' late' : ' warn'), text: task.due_date === t ? 'النهارده' : dayLabel(task.due_date) }));
      if (task.priority) meta.push(el('span', { class: 'badge' + (task.priority === 3 ? ' warn' : ''), text: PRI_LABEL[task.priority] }));
      if (meta.length) stepCard.append(el('div', { class: 'task-meta', style: 'margin-top:-.2rem' }, ...meta));
    } else {
      stepCard.append(emptyState('✓', 'مفيش مهام مفتوحة', 'ابدأ مهمة واحدة صغيرة من تاب المهام.'));
    }

    const others = open.filter((x) => !step.task || x.id !== step.task.id).slice(0, 2);
    if (others.length) {
      stepCard.append(el('div', {}, others.map((x) => el('div', { class: 'step-row' },
        el('button', {
          type: 'button', class: 'check small', 'aria-checked': 'false', 'aria-label': 'خلصت ' + x.title,
          onclick: async () => {
            try { await tasks.setDone(x.id, true); toast('تمام — اتقفلت'); draw(); }
            catch (e) { toast(errMsg(e), { kind: 'warn' }); }
          },
        }),
        el('div', { class: 'body' },
          el('span', { class: 't', text: x.title }),
          el('span', { class: 's', text: [x.due_date ? (x.due_date === t ? 'النهارده' : dayLabel(x.due_date)) : '', x.priority ? PRI_LABEL[x.priority] : ''].filter(Boolean).join(' · ') || 'مفتوحة' }))))));
    }

    stepCard.append(el('button', {
      type: 'button', class: 'btn grow', text: open.length ? `كل المهام (${arNum(open.length)})` : 'المهام',
      onclick: () => { location.hash = '#tasks'; },
    }));
    stepCard.append(el('p', { class: 'muted', style: 'font-size:.78rem', text: 'بنختار: المستحقة النهارده ← المتأخرة ← الأقرب موعد.' }));

    // ---------- ١.٥) هدف اليوم: تحقيق/تفويت من غير ما يفتح حاجة ----------
    // سطر لكل هدف شغال: المطلوب والمنجز وحالته، وتحتهم ٧ نقط لآخر أسبوع من صفوف الخطة نفسها.
    const goalToday = activeGoals.map((g) => {
      const week = goals.weekStates(g, days, t);
      return {
        g,
        row: days.find((d) => d.goal_id === g.id && d.day === t) || null,
        week,
        missed: week.filter((w) => w.state === 'miss').length,
      };
    });
    let goalCard = null;
    if (goalToday.length) {
      const plannedN = goalToday.filter((x) => x.row && x.row.planned_qty > 0).length;
      const hitN = goalToday.filter((x) => x.row && x.row.planned_qty > 0 && x.row.done_qty >= x.row.planned_qty).length;
      goalCard = el('section', { class: 'card accent-sky' },
        cardHead('هدف اليوم', 'sky', el('span', {
          class: 'badge ' + (plannedN && hitN === plannedN ? 'ok' : 'sky'),
          text: plannedN ? `${arNum(hitN)} من ${arNum(plannedN)} تحقق` : 'مفيش مطلوب',
        })),
        ...goalToday.map(({ g, row, week, missed }) => {
          const plan = row ? row.planned_qty : 0;
          const done = row ? row.done_qty : 0;
          const ok = plan > 0 && done >= plan;
          const badge = plan <= 0 ? el('span', { class: 'badge', text: 'مفيش مطلوب' })
            : ok ? el('span', { class: 'badge ok', text: 'تحقق ✓' })
              : el('span', { class: 'badge warn', text: `فاضل ${arNum(Math.max(0, plan - done))}${g.unit ? ' ' + g.unit : ''}` });
          return el('div', { class: 'goal-day' },
            el('div', { class: 'goal-day-top' },
              el('span', { class: 'nm', text: g.title }),
              el('span', { class: 'vv', text: `${arNum(done)} من ${arNum(plan)}` }),
              badge),
            dotsRow(week.map((x) => ({ state: x.state, title: dayLabel(x.day) })), { label: `آخر ٧ أيام — ${g.title}` }),
            missed ? el('span', { class: 'goal-day-miss', text: `${arNum(missed)} يوم اتفوّت الأسبوع ده` }) : null);
        }),
        linkBtn('كل الأهداف', () => { location.hash = '#goals'; }));
    }

    // ---------- ٢) ورد النهارده ----------
    let wird = [];
    try { wird = await worship.wirdToday(t); } catch (e) { wird = []; }
    const wirdDone = wird.filter((w) => w.doneAll).length;
    const wirdCard = el('section', { class: 'card accent-sky' },
      cardHead('ورد النهارده', 'sky', el('span', { class: 'badge sky', text: `${arNum(wirdDone)} من ${arNum(wird.length)}` })));

    if (!wird.length) {
      wirdCard.append(el('p', { class: 'muted', text: 'مفيش ورد متاح.' }));
    } else {
      for (const w of wird) {
        const box = el('button', {
          type: 'button', class: 'check small', 'aria-checked': w.doneAll ? 'true' : 'false', 'aria-label': w.n,
        }, w.doneAll ? '✓' : '');
        box.addEventListener('click', busy(box, async () => {
          try {
            await worship.setWird(w.k, !w.doneAll, t);
            toast(w.doneAll ? `اتشال تيك ${w.n}` : `تمام — ${w.n} خلص`, { kind: 'ok' });
            draw();
          } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
        }));
        // مفيش زرار تعديل: الضغط على الاسم بيفتح خانة لتعديله، والضغط على الرقم بيسجل اللي خلصته النهارده
        // (ولو جزئي)، والضغط على الهدف بيفتح خانة لتعديله — وكلهم بيتحفظوا في نفس مكان «عبادي».
        const nameTap = tapEdit(w.n, {
          kind: 'text', value: w.n, maxLen: worship.WIRD_NAME_MAX,
          aria: `اسم ${w.n} — اضغط عشان تعدله`,
          onSave: async (s) => { await worship.setWirdName(w.k, s); toast(`الاسم بقى «${s}»`); draw(); },
        });
        const doneTap = tapEdit(arNum(w.done), {
          value: w.done, min: 0, max: Math.max(w.target, w.done),
          aria: `المنجز من ${w.n} — اضغط عشان تسجله`,
          onSave: async (n) => { await worship.setLog(w.k, n, t); toast(`${w.n}: ${arNum(n)} من ${arNum(w.target)}`); draw(); },
        });
        const targetTap = tapEdit(`${arNum(w.target)} ${w.unitPlural}`, {
          value: w.target, min: 1, max: 1000, suffix: ` ${w.unitPlural}`,
          aria: `هدف ${w.n} — اضغط عشان تعدله`,
          onSave: async (n) => { await worship.setWirdTarget(w.k, n); toast(`هدف ${w.n} بقى ${arNum(n)} ${w.unitPlural}`); draw(); },
        });
        wirdCard.append(el('div', { class: 'step-row' + (w.doneAll ? ' is-done' : '') },
          box,
          el('div', { class: 'body' },
            el('span', { class: 't' }, nameTap),
            el('span', { class: 's' },
              doneTap, ' من ', targetTap,
              w.doneAll ? ' · خلص' : ` · فاضل ${arNum(Math.max(0, w.target - w.done))}`))));
      }
      wirdCard.append(el('p', { class: 'muted', style: 'font-size:.78rem', text: 'التيك بيسجل في نفس بيانات «عبادي» على الجهاز وفي السحابة.' }));
    }

    // ---------- ٣) شريط الصلوات ----------
    const doneCount = worship.prayersDone(logs);
    const stripCard = el('section', { class: 'card tight accent-purple' },
      cardHead('صلوات النهارده', 'purple', linkBtn('عبادتي', () => { location.hash = '#worship'; })));

    if (!times) {
      stripCard.append(el('p', { class: 'muted', text: st && st.loc
        ? 'مش قادر أجيب مواقيت النهارده دلوقتي — افتح «عبادتي» لما يكون فيه نت أو استخدم الحساب المحلي.'
        : 'حدّد موقعك من «عبادتي» عشان الشريط يظهر.' }));
    } else {
      const boxes = worship.PRAYERS.map((p) => {
        const isNext = next && next.kind === p.k && next.day === t;
        const mode = modes[p.k] || null;
        const isDone = mode === 'alone' || mode === 'jamaa';
        const b = el('button', {
          type: 'button',
          class: 'pray-box' + (isDone ? ' done' : '') + (mode === 'jamaa' ? ' jamaa' : '')
            + (mode === 'missed' ? ' missed' : '') + (isNext && !isDone ? ' next' : ''),
          'aria-label': `${p.n} — ${mode === 'jamaa' ? 'جماعة' : mode === 'alone' ? 'فرد' : mode === 'missed' ? 'فاتت' : 'لسه'}`,
          title: `${p.n} · ${worship.fmtTime(times[p.k])}`,
        },
        el('b', { text: p.n }),
        el('small', { text: mode === 'jamaa' ? 'جماعة' : mode === 'missed' ? 'فاتت' : worship.fmtTime(times[p.k]) }));
        b.addEventListener('click', () => openPrayerSheet(p.k, t, draw));
        return b;
      });
      stripCard.append(el('div', { class: 'pray-strip' }, ...boxes));
      const jm = (st && st.jamaa) || null;
      // العدّاد في شرائح منفصلة عن سطر الصلاة: النص المختلط مع وقت لاتيني (5:00 م)
      // كان بيخلي الأرقام تترتب بصريًا غلط في العربي (bidi)، فبقى كل عدّاد في عنصره.
      stripCard.append(el('p', { class: 'pray-note' }, el('b', { text: prayLine })));
      stripCard.append(el('div', { class: 'pray-stats' },
        el('span', { dir: 'rtl', text: `اتصلّت ${arNum(doneCount)} من ${arNum(worship.PRAYERS.length)}` }),
        jm && jm.thisWeek ? el('span', { dir: 'rtl', text: `جماعة ${arNum(jm.thisWeek)}` }) : null));
    }

    // ---------- ٤) الوقت الضايع ----------
    // سطر واحد: رقم النهاردة (أو «سجّل رقم النهاردة») + الأسبوع، وبيفتح شاشة الوقت الضايع.
    let wastedCard = null;
    if (wStats) {
      const todayTxt = wStats.todayMin > 0
        ? `النهاردة ${wasted.fmtMin(wStats.todayMin)}`
        : 'سجّل رقم النهاردة';
      const weekTxt = wStats.weekMin > 0 ? ` · الأسبوع ${wasted.fmtMin(wStats.weekMin)}` : '';
      wastedCard = el('section', { class: 'card accent-coral' },
        cardHead('الوقت الضايع', 'coral', linkBtn('التفاصيل', () => { location.hash = '#wasted'; })),
        el('button', {
          type: 'button', class: 'rest-row',
          onclick: () => { location.hash = '#wasted'; },
        },
        el('span', { class: 't', text: todayTxt + weekTxt }),
        el('span', { class: 'chev', text: '‹' })));
    }

    // ---------- ٤) باقي يومك ----------
    const restRows = [];
    const planRows = activeGoals.map((g) => ({ g, row: days.find((d) => d.goal_id === g.id && d.day === t) }))
      .filter((x) => x.row && x.row.planned_qty > 0);
    if (planRows.length) {
      const first = planRows[0];
      restRows.push(restRow(
        'خطة الأهداف',
        `المطلوب النهارده: ${arNum(first.row.planned_qty - Math.min(first.row.done_qty, first.row.planned_qty))}${first.g.unit ? ' ' + first.g.unit : ''} من «${first.g.title}»`,
        () => { location.hash = '#plan'; }));
    }
    if (rmLate.length) {
      restRows.push(restRow('تذكير فات', `${arNum(rmLate.length)} تذكير فات موعده — افتح التذكيرات`, () => { location.hash = '#reminders'; }, 'late'));
    }
    if (rmNext.length) {
      const r = rmNext[0];
      restRows.push(restRow('التذكيرات القادمة',
        `${r.title} — ${reminders.fmtWhen(r.remind_at)}${rmNext.length > 1 ? ` (+${arNum(rmNext.length - 1)})` : ''}`,
        () => { location.hash = '#reminders'; }, null, bellIcon()));
    }
    if (overdue.length) {
      restRows.push(restRow('متأخرات', `${arNum(overdue.length)} مهمة متأخرة — شوفها في المهام`, () => { location.hash = '#tasks'; }, 'late'));
    }
    if (activeGoals.length) {
      restRows.push(restRow('أهدافك الجارية', `${arNum(activeGoals.length)} هدف شغال دلوقتي — تابع التقدم`, () => { location.hash = '#goals'; }));
    }
    if (!restRows.length) {
      restRows.push(restRow('يومك فاضي', 'مفيش تذكيرات ولا خطة ولا متأخرات — استمتع.', null));
    }

    const restCard = el('section', { class: 'card' },
      cardHead('باقي يومك', 'coral'),
      ...restRows);

    view.replaceChildren(...[head, stepCard, goalCard, wirdCard, stripCard, wastedCard, restCard].filter(Boolean));
  };

  // إعادة الرسم بتستنى لو فيه خانة تعديل مفتوحة — عشان الكتابة ما تضيعش من تحت إيده
  const redraw = debounce(() => { if (!view.querySelector('input.tap-input')) draw(); }, 120);
  draw();
  const off = db.onChange((tables) => {
    if (tables.some((t) => ['tasks', 'goals', 'goal_days', 'reminders', 'worship_logs', 'settings', 'wasted_logs'].includes(t))) redraw();
  });
  const timer = setInterval(redraw, 60e3);
  return () => { alive = false; off(); clearInterval(timer); };
}

// نص/رقم بيتحول لخانة تعديل بالضغط عليه — من غير زرار تعديل.
// الحفظ بـEnter أو بالخروج من الخانة، والإلغاء بـEsc أو بالخروج وهي فاضية/غلط.
function tapEdit(text, { kind = 'number', value, min, max, maxLen, suffix, aria, onSave }) {
  const isText = kind === 'text';
  const btn = el('button', { type: 'button', class: 'tap-num' + (isText ? ' tap-name' : ''), 'aria-label': aria, text });
  btn.addEventListener('click', () => {
    const input = el('input', {
      type: 'text', inputmode: isText ? 'text' : 'numeric', autocomplete: 'off',
      pattern: isText ? null : '[0-9]*', maxlength: isText ? String(maxLen || 40) : null,
      class: 'tap-input' + (isText ? ' tap-text' : ''), 'aria-label': aria, enterkeyhint: 'done',
      value: String(value),
    });
    const edit = el('span', { class: 'tap-edit' }, input, suffix ? el('span', { text: suffix }) : null);
    let closed = false;
    const cancel = () => { if (closed) return; closed = true; edit.replaceWith(btn); };
    const read = () => (isText ? cleanText(input.value) : digits(input.value));
    const wrong = (v) => (isText ? !v : (!Number.isFinite(v) || v < min || v > max));
    const commit = async (strict) => {
      if (closed) return;
      const v = read();
      if (wrong(v)) {
        if (!strict) { cancel(); return; }
        toast(isText ? 'الاسم مينفعش يكون فاضي.' : `اكتب رقم من ${plainNum(min)} لـ${plainNum(max)}`, { kind: 'warn' });
        input.focus();
        input.select();
        return;
      }
      closed = true;
      if (v === value) { edit.replaceWith(btn); return; }
      try {
        await onSave(v);
      } catch (e) {
        closed = false;
        toast(errMsg(e), { kind: 'warn' });
        input.focus();
        input.select();
      }
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(true); }
      else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    // الخروج من الخانة: بيحفظ لو القيمة صح، ويرجع زي ما كان لو فاضية أو غلط
    input.addEventListener('blur', () => { commit(false); });
    btn.replaceWith(edit);
    input.focus();
    input.select();
  });
  return btn;
}

// أرقام عربية/فارسية أو لاتينية → رقم صحيح. فاضي أو فيه حاجة تانية = NaN
function digits(raw) {
  const s = String(raw || '').replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).trim();
  if (!/^\d+$/.test(s)) return NaN;
  return Number(s);
}

// نص الاسم: مسافات زيادة تتشال، وأي حاجة فاضية = ''
const cleanText = (raw) => String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();

// رقم من غير فاصل آلاف (رسالة «من ٠ لـ١٠٠٠» تبقى واضحة)
const plainNum = (n) => new Intl.NumberFormat('ar-EG', { useGrouping: false }).format(n);

// صف في «باقي يومك»: بيفتح الشاشة المعنية
function restRow(kind, text, onclick, cls, icon) {
  return el('button', { type: 'button', class: 'rest-row', onclick: onclick || undefined },
    icon ? el('span', { class: 'ic' }, icon) : null,
    el('span', { class: 't' + (cls === 'late' ? ' late' : ''), text }),
    el('span', { class: 'n', text: kind }),
    el('span', { class: 'chev', text: '‹' }));
}

// ---------- لوحة «الخطوة الجاية» ----------
function openStepSheet(task, redraw) {
  openSheet((close) => {
    const done = el('button', { type: 'button', class: 'btn primary grow', text: 'خلصتها' });
    done.addEventListener('click', busy(done, async () => {
      try { await tasks.setDone(task.id, true); close(true); redraw(); toast('تمام — اتقفلت', { kind: 'ok' }); }
      catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    }));
    const later = el('button', { type: 'button', class: 'btn', text: 'أجّلها لبكرة' });
    later.addEventListener('click', busy(later, async () => {
      try { await tasks.postpone(task.id, addDays(today(), 1)); close(true); redraw(); toast('اتأجلت لبكرة'); }
      catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    }));
    const open = el('button', { type: 'button', class: 'btn', text: 'افتح في المهام' });
    open.addEventListener('click', () => { close(true); location.hash = '#tasks'; });

    return el('div', { class: 'sheet-body' },
      sheetHeader('الخطوة الجاية', close),
      el('p', { class: 'f-title', text: task.title }),
      el('div', { class: 'task-meta' },
        task.due_date ? el('span', { class: 'badge', text: task.due_date === today() ? 'النهارده' : dayLabel(task.due_date) }) : null,
        task.priority ? el('span', { class: 'badge', text: PRI_LABEL[task.priority] }) : null),
      el('div', { class: 'actions' }, done, later),
      open);
  });
}
