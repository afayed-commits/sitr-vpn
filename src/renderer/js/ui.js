/* أدوات الواجهة: عناصر، تنبيهات، نوافذ، أرقام متحركة */

import { icon } from './icons.js';

export function h(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function debounce(fn, wait = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function prefersReducedMotion() {
  return document.documentElement.dataset.reduceMotion === '1';
}

/* ---------------- التنبيهات ---------------- */
export function toast({ title, body, level = 'info', timeout = 4200 }) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const icons = { info: 'info', ok: 'checkCircle', warn: 'alert', error: 'alertCircle' };
  const node = h(`
    <div class="toast" data-level="${escapeHtml(level)}" role="status">
      <span class="toast__icon">${icon(icons[level] || 'info')}</span>
      <div class="grow">
        <div class="toast__title">${escapeHtml(title || '')}</div>
        ${body ? `<div class="toast__body">${escapeHtml(body)}</div>` : ''}
      </div>
      <button class="toast__close" aria-label="إغلاق">${icon('x')}</button>
    </div>
  `);
  const close = () => {
    node.style.opacity = '0';
    node.style.transform = 'translateY(-6px)';
    setTimeout(() => node.remove(), 180);
  };
  node.querySelector('.toast__close').addEventListener('click', close);
  root.appendChild(node);
  if (timeout) setTimeout(close, timeout);
  while (root.children.length > 4) root.firstElementChild.remove();
  return close;
}

/* ---------------- النوافذ ---------------- */
let activeModal = null;

export function openModal({ title, subtitle, body, footer, size = '', onClose, closeOnBackdrop = true }) {
  closeModal();
  const backdrop = h(`
    <div class="modal-backdrop" role="presentation">
      <div class="modal ${size}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title || '')}">
        <div class="modal__head">
          <div class="grow">
            <h3>${escapeHtml(title || '')}</h3>
            ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
          </div>
          <button class="btn btn--ghost btn--icon modal__close" data-close aria-label="إغلاق">${icon('x')}</button>
        </div>
        <div class="modal__body"></div>
        ${footer ? '<div class="modal__foot"></div>' : ''}
      </div>
    </div>
  `);
  const bodyNode = backdrop.querySelector('.modal__body');
  if (typeof body === 'string') bodyNode.innerHTML = body;
  else if (body) bodyNode.appendChild(body);
  if (footer) {
    const footNode = backdrop.querySelector('.modal__foot');
    if (typeof footer === 'string') footNode.innerHTML = footer;
    else if (footer) footNode.appendChild(footer);
  }

  const previousFocus = document.activeElement;
  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.style.opacity = '0';
    setTimeout(() => backdrop.remove(), 140);
    document.removeEventListener('keydown', onKey);
    activeModal = null;
    onClose?.();
    previousFocus?.focus?.();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
    if (event.key === 'Tab') {
      const focusables = [...backdrop.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')]
        .filter((el) => !el.disabled && el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('mousedown', (event) => {
    if (closeOnBackdrop && event.target === backdrop) close();
  });
  backdrop.querySelector('[data-close]')?.addEventListener('click', close);
  document.getElementById('modal-root').appendChild(backdrop);
  activeModal = { backdrop, close };
  requestAnimationFrame(() => {
    const focusTarget = backdrop.querySelector('[autofocus]') || backdrop.querySelector('input, button');
    focusTarget?.focus?.();
  });
  return { root: backdrop, body: bodyNode, close };
}

export function closeModal() {
  activeModal?.close();
  activeModal = null;
}

export function confirmDialog({ title, message, confirmText = 'تأكيد', cancelText = 'إلغاء', danger = false }) {
  return new Promise((resolve) => {
    const footer = h(`
      <div class="row" style="width:100%; justify-content:flex-end">
        <button class="btn" data-cancel>${escapeHtml(cancelText)}</button>
        <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-confirm>${escapeHtml(confirmText)}</button>
      </div>
    `);
    const modal = openModal({
      title,
      body: `<p class="dim" style="font-size:.86rem;line-height:1.9">${escapeHtml(message)}</p>`,
      footer,
      size: 'modal--sm',
      onClose: () => resolve(false),
    });
    footer.querySelector('[data-cancel]').addEventListener('click', () => {
      modal.close();
      resolve(false);
    });
    footer.querySelector('[data-confirm]').addEventListener('click', () => {
      modal.close();
      resolve(true);
    });
  });
}

/* ---------------- الأرقام المتحركة ---------------- */
export function animateNumber(node, to, { format = (v) => String(Math.round(v)), duration = 700 } = {}) {
  if (!node) return;
  const from = Number(node.dataset.value || 0);
  const target = Number(to) || 0;
  node.dataset.value = String(target);
  if (prefersReducedMotion() || Math.abs(target - from) < 0.001) {
    node.textContent = format(target);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - progress) ** 3;
    node.textContent = format(from + (target - from) * eased);
    if (progress < 1) requestAnimationFrame(step);
    else node.textContent = format(target);
  };
  requestAnimationFrame(step);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast({ title: 'تم النسخ', body: text.slice(0, 120), level: 'ok' });
  } catch {
    toast({ title: 'تعذّر النسخ', body: 'المتصفح منع الوصول إلى الحافظة', level: 'error' });
  }
}

export function statusMeta(state) {
  switch (state) {
    case 'connected':
      return { label: 'محمي', tone: 'ok', icon: 'shieldCheck', hint: 'اتصال مشفّر نشط' };
    case 'connecting':
      return { label: 'جارٍ الاتصال…', tone: 'warn', icon: 'refresh', hint: 'يتم تجهيز النفق' };
    case 'disconnecting':
      return { label: 'جارٍ الفصل…', tone: 'warn', icon: 'refresh', hint: 'يتم إغلاق النفق' };
    case 'error':
      return { label: 'تعذّر الاتصال', tone: 'err', icon: 'alertCircle', hint: 'راجع السجلات للتفاصيل' };
    default:
      return { label: 'غير متصل', tone: '', icon: 'shieldOff', hint: 'شبكتك مكشوفة' };
  }
}
