// js/views/settings-view.js
// الإعدادات: الحساب، حالة المزامنة، التصدير والاستيراد، والنسخ المحلية التلقائية.

import * as auth from '../auth.js';
import * as sync from '../sync.js';
import * as backup from '../backup.js';
import * as push from '../push.js';
import * as worship from '../worship.js';
import * as db from '../db.js';
import { configError } from '../config.js';
import { el, timeLabel, arNum } from '../util.js';
import { toast, errMsg, busy } from '../ui.js';

const STATUS_TEXT = {
  idle: 'لسه مابدأتش',
  syncing: 'بيتزامن دلوقتي…',
  ok: 'متزامن',
  offline: 'أوفلاين',
  error: 'فيه مشكلة',
  nologin: 'مش داخل بحساب',
  noconfig: 'السحابة مش متظبطة',
  blocked: 'متوقف — حساب مختلف',
};

export function mountSettings(root) {
  const accountBox = el('section', { class: 'card' });
  const notifyBox = el('section', { class: 'card accent-purple' });
  const syncBox = el('section', { class: 'card' });
  const dataBox = el('section', { class: 'card' });
  const aboutBox = el('section', { class: 'card muted-card' });
  root.replaceChildren(el('div', { class: 'settings' }, accountBox, notifyBox, syncBox, dataBox, aboutBox));

  // ---------- الحساب ----------
  const drawAccount = () => {
    const ce = configError();
    const u = auth.currentUser();
    if (ce) {
      accountBox.replaceChildren(el('h2', { text: 'الحساب' }), el('p', { class: 'warn-text', text: ce }));
      return;
    }
    if (u) {
      const out = el('button', { type: 'button', class: 'btn', text: 'تسجيل خروج' });
      out.addEventListener('click', busy(out, async () => {
        if (!confirm('تخرج من الحساب؟ بياناتك هتفضل على الجهاز، والمزامنة هتقف لحد ما تدخل تاني.')) return;
        await auth.signOut();
      }));
      accountBox.replaceChildren(el('h2', { text: 'الحساب' }), el('p', {}, 'داخل بـ ', el('b', { text: u.email || '' })), out);
      return;
    }
    const email = el('input', { type: 'email', autocomplete: 'username', placeholder: 'الإيميل', required: true, 'aria-label': 'الإيميل', dir: 'ltr' });
    const pass = el('input', { type: 'password', autocomplete: 'current-password', placeholder: 'الباسورد', required: true, minlength: '8', 'aria-label': 'الباسورد', dir: 'ltr' });
    const inBtn = el('button', { type: 'submit', class: 'btn primary', text: 'دخول' });
    const upBtn = el('button', { type: 'button', class: 'btn', text: 'حساب جديد' });
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const form = el('form', { class: 'stack' }, email, pass, el('div', { class: 'row' }, inBtn, upBtn), msg);
    form.addEventListener('submit', busy(inBtn, async (e) => {
      e.preventDefault();
      msg.textContent = '';
      try { await auth.signIn(email.value.trim(), pass.value); toast('أهلاً! بنزامن بياناتك…', { kind: 'ok' }); }
      catch (err) { msg.textContent = errMsg(err); }
    }));
    upBtn.addEventListener('click', busy(upBtn, async () => {
      msg.textContent = '';
      if (!email.reportValidity() || !pass.reportValidity()) return;
      try {
        const r = await auth.signUp(email.value.trim(), pass.value);
        msg.textContent = r.needsConfirm ? 'اتعمل الحساب. افتح الإيميل واضغط رابط التأكيد، وبعدين ارجع اضغط «دخول».' : '';
        if (!r.needsConfirm) toast('اتعمل الحساب ودخلت', { kind: 'ok' });
      } catch (err) { msg.textContent = errMsg(err); }
    }));
    accountBox.replaceChildren(el('h2', { text: 'الحساب' }),
      el('p', { class: 'muted', text: 'الدخول بنفس الحساب على الموبايل والكمبيوتر هو اللي بيخلي البيانات واحدة على الاتنين.' }),
      form);
  };

  // ---------- الإشعارات والتطبيق مقفول ----------
  const drawNotify = async () => {
    const st = await push.status();
    const lead = await worship.getPrayerLead();
    const wrem = await worship.getWirdReminders();

    const mainBtn = el('button', {
      type: 'button', class: 'btn' + (st.subscribed ? '' : ' primary'),
      text: st.subscribed ? 'اقفل إشعارات الوصول' : 'شغّل إشعارات الوصول',
    });
    mainBtn.addEventListener('click', busy(mainBtn, async () => {
      if (st.subscribed) { await push.disable(); toast('اتقفلت على الجهاز ده'); }
      else {
        await push.enable();
        await worship.ensureWirdReminders();
        const st2 = await sync.syncNow().then(() => sync.getState()).catch(() => null);
        if (st2 && st2.status !== 'ok') {
          toast('الاشتراك اتحفظ على الجهاز، بس المزامنة مش ناجحة — الإشعارات هتشتغل أول ما يتزامن.', { kind: 'warn', ms: 8000 });
        } else {
          toast('تمام — الإشعارات هتوصل والتطبيق مقفول', { kind: 'ok' });
        }
      }
      drawNotify();
    }));

    const testBtn = el('button', { type: 'button', class: 'btn small', text: 'إشعار تجريبي (بعد دقيقة)' });
    testBtn.addEventListener('click', busy(testBtn, async () => {
      const at = await push.test(60);
      const d = new Date(at);
      toast('اتجدول ' + d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) + ' — اقفل التطبيق واستنى', { kind: 'ok', ms: 8000 });
    }));

    const leadInput = el('input', {
      type: 'number', min: '0', max: '30', step: '1', value: String(lead),
      'aria-label': 'التنبيه قبل الأذان بالدقايق', class: 'lead-input',
    });
    leadInput.addEventListener('change', busy(leadInput, async () => {
      const n = await worship.setPrayerLead(leadInput.value);
      leadInput.value = String(n);
      toast('اتظبط: ' + arNum(n) + ' دقيقة قبل الأذان', { kind: 'ok' });
    }));

    const counts = wrem.reduce((m, x) => { m[x.kind] = (m[x.kind] || 0) + 1; return m; }, {});
    const seen = {};
    const labelOf = (kind) => {
      const base = worship.wirdLabel(kind);
      if (counts[kind] < 2) return base;
      seen[kind] = (seen[kind] || 0) + 1;
      return `${base} ${arNum(seen[kind])}`;
    };
    const BELL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';

    const wirdRows = wrem.map((w, i) => {
      const label = labelOf(w.kind);
      const time = el('input', { type: 'time', value: w.at, 'aria-label': 'موعد ' + label });
      const bell = el('button', {
        type: 'button', class: 'bell' + (w.on ? ' on' : ''), 'aria-pressed': w.on ? 'true' : 'false',
        'aria-label': (w.on ? 'اقفل تنبيه ' : 'شغّل تنبيه ') + label,
      });
      bell.innerHTML = BELL_SVG;
      const commit = async (patch) => {
        const list = (await worship.getWirdReminders()).map((x, j) => (j === i ? { ...x, ...patch } : x));
        await worship.setWirdReminders(list);
        await drawNotify();
      };
      time.addEventListener('change', busy(time, async () => {
        if (!/^\d{2}:\d{2}$/.test(time.value)) { time.value = w.at; return; }
        await commit({ at: time.value });
      }));
      bell.addEventListener('click', busy(bell, () => commit({ on: !w.on })));
      return el('div', { class: 'row wird-row' }, el('span', { class: 'wird-name', text: label }), time, bell);
    });

    notifyBox.replaceChildren(
      el('div', { class: 'card-head' },
        el('h2', { text: 'الإشعارات والتطبيق مقفول' }),
        el('span', { class: 'badge ' + (st.subscribed ? 'ok' : 'purple'), text: st.subscribed ? 'شغالة على الجهاز ده' : 'مقفولة على الجهاز ده' })),
      el('p', { class: 'muted', text: push.statusText(st) }),
      el('div', { class: 'row wrap' }, mainBtn, st.subscribed ? testBtn : null),
      el('p', { class: 'hint', text: 'الإشعار بيوصل والتطبيق مقفول لما: الإذن ممنوح + الجهاز مشترك + الاشتراك اتزامن مع حسابك. لو الموبايل قفل التطبيق من إعدادات البطارية، أو الإشعارات مقفولة من النظام، ممكن ما يوصلش — وأي تذكير فات بيفضل ظاهر «فات موعده» أول ما تفتح التطبيق.' }),
      el('h3', { text: 'قبل الأذان' }),
      el('div', { class: 'row lead-row' }, leadInput, el('span', { class: 'muted lead-note', text: 'دقيقة قبل كل صلاة. تنبيه كل صلاة بيتقفل من «عبادتي».' })),
      el('h3', { text: 'تذكيرات الورد' }),
      ...wirdRows,
      el('p', { class: 'hint', text: 'المواعيد دي بيبعتها السيرفر — مش محتاجة التطبيق يكون مفتوح.' }));
  };

  // ---------- المزامنة ----------
  const nowBtn = el('button', { type: 'button', class: 'btn primary', text: 'زامن دلوقتي' });
  nowBtn.addEventListener('click', busy(nowBtn, () => sync.syncNow()));
  const fullBtn = el('button', { type: 'button', class: 'btn', text: 'سحب كامل من السحابة' });
  fullBtn.addEventListener('click', busy(fullBtn, async () => {
    await sync.fullResync();
    toast('اتسحب كل حاجة من السحابة. مفيش حاجة محلية اتمسحت.');
  }));
  const drawSync = (s) => {
    const lines = [
      el('p', {}, 'الحالة: ', el('b', { class: 'st-' + s.status, text: STATUS_TEXT[s.status] || s.status })),
      el('p', { text: s.pending ? `${arNum(s.pending)} تعديل مستني يتبعت` : 'مفيش تعديلات مستنية' }),
      s.lastOk ? el('p', { class: 'muted', text: 'آخر مزامنة ناجحة: ' + timeLabel(s.lastOk) }) : null,
      s.error ? el('p', { class: 'warn-text', text: s.error }) : null,
    ];
    syncBox.replaceChildren(el('h2', { text: 'المزامنة' }), ...lines.filter(Boolean), el('div', { class: 'row wrap' }, nowBtn, fullBtn));
  };

  // ---------- البيانات ----------
  const expBtn = el('button', { type: 'button', class: 'btn primary', text: 'تصدير كل البيانات (JSON)' });
  expBtn.addEventListener('click', busy(expBtn, async () => {
    const n = await backup.exportAll();
    toast(`اتصدّر ${arNum(n)} صف`, { kind: 'ok' });
  }));
  const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const impBtn = el('button', { type: 'button', class: 'btn', text: 'استيراد من ملف' });
  impBtn.addEventListener('click', () => file.click());
  file.addEventListener('change', busy(impBtn, async () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (!f) return;
    const r = await backup.importText(await f.text());
    toast(`استيراد: ${arNum(r.added)} جديد، ${arNum(r.updated)} اتحدّث، ${arNum(r.skipped)} عندك نسخة أحدث منه` + (r.invalid ? `، ${arNum(r.invalid)} صف بايظ اتساب` : ''), { kind: 'ok', ms: 8000 });
  }));
  const snapList = el('ul', { class: 'snaps' });
  const snapBtn = el('button', { type: 'button', class: 'btn', text: 'اعمل نسخة محلية دلوقتي' });
  snapBtn.addEventListener('click', busy(snapBtn, async () => { await backup.makeSnapshot(); await drawSnaps(); toast('اتعملت نسخة محلية', { kind: 'ok' }); }));
  const drawSnaps = async () => {
    const list = await backup.listSnapshots();
    if (!list.length) { snapList.replaceChildren(el('li', { class: 'muted', text: 'لسه مفيش نسخ تلقائية. أول نسخة بتتعمل لوحدها لما يبقى فيه بيانات.' })); return; }
    snapList.replaceChildren(...list.map((s) => {
      const b = el('button', { type: 'button', class: 'chip', text: 'تنزيل' });
      b.addEventListener('click', busy(b, () => backup.downloadSnapshot(s.id)));
      return el('li', {}, el('span', { text: `${timeLabel(s.created_at)} — ${arNum(s.rows)} صف` }), b);
    }));
  };
  dataBox.replaceChildren(
    el('h2', { text: 'النسخ الاحتياطي' }),
    el('p', { class: 'muted', text: 'الاستيراد بيدمج: بيضيف الناقص ويحدّث الأقدم بس، وعمره ما بيمسح حاجة عندك.' }),
    el('div', { class: 'row wrap' }, expBtn, impBtn), file,
    el('h3', { text: 'نسخ تلقائية على الجهاز (كل أسبوع)' }),
    snapList, snapBtn);
  drawSnaps();

  // ---------- عن الجهاز ----------
  (async () => {
    const dev = await db.deviceId();
    let persist = '';
    if (navigator.storage && navigator.storage.persisted) {
      persist = (await navigator.storage.persisted()) ? 'التخزين محمي من المسح التلقائي' : 'المتصفح ممكن يمسح التخزين لو المساحة قلت — ثبّت التطبيق على الشاشة عشان يتحمي';
    }
    aboutBox.replaceChildren(...[el('p', { class: 'muted', text: 'معرّف الجهاز: ' + dev.slice(0, 8) }), persist ? el('p', { class: 'muted', text: persist }) : null].filter(Boolean));
  })();

  drawAccount();
  drawNotify().catch((e) => console.warn('notify card', e));
  const offA = auth.onAuth(() => { drawAccount(); drawNotify().catch(() => {}); });
  const offS = sync.onState(drawSync);
  return () => { offA(); offS(); };
}
