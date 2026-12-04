/* قطع واجهة قابلة لإعادة الاستخدام */

import { icon } from './icons.js';
import { escapeHtml } from './ui.js';
import { latencyLevel, latencyText, num, protocolLabel } from './format.js';

export function pageHeader({ eyebrow, title, subtitle, actions = '' }) {
  return `
    <div class="page-header">
      <div>
        ${eyebrow ? `<div class="page-header__eyebrow">${escapeHtml(eyebrow)}</div>` : ''}
        <h1>${escapeHtml(title)}</h1>
        ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
      </div>
      ${actions ? `<div class="page-header__actions">${actions}</div>` : ''}
    </div>`;
}

export function cardHead(title, { iconName, sub, actions = '' } = {}) {
  return `
    <div class="card__head">
      <div>
        <div class="card__title">${iconName ? icon(iconName) : ''}${escapeHtml(title)}</div>
        ${sub ? `<div class="card__sub">${escapeHtml(sub)}</div>` : ''}
      </div>
      ${actions ? `<div class="card__actions">${actions}</div>` : ''}
    </div>`;
}

export function switchRow({ key, title, desc, checked, disabled = false, badge = '' }) {
  return `
    <div class="switch-row">
      <div class="switch-row__text">
        <div class="switch-row__title">${escapeHtml(title)} ${badge}</div>
        ${desc ? `<div class="switch-row__desc">${escapeHtml(desc)}</div>` : ''}
      </div>
      <label class="switch">
        <input type="checkbox" data-setting="${escapeHtml(key)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}/>
        <span class="switch__track"></span>
        <span class="switch__thumb"></span>
      </label>
    </div>`;
}

export function emptyState({ iconName = 'info', title, text = '', action = '' }) {
  return `
    <div class="empty">
      <div class="empty__icon">${icon(iconName)}</div>
      <h4>${escapeHtml(title)}</h4>
      ${text ? `<p>${escapeHtml(text)}</p>` : ''}
      ${action}
    </div>`;
}

export function monogram(code, { large = false, label = '' } = {}) {
  const safe = String(code || 'XX').toUpperCase().slice(0, 2);
  return `<span class="monogram ${large ? 'monogram--lg' : ''}" title="${escapeHtml(label || safe)}">${escapeHtml(safe)}</span>`;
}

export function latencyBadge(ms) {
  const level = latencyLevel(ms);
  const text = latencyText(ms);
  const cls = level === 'fast' ? 'chip--ok' : level === 'medium' ? 'chip--warn' : level === 'slow' ? 'chip--err' : '';
  return `<span class="chip ${cls}"><span class="latency" data-level="${level}"><i></i><i></i><i></i></span>${escapeHtml(text)}</span>`;
}

export function protocolBadge(protocol) {
  return `<span class="chip">${icon(protocol === 'proxy' ? 'route' : protocol === 'wireguard' ? 'zap' : 'lock')}${escapeHtml(protocolLabel(protocol))}</span>`;
}

export function stateChip(state) {
  const map = {
    connected: ['محمي', 'chip--ok', 'shieldCheck'],
    connecting: ['جارٍ الاتصال', 'chip--warn', 'refresh'],
    disconnecting: ['جارٍ الفصل', 'chip--warn', 'refresh'],
    error: ['خطأ', 'chip--err', 'alertCircle'],
    disconnected: ['غير متصل', '', 'shieldOff'],
  };
  const [label, cls, iconName] = map[state] || map.disconnected;
  return `<span class="chip ${cls}">${icon(iconName)}${label}</span>`;
}

export function kvList(rows) {
  return `<dl class="kv">${rows
    .map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${value}</dd>`)
    .join('')}</dl>`;
}

export function kpiCard({ id, label, iconName, value, unit = '', hint = '', spark = false, tone = '' }) {
  return `
    <div class="card card--hover kpi">
      <div class="kpi__top">
        <span class="kpi__label">${iconName ? icon(iconName) : ''}${escapeHtml(label)}</span>
        ${tone ? `<span class="chip ${tone}">مباشر</span>` : ''}
      </div>
      <div class="kpi__value"><span class="num" data-kpi="${id}">${escapeHtml(value)}</span>${unit ? `<small>${escapeHtml(unit)}</small>` : ''}</div>
      <div class="kpi__foot"><span>${escapeHtml(hint)}</span></div>
      ${spark ? `<div class="kpi__spark" data-spark="${id}"></div>` : ''}
    </div>`;
}

export function formatCount(value) {
  return num(value);
}
