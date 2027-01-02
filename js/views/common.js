// js/views/common.js
// قطع واجهة مشتركة بين الشاشات (عنوان كارت، شريط تقدم، حالة فاضية، خانة رقم).

import { el, arNum, parseYMD } from '../util.js';
import * as worship from '../worship.js';
import { openSheet, sheetHeader, toast, errMsg, busy } from '../ui.js';

export function cardHead(title, dot, action) {
  return el('div', { class: 'card-head' },
    el('h2', {}, el('span', { class: 'dot' + (dot ? ' ' + dot : '') }), title),
    action || null);
}

export function progressBar(pct, cls) {
  const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
  return el('div', { class: 'progress' + (cls ? ' ' + cls : ''), role: 'progressbar', 'aria-valuenow': String(p), 'aria-valuemin': '0', 'aria-valuemax': '100' },
    el('i', { style: `width:${p}%` }));
}

export function progressRow(pct, cls) {
  return el('div', { class: 'progress-row' }, progressBar(pct, cls), el('span', { class: 'pct', text: `${arNum(Math.round(pct || 0))}٪` }));
}

export function stat(label, value, cls) {
  return el('div', { class: 'stat' + (cls ? ' ' + cls : '') },
    el('span', { class: 'k', text: label }),
    el('span', { class: 'v', text: value }));
}

export function emptyState(icon, title, text, cls) {
  const box = el('div', { class: 'empty-icon' + (cls ? ' ' + cls : '') });
  if (icon instanceof Node) box.append(icon); else box.textContent = icon;
  return el('div', { class: 'empty' },
    box,
    el('p', { class: 'empty-title', text: title }),
    text ? el('p', { text }) : null);
}

export function linkBtn(text, onclick) {
  return el('button', { type: 'button', class: 'link-btn', text, onclick });
}

export function bellIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  const p1 = document.createElementNS(ns, 'path');
  p1.setAttribute('d', 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8');
  const p2 = document.createElementNS(ns, 'path');
  p2.setAttribute('d', 'M13.7 21a2 2 0 0 1-3.4 0');
  svg.append(p1, p2);
  return svg;
}

// لوحة صغيرة لاختيار حالة الصلاة: فرد · جماعة · فاتت (وبدالها «مسح التسجيل»).
// بتتخزن على نفس صف الصلاة في worship_logs.
export function openPrayerSheet(kind, day, onDone) {
  const name = worship.prayerName(kind);
  openSheet((close) => {
    const pick = async (mode) => {
      try {
        await worship.setPrayer(kind, mode, day);
        close(true);
        if (onDone) onDone();
      } catch (e) { toast(errMsg(e), { kind: 'warn' }); }
    };
    const mk = (mode, label, cls) => {
      const b = el('button', { type: 'button', class: 'btn grow' + (cls ? ' ' + cls : ''), text: label });
      b.addEventListener('click', busy(b, () => pick(mode)));
      return b;
    };
    const clear = el('button', { type: 'button', class: 'btn small ghost', text: 'مسح تسجيل الصلاة' });
    clear.addEventListener('click', busy(clear, () => pick(null)));
    return el('div', { class: 'sheet-body' },
      sheetHeader(`صلاة ${name}`, close),
      el('p', { class: 'hint', text: 'اختار حالتها النهاردة. «جماعة» بتتحسب لوحدها في متابعة الأسبوع.' }),
      el('div', { class: 'row wrap' }, mk('alone', 'فرد', ''), mk('jamaa', 'جماعة', 'primary')),
      el('div', { class: 'row wrap' }, mk('missed', 'فاتت', 'ghost')),
      el('div', { class: 'row wrap' }, clear));
  });
}

// ---------- نقط الحالة ----------
// حرف اليوم في الأسبوع (الأسبوع عندنا بيبدأ السبت)
export const DAY_LETTER = ['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'];
export function dayLetter(ymd) {
  const p = parseYMD(ymd);
  if (!p) return '';
  return DAY_LETTER[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()] || '';
}

// صف نقط: عنصر لكل يوم، لونه بيقول حالته من غير ما يفتح حاجة
export function dotsRow(items, { big = false, label = '', onPick = null } = {}) {
  const kids = items.map((x) => {
    const dot = el('span', { class: 'dot-d ' + (x.state || 'none'), title: x.title || '', 'aria-hidden': 'true' });
    // الأيام اللي لسه ما جاتش مش بتتفتح للتعديل
    if (!onPick || x.state === 'future' || x.state === 'later') return dot;
    const b = el('button', { type: 'button', class: 'dot-btn', title: x.title || '', 'aria-label': x.aria || x.title || '' }, dot);
    b.addEventListener('click', () => onPick(x));
    return b;
  });
  return el('div', { class: 'dots-row' + (big ? ' big' : ''), role: 'group', 'aria-label': label }, ...kids);
}

// حروف الأيام فوق صف النقط (نفس ترتيب النقط)
export function weekLetters(items, { big = false } = {}) {
  return el('div', { class: 'dots-week' + (big ? ' big' : ''), 'aria-hidden': 'true' },
    ...items.map((x) => el('span', { text: x.letter || '' })));
}
