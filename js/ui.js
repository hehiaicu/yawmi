// js/ui.js
// عناصر واجهة مشتركة: رسالة سريعة (toast) بزرار تراجع، ولوحة تعديل (dialog).

import { el } from './util.js';

let toastTimer = null;
export function toast(msg, opts = {}) {
  const box = document.getElementById('toast');
  clearTimeout(toastTimer);
  box.replaceChildren();
  box.className = 'toast show' + (opts.kind ? ' ' + opts.kind : '');
  box.append(el('span', { text: msg }));
  if (opts.action) {
    box.append(el('button', {
      class: 'toast-btn', type: 'button', text: opts.action,
      onclick: () => { hideToast(); opts.onAction && opts.onAction(); },
    }));
  }
  toastTimer = setTimeout(hideToast, opts.ms || (opts.action ? 6000 : 3500));
}
export function hideToast() {
  const box = document.getElementById('toast');
  box.className = 'toast';
}

// يفتح اللوحة. build(close) بيرجع المحتوى. beforeClose() لو رجعت false الإغلاق يتلغي.
// id: اللوحة اللي تفتح — '#sheet' الافتراضية، أو 'remindSheet' عشان لوحة تفتح فوق لوحة تانية.
export function openSheet(build, beforeClose, id = 'sheet') {
  const d = document.getElementById(id);
  let closed = false;
  const close = (force) => {
    if (closed) return;
    if (!force && beforeClose && beforeClose() === false) return;
    closed = true;
    d.close();
    d.replaceChildren();
  };
  d.replaceChildren(build(close));
  d.oncancel = (e) => { e.preventDefault(); close(false); };
  d.onclick = (e) => { if (e.target === d) close(false); };
  d.showModal();
  return close;
}

export function sheetHeader(title, close) {
  return el('div', { class: 'sheet-head' },
    el('h2', { text: title }),
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'قفل', text: '✕', onclick: () => close(false) }));
}

export function errMsg(e) {
  return (e && e.message) || String(e);
}

// زرار بيستنى عملية: بيتقفل لحد ما تخلص، والخطأ بيظهر كرسالة
export function busy(btn, fn) {
  return async (...a) => {
    if (btn.disabled) return;
    btn.disabled = true;
    try { await fn(...a); }
    catch (e) { console.error(e); toast(errMsg(e), { kind: 'warn' }); }
    finally { btn.disabled = false; }
  };
}
