// js/views/common.js
// قطع واجهة مشتركة بين الشاشات (عنوان كارت، شريط تقدم، حالة فاضية، خانة رقم).

import { el, arNum } from '../util.js';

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
