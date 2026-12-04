/* رسوم بيانية مخصّصة بـ SVG — خفيفة، متجاوبة، بلا مكتبات */

import { num } from './format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function niceMax(value) {
  const safe = Math.max(1, value);
  const exponent = Math.floor(Math.log10(safe));
  const base = 10 ** exponent;
  const fraction = safe / base;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * base;
}

function shortNumber(value) {
  if (value >= 1e9) return `${num(value / 1e9, 1)}G`;
  if (value >= 1e6) return `${num(value / 1e6, 1)}M`;
  if (value >= 1e3) return `${num(value / 1e3, 0)}k`;
  return num(value, value < 10 && value % 1 !== 0 ? 1 : 0);
}

/**
 * Area chart with hover crosshair, animated draw and in-place updates.
 */
export function areaChart(container, options) {
  const {
    series = [],
    labels = [],
    height = 190,
    formatValue = (value) => `${num(value, 2)} Mbps`,
    formatAxis = shortNumber,
    yTicks = 4,
    animate = true,
    curve = false,
  } = options;

  container.classList.add('chart');
  container.style.direction = 'ltr';
  container.innerHTML = '';
  const tooltip = document.createElement('div');
  tooltip.className = 'chart__tooltip';
  container.appendChild(tooltip);

  let current = { series, labels };
  let width = 0;
  let geometry = null;
  let refs = null;
  let uid = Math.random().toString(36).slice(2, 8);

  function build(animateDraw) {
    width = Math.max(260, container.clientWidth || 400);
    const pad = { t: 14, r: 14, b: 22, l: 44 };
    const innerW = Math.max(10, width - pad.l - pad.r);
    const innerH = Math.max(10, height - pad.t - pad.b);
    const count = Math.max(1, current.labels.length);
    const max = niceMax(
      Math.max(1, ...current.series.flatMap((s) => s.data.map((value) => Number(value) || 0)))
    );
    const xAt = (index) => pad.l + (count <= 1 ? innerW / 2 : (index * innerW) / (count - 1));
    const yAt = (value) => pad.t + innerH - (Math.max(0, Number(value) || 0) / max) * innerH;
    geometry = { pad, innerW, innerH, count, max, xAt, yAt };

    const gridLines = [];
    for (let tick = 0; tick <= yTicks; tick += 1) {
      const value = (max / yTicks) * tick;
      const y = yAt(value);
      gridLines.push(
        `<line x1="${pad.l}" x2="${width - pad.r}" y1="${y}" y2="${y}" stroke="currentColor" stroke-opacity="${tick === 0 ? 0.16 : 0.07}" stroke-dasharray="${tick === 0 ? '0' : '3 5'}"/>` +
          `<text x="${pad.l - 8}" y="${y + 3.5}" text-anchor="end" font-size="9.5" fill="currentColor" fill-opacity=".45">${formatAxis(value)}</text>`
      );
    }

    const xLabels = [];
    const step = Math.max(1, Math.ceil(count / 6));
    for (let index = 0; index < count; index += step) {
      xLabels.push(
        `<text x="${xAt(index)}" y="${height - 6}" text-anchor="middle" font-size="9.5" fill="currentColor" fill-opacity=".4">${current.labels[index] ?? ''}</text>`
      );
    }

    const defs = current.series
      .map(
        (s, index) => `
        <linearGradient id="g-${uid}-${index}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${s.color}" stop-opacity=".34"/>
          <stop offset="1" stop-color="${s.color}" stop-opacity="0"/>
        </linearGradient>`
      )
      .join('');

    const paths = current.series
      .map((s, index) => {
        const points = s.data.map((value, i) => `${xAt(i).toFixed(2)},${yAt(value).toFixed(2)}`);
        if (!points.length) return '';
        const line = `M${points.join(' L')}`;
        const area = `${line} L${xAt(count - 1).toFixed(2)},${(pad.t + innerH).toFixed(2)} L${xAt(0).toFixed(2)},${(pad.t + innerH).toFixed(2)} Z`;
        return `
          <path d="${area}" fill="url(#g-${uid}-${index})" stroke="none"/>
          <path class="chart-path" data-line="${index}" d="${line}" fill="none" stroke="${s.color}" stroke-width="2.2"
            stroke-linejoin="round" stroke-linecap="round" pathLength="1"
            style="${animateDraw ? 'stroke-dasharray:1;stroke-dashoffset:1' : ''}"/>`;
      })
      .join('');

    container.querySelector('svg')?.remove();
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('height', String(height));
    svg.style.color = 'var(--muted)';
    svg.innerHTML = `
      <defs>${defs}</defs>
      <g class="grid">${gridLines.join('')}</g>
      <g class="areas">${paths}</g>
      <g class="xlabels">${xLabels.join('')}</g>
      <g class="hover" style="opacity:0">
        <line class="hover-line" y1="${pad.t}" y2="${pad.t + innerH}" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="3 3"/>
        ${current.series
          .map(
            (s, index) =>
              `<circle class="hover-dot" data-dot="${index}" r="4" fill="${s.color}" stroke="var(--bg)" stroke-width="2"/>`
          )
          .join('')}
      </g>
      <rect class="capture" x="${pad.l}" y="${pad.t}" width="${innerW}" height="${innerH}" fill="transparent" style="cursor:crosshair"/>
    `;
    container.insertBefore(svg, tooltip);

    refs = {
      svg,
      areas: svg.querySelector('.areas'),
      grid: svg.querySelector('.grid'),
      xlabels: svg.querySelector('.xlabels'),
      hover: svg.querySelector('.hover'),
      hoverLine: svg.querySelector('.hover-line'),
      hoverDots: [...svg.querySelectorAll('.hover-dot')],
      capture: svg.querySelector('.capture'),
    };

    const move = (event) => {
      const rect = svg.getBoundingClientRect();
      const scale = width / rect.width;
      const localX = (event.clientX - rect.left) * scale;
      const ratio = (localX - pad.l) / innerW;
      const index = Math.round(Math.min(1, Math.max(0, ratio)) * (count - 1));
      const x = xAt(index);
      refs.hover.style.opacity = '1';
      refs.hoverLine.setAttribute('x1', x);
      refs.hoverLine.setAttribute('x2', x);
      current.series.forEach((s, seriesIndex) => {
        const dot = refs.hoverDots[seriesIndex];
        if (!dot) return;
        dot.setAttribute('cx', x);
        dot.setAttribute('cy', yAt(s.data[index] ?? 0));
      });
      tooltip.dataset.show = '1';
      tooltip.innerHTML = `<b>${current.labels[index] ?? ''}</b><br>${current.series
        .map(
          (s) =>
            `<span style="color:${s.color}">●</span> ${s.label}: <b>${formatValue(s.data[index] ?? 0)}</b>`
        )
        .join('<br>')}`;
      const px = (x / width) * rect.width;
      tooltip.style.left = `${px}px`;
      const topValue = Math.max(...current.series.map((s) => Number(s.data[index]) || 0));
      tooltip.style.top = `${(yAt(topValue) / height) * rect.height}px`;
    };

    refs.capture.addEventListener('mousemove', move);
    refs.capture.addEventListener('mouseleave', () => {
      refs.hover.style.opacity = '0';
      tooltip.dataset.show = '0';
    });
  }

  function update(next = {}) {
    current = { series: next.series || current.series, labels: next.labels || current.labels };
    build(false);
  }

  build(animate);
  const observer = new ResizeObserver(() => {
    if (Math.abs(container.clientWidth - width) > 2) build(false);
  });
  observer.observe(container);

  return {
    update,
    destroy() {
      observer.disconnect();
      container.innerHTML = '';
    },
  };
}

/* ---------------- خط مصغّر ---------------- */
export function sparkline(container, { data = [], color = 'var(--accent)', height = 34, filled = true }) {
  container.classList.add('chart');
  container.style.direction = 'ltr';
  const draw = () => {
    const width = Math.max(40, container.clientWidth || 120);
    const max = Math.max(1, ...data.map((value) => Number(value) || 0));
    const count = Math.max(2, data.length);
    const points = data.map((value, index) => {
      const x = (index / (count - 1)) * width;
      const y = height - 2 - ((Number(value) || 0) / max) * (height - 4);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    });
    const id = `sp-${Math.random().toString(36).slice(2, 8)}`;
    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" height="${height}" preserveAspectRatio="none">
        <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${color}" stop-opacity=".35"/>
          <stop offset="1" stop-color="${color}" stop-opacity="0"/>
        </linearGradient></defs>
        ${filled ? `<path d="M${points.join(' L')} L${width},${height} L0,${height} Z" fill="url(#${id})"/>` : ''}
        <path d="M${points.join(' L')}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
      </svg>`;
  };
  draw();
  const observer = new ResizeObserver(draw);
  observer.observe(container);
  return { update(next) { data = next; draw(); }, destroy() { observer.disconnect(); } };
}

/* ---------------- حلقة النسب ---------------- */
export function donut(container, { segments = [], size = 150, thickness = 13, centerLabel = '', centerValue = '' }) {
  container.classList.add('chart');
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  const parts = [];
  let offset = 0;
  for (const segment of segments) {
    const fraction = total > 0 ? segment.value / total : 0;
    const length = fraction * circumference;
    parts.push(
      `<circle r="${radius}" cx="${size / 2}" cy="${size / 2}" fill="none" stroke="${segment.color}"
        stroke-width="${thickness}" stroke-dasharray="${Math.max(0, length - 2)} ${circumference}"
        stroke-dashoffset="${-offset}" stroke-linecap="round" transform="rotate(-90 ${size / 2} ${size / 2})"
        style="transition: stroke-dasharray .7s cubic-bezier(.22,1,.36,1)"/>`
    );
    offset += length;
  }
  container.innerHTML = `
    <div class="donut" style="width:${size}px;height:${size}px">
      <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
        <circle r="${radius}" cx="${size / 2}" cy="${size / 2}" fill="none" stroke="var(--surface-2)" stroke-width="${thickness}"/>
        ${parts.join('')}
      </svg>
      <div class="donut__center"><div><b>${centerValue}</b><span>${centerLabel}</span></div></div>
    </div>`;
  return {};
}

/* ---------------- أعمدة ---------------- */
export function barsChart(container, { rows = [], height = 170, formatValue = (v) => num(v) }) {
  const max = Math.max(1, ...rows.map((row) => (row.in || 0) + (row.out || 0)));
  container.classList.add('bars');
  container.style.height = `${height}px`;
  container.innerHTML = rows
    .map((row) => {
      const total = (row.in || 0) + (row.out || 0);
      const heightPct = Math.max(2, (total / max) * 100);
      const inShare = total > 0 ? (row.in / total) * 100 : 50;
      return `
        <div class="bars__col" title="${row.label}: ${formatValue(total)}">
          <div class="bars__stack" style="height:${heightPct}%">
            <div class="bars__in" style="height:${inShare}%"></div>
            <div class="bars__out" style="height:${100 - inShare}%"></div>
          </div>
          <span class="bars__label">${row.short ?? ''}</span>
        </div>`;
    })
    .join('');
  return {};
}

export { niceMax, shortNumber };
