/* نقطة الدخول للواجهة: الحالة، التنقل، الأحداث، الهيكل */

import { call, on } from './api.js';
import { icon } from './icons.js';
import * as F from './format.js';
import { $, $$, h, escapeHtml, toast, openModal, closeModal, confirmDialog } from './ui.js';
import { PAGES } from './pages/index.js';
import { stateChip } from './parts.js';

const NAV = [
  { id: 'dashboard', label: 'لوحة التحكم', icon: 'dashboard' },
  { id: 'servers', label: 'الخوادم', icon: 'server' },
  { id: 'stats', label: 'الإحصاءات', icon: 'chart' },
  { id: 'protection', label: 'الحماية', icon: 'shield' },
  { id: 'diagnostics', label: 'التشخيص', icon: 'activity' },
  { id: 'logs', label: 'السجلات', icon: 'terminal' },
  { id: 'settings', label: 'الإعدادات', icon: 'settings' },
];

const state = {
  ready: false,
  page: 'dashboard',
  snapshot: null,
  session: null,
  net: {
    inBps: 0,
    outBps: 0,
    seriesIn: new Array(60).fill(0),
    seriesOut: new Array(60).fill(0),
    labels: new Array(60).fill(''),
  },
  latency: {},
  logs: [],
  logQuery: { level: 'debug', search: '' },
  diagnostics: null,
  diagnosticsProgress: [],
  capture: new URLSearchParams(location.search).get('capture') === '1',
};

let charts = [];
let cleanups = [];
let liveHooks = new Set();
const pageRoot = () => document.getElementById('page-root');

/* ---------------- السمة ---------------- */
const media = window.matchMedia('(prefers-color-scheme: dark)');

function resolvedTheme() {
  const setting = state.snapshot?.settings?.theme || 'dark';
  if (setting === 'system') return media.matches ? 'dark' : 'light';
  return setting;
}

function applyDocumentSettings() {
  const settings = state.snapshot?.settings || {};
  document.documentElement.dataset.theme = resolvedTheme();
  document.documentElement.dataset.accent = settings.accent || 'teal';
  document.documentElement.dataset.reduceMotion = settings.reduceMotion ? '1' : '0';
  $$('[data-theme-set]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.themeSet === (settings.theme || 'system')));
  });
}

media.addEventListener('change', () => {
  if ((state.snapshot?.settings?.theme || 'dark') === 'system') applyDocumentSettings();
});

/* ---------------- الهيكل ---------------- */
function renderNav() {
  const nav = document.getElementById('nav');
  const serversCount = state.snapshot?.servers?.length || 0;
  const errors = state.logs.filter((entry) => entry.level === 'error').length;
  nav.innerHTML = `
    <div class="nav__label">مساحة العمل</div>
    ${NAV.map(
      (item) => `
      <button class="nav__item" data-nav="${item.id}" aria-current="${state.page === item.id ? 'page' : 'false'}" title="${item.label}">
        ${icon(item.icon)}
        <span>${item.label}</span>
        ${item.id === 'servers' && serversCount ? `<span class="nav__badge">${F.num(serversCount)}</span>` : ''}
        ${item.id === 'logs' && errors ? `<span class="nav__badge">${F.num(errors)}</span>` : ''}
      </button>`
    ).join('')}
  `;
  $$('[data-nav]', nav).forEach((button) => {
    button.addEventListener('click', () => setPage(button.dataset.nav));
  });
}

function renderChrome() {
  const status = state.snapshot?.status || { state: 'disconnected' };
  const settings = state.snapshot?.settings || {};
  const meta = {
    connected: ['محمي', 'محمي'],
    connecting: ['جارٍ الاتصال', 'جارٍ الاتصال'],
    disconnecting: ['جارٍ الفصل', 'جارٍ الفصل'],
    error: ['خطأ', 'خطأ'],
    disconnected: ['غير متصل', 'غير متصل'],
  }[status.state] || ['غير متصل', 'غير متصل'];

  const titlebar = document.getElementById('titlebar-status');
  titlebar.dataset.state = status.state;
  titlebar.querySelector('span').textContent = meta[0];

  const dot = document.getElementById('side-dot');
  dot.className = `dot ${status.state === 'connected' ? 'dot--pulse' : ''}`;
  dot.style.background =
    status.state === 'connected'
      ? 'var(--ok)'
      : status.state === 'connecting' || status.state === 'disconnecting'
        ? 'var(--warn)'
        : status.state === 'error'
          ? 'var(--err)'
          : 'var(--faint)';

  const sideState = document.getElementById('side-state');
  sideState.textContent = meta[1];
  sideState.style.color =
    status.state === 'connected' ? 'var(--ok)' : status.state === 'error' ? 'var(--err)' : '';

  const server = status.server || state.snapshot?.servers?.find((item) => item.id === state.snapshot?.selectedServerId);
  const sideServer = document.getElementById('side-server');
  sideServer.textContent = status.session
    ? `${server?.name || 'خادم'} • ${F.bytesText(status.session.bytesIn + status.session.bytesOut)}`
    : server
      ? `الخادم المحدد: ${server.name}`
      : 'أضف خادمًا لبدء الحماية';

  const sideConnect = document.getElementById('side-connect');
  sideConnect.textContent =
    status.state === 'connected' || status.state === 'connecting' ? 'قطع الاتصال' : 'اتصال سريع';

  document.getElementById('side-version').textContent = `سِتر ${state.snapshot?.app?.version || '1.0'}`;

  $$('[data-theme-set]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.themeSet === (settings.theme || 'system')));
  });

  const nav = document.getElementById('nav');
  if (nav) {
    const serversBadge = nav.querySelector('[data-nav="servers"] .nav__badge');
    const count = state.snapshot?.servers?.length || 0;
    if (serversBadge) serversBadge.textContent = F.num(count);
  }
}

function setWindowIcons() {
  const map = { minimize: 'minimize', maximize: 'maximize', close: 'x' };
  $$('[data-window]').forEach((button) => {
    button.innerHTML = icon(map[button.dataset.window]);
    button.addEventListener('click', async () => {
      if (button.dataset.window === 'minimize') await call('window.minimize');
      else if (button.dataset.window === 'maximize') {
        const maximized = await call('window.maximize');
        button.innerHTML = icon(maximized ? 'restore' : 'maximize');
        button.setAttribute('aria-label', maximized ? 'استعادة' : 'تكبير');
      } else await call('window.close');
    });
  });
}

/* ---------------- التنقل ---------------- */
async function setPage(id, { preserveScroll = false, detectEngines = true, loadLogs = true } = {}) {
  const page = PAGES[id];
  if (!page) return;
  const main = document.getElementById('main');
  const scroll = main.scrollTop;
  cleanups.forEach((fn) => {
    try {
      fn();
    } catch {
      /* ignore */
    }
  });
  cleanups = [];
  charts.forEach((chart) => chart.destroy?.());
  charts = [];
  liveHooks.clear();

  state.page = id;
  $$('[data-nav]').forEach((button) => {
    button.setAttribute('aria-current', button.dataset.nav === id ? 'page' : 'false');
  });

  /* نجلب السجلات قبل الرسم مرة واحدة فقط؛ إعادة الرسم لا تعيد جلبها. */
  if (id === 'logs' && loadLogs) await refreshLogs({ shouldRerender: false });

  const element = page.render(ctx);
  pageRoot().innerHTML = '';
  pageRoot().appendChild(element);
  element.classList.add('page-enter');
  page.mount?.(element, ctx);
  /*
   * لا نعيد الكشف آليًا من rerender؛ فrerender تستدعي setPage، وبما أن الكشف
   * كان يستدعي rerender بدوره كان ذلك يخلق حلقة لا نهائية عند فتح الإعدادات.
   */
  if (detectEngines && (id === 'settings' || id === 'diagnostics')) {
    call('engine.detect')
      .then((engines) => {
        state.snapshot.engines = engines;
        if (state.page === id) rerender();
      })
      .catch(() => {});
  }
  main.scrollTop = preserveScroll ? scroll : 0;
  renderNav();
}

function rerender() {
  if (!state.ready) return;
  setPage(state.page, { preserveScroll: true, detectEngines: false, loadLogs: false });
}

/* ---------------- الإجراءات ---------------- */
async function toggleConnection() {
  const status = state.snapshot?.status;
  try {
    if (status?.state === 'connected' || status?.state === 'connecting') {
      await call('engine.disconnect');
    } else {
      const serverId = state.snapshot?.selectedServerId;
      if (!serverId) {
        toast({ title: 'لا يوجد خادم', body: 'أضف خادمًا أولًا من صفحة الخوادم', level: 'warn' });
        setPage('servers');
        return;
      }
      const result = await call('engine.connect', { serverId });
      if (result && result.ok === false) {
        toast({ title: 'تعذّر الاتصال', body: result.error, level: 'error', timeout: 7000 });
      }
    }
  } catch (error) {
    toast({ title: 'تعذّر تنفيذ الطلب', body: error.message, level: 'error', timeout: 7000 });
  }
}

async function connectTo(serverId) {
  try {
    await call('servers.select', { id: serverId });
    state.snapshot.selectedServerId = serverId;
    const result = await call('engine.connect', { serverId });
    if (result && result.ok === false) {
      toast({ title: 'تعذّر الاتصال', body: result.error, level: 'error', timeout: 7000 });
    }
  } catch (error) {
    toast({ title: 'تعذّر الاتصال', body: error.message, level: 'error' });
  }
}

async function updateSetting(key, value) {
  try {
    const settings = await call('settings.update', { [key]: value });
    state.snapshot.settings = settings;
    applyDocumentSettings();
    renderChrome();
    return true;
  } catch (error) {
    toast({ title: 'لم يتم حفظ الإعداد', body: error.message, level: 'error' });
    rerender();
    return false;
  }
}

async function pingAll(ids) {
  toast({ title: 'جارٍ قياس زمن الاستجابة', body: 'يتم اختبار الخوادم عبر TCP', level: 'info' });
  try {
    const latency = await call('servers.ping', { ids });
    state.latency = latency;
    for (const server of state.snapshot.servers) {
      server.latency = latency[server.id] ?? server.latency;
    }
    rerender();
    const ok = Object.values(latency).filter((value) => value > 0).length;
    toast({ title: 'اكتمل القياس', body: `${F.num(ok)} خادم استجاب`, level: 'ok' });
  } catch (error) {
    toast({ title: 'فشل القياس', body: error.message, level: 'error' });
  }
}

async function runDiagnostics() {
  state.diagnosticsProgress = [];
  state.diagnostics = null;
  if (state.page !== 'diagnostics') await setPage('diagnostics');
  else rerender();
  try {
    const report = await call('diagnostics.run');
    state.diagnostics = report;
    state.snapshot.diagnostics = report;
    rerender();
  } catch (error) {
    toast({ title: 'تعذّر إكمال الفحص', body: error.message, level: 'error' });
  }
}

/* ---------------- السجلات ---------------- */
async function refreshLogs({ shouldRerender = true } = {}) {
  try {
    state.logs = await call('logs.list', { ...state.logQuery, limit: 300 });
    if (shouldRerender && state.page === 'logs') rerender();
  } catch {
    /* ignore */
  }
}

/* ---------------- التحديثات الحيّة ---------------- */
function pushSample(sample) {
  state.net.inBps = sample.inBps;
  state.net.outBps = sample.outBps;
  state.net.seriesIn.push(sample.inBps / 1e6);
  state.net.seriesIn.shift();
  state.net.seriesOut.push(sample.outBps / 1e6);
  state.net.seriesOut.shift();
  state.net.labels.push(new Date(sample.at || Date.now()).toLocaleTimeString('ar', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  state.net.labels.shift();
  for (const hook of liveHooks) {
    try {
      hook(sample);
    } catch {
      /* ignore */
    }
  }
  updateLiveNodes();
}

function updateLiveNodes() {
  const session = state.session || state.snapshot?.status?.session;
  const rateIn = F.rate(state.net.inBps);
  const rateOut = F.rate(state.net.outBps);
  $$('[data-live="rate-in"]').forEach((node) => (node.textContent = rateIn.text));
  $$('[data-live="rate-out"]').forEach((node) => (node.textContent = rateOut.text));
  $$('[data-live="rate-in-value"]').forEach((node) => (node.textContent = F.num(rateIn.value, 2)));
  $$('[data-live="rate-out-value"]').forEach((node) => (node.textContent = F.num(rateOut.value, 2)));
  if (session) {
    $$('[data-live="timer"]').forEach((node) => (node.textContent = F.duration(session.seconds)));
    $$('[data-live="session-in"]').forEach((node) => (node.textContent = F.bytesText(session.bytesIn)));
    $$('[data-live="session-out"]').forEach((node) => (node.textContent = F.bytesText(session.bytesOut)));
    $$('[data-live="session-total"]').forEach(
      (node) => (node.textContent = F.bytesText((session.bytesIn || 0) + (session.bytesOut || 0)))
    );
    $$('[data-live="requests"]').forEach((node) => (node.textContent = F.num(session.requests || 0)));
    $$('[data-live="blocked"]').forEach((node) => (node.textContent = F.num(session.blocked || 0)));
  }
}

/* ---------------- الاشتراكات ---------------- */
function subscribe() {
  on('engine:state', (payload) => {
    if (!state.snapshot) return;
    state.snapshot.status = { ...state.snapshot.status, state: payload.state, server: payload.server, error: payload.error };
    if (payload.state === 'connected') {
      state.session = null;
      call('engine.status').then((status) => {
        state.snapshot.status = status;
        updateLiveNodes();
      });
    }
    if (payload.state === 'disconnected' || payload.state === 'error') state.session = null;
    renderChrome();
    if (['dashboard', 'servers', 'protection'].includes(state.page)) rerender();
  });

  on('session:update', (session) => {
    state.session = session;
    updateLiveNodes();
  });

  on('net:sample', pushSample);

  on('servers:changed', (servers) => {
    state.snapshot.servers = servers;
    renderChrome();
    if (['servers', 'dashboard'].includes(state.page)) rerender();
  });

  on('latency:update', (latency) => {
    state.latency = latency;
    for (const server of state.snapshot.servers) server.latency = latency[server.id] ?? server.latency;
    if (['servers', 'dashboard'].includes(state.page)) rerender();
  });

  on('settings:changed', (settings) => {
    state.snapshot.settings = settings;
    applyDocumentSettings();
    renderChrome();
    if (state.page === 'settings') rerender();
  });

  on('stats:changed', (stats) => {
    state.snapshot.stats = stats;
    if (state.page === 'stats' || state.page === 'dashboard') rerender();
  });

  on('wifi:update', (wifi) => {
    state.snapshot.wifi = wifi;
    if (state.page === 'protection') rerender();
  });

  on('killswitch:status', (status) => {
    state.snapshot.killswitch = status;
    if (state.page === 'protection') rerender();
  });

  on('toast', (payload) => toast(payload));
  on('ip:update', (ip) => {
    state.snapshot.lastIp = ip;
    if (state.page === 'dashboard') rerender();
  });
  on('blocker:hit', () => {
    if (state.snapshot) state.snapshot.counters.blocked += 1;
  });

  on('diagnostics:progress', (payload) => {
    const existing = state.diagnosticsProgress.find((step) => step.id === payload.id);
    if (existing) Object.assign(existing, payload);
    else state.diagnosticsProgress.push(payload);
    if (state.page === 'diagnostics') {
      const row = document.querySelector(`[data-diag-step="${payload.id}"]`);
      if (row) {
        row.dataset.status = payload.status;
        const detail = row.querySelector('.diag-step__detail');
        if (detail) detail.textContent = payload.detail || '';
        const stateIcon = row.querySelector('.diag-step__state');
        if (stateIcon) stateIcon.innerHTML = icon(payload.status === 'running' ? 'refresh' : payload.status === 'pass' ? 'check' : payload.status === 'fail' ? 'x' : 'alert');
      }
    }
  });

  on('diagnostics:done', (report) => {
    state.diagnostics = report;
    state.snapshot.diagnostics = report;
    if (state.page === 'diagnostics') rerender();
    toast({ title: 'اكتمل الفحص', body: 'راجع النتائج والتفاصيل أدناه', level: 'ok' });
  });

  on('engine:log', (payload) => {
    state.logs.unshift({
      id: Date.now(),
      at: new Date().toISOString(),
      level: 'debug',
      scope: payload.engine,
      message: payload.line,
    });
    if (state.page === 'logs') rerender();
  });
}

/* ---------------- لوحة الأوامر ---------------- */
function openPalette() {
  const items = [
    ...NAV.map((item) => ({ label: item.label, hint: 'صفحة', icon: item.icon, run: () => setPage(item.id) })),
    {
      label: state.snapshot?.status?.state === 'connected' ? 'قطع الاتصال' : 'اتصال سريع',
      hint: 'إجراء',
      icon: 'power',
      run: () => toggleConnection(),
    },
    { label: 'قياس زمن استجابة الخوادم', hint: 'إجراء', icon: 'activity', run: () => pingAll() },
    { label: 'تشغيل الفحص الكامل', hint: 'إجراء', icon: 'shieldCheck', run: () => runDiagnostics() },
    ...(state.snapshot?.servers || []).map((server) => ({
      label: server.name,
      hint: 'خادم',
      icon: 'server',
      run: () => connectTo(server.id),
    })),
  ];
  const body = h(`
    <div class="stack" style="gap:8px">
      <input class="input palette__input" placeholder="ابحث عن صفحة أو خادم أو إجراء…" autofocus />
      <div class="palette__list"></div>
    </div>
  `);
  const modal = openModal({ title: 'لوحة الأوامر', body, size: 'modal--sm' });
  modal.root.querySelector('.modal').classList.add('palette');
  const input = body.querySelector('input');
  const list = body.querySelector('.palette__list');
  let active = 0;
  let filtered = items;

  const draw = () => {
    list.innerHTML = filtered.length
      ? filtered
          .map(
            (item, index) => `
            <button class="palette__item" data-index="${index}" data-active="${index === active ? '1' : '0'}">
              ${icon(item.icon)}<span>${escapeHtml(item.label)}</span><small>${escapeHtml(item.hint)}</small>
            </button>`
          )
          .join('')
      : '<div class="empty" style="padding:20px"><p>لا توجد نتائج</p></div>';
    $$('.palette__item', list).forEach((button) => {
      button.addEventListener('click', () => {
        const item = filtered[Number(button.dataset.index)];
        modal.close();
        item.run();
      });
    });
  };
  const filter = () => {
    const query = input.value.trim().toLowerCase();
    filtered = items.filter((item) => item.label.toLowerCase().includes(query));
    active = 0;
    draw();
  };
  input.addEventListener('input', filter);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      active = Math.min(filtered.length - 1, active + 1);
      draw();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      active = Math.max(0, active - 1);
      draw();
    } else if (event.key === 'Enter') {
      const item = filtered[active];
      if (item) {
        modal.close();
        item.run();
      }
    }
  });
  draw();
}

/* ---------------- الترحيب ---------------- */
function showWelcome() {
  let step = 0;
  const body = h('<div class="welcome"></div>');
  const footer = h('<div class="row" style="width:100%;justify-content:space-between"><button class="btn btn--ghost" data-skip>تخطّي</button><button class="btn btn--primary" data-next>التالي</button></div>');
  const modal = openModal({
    title: 'أهلًا بك في سِتر',
    subtitle: 'خطوات قصيرة لتفعيل الحماية',
    body,
    footer,
    size: 'modal--sm',
    closeOnBackdrop: false,
    onClose: () => {},
  });

  const engines = state.snapshot.engines;
  const steps = [
    {
      title: 'اختر مظهرك',
      text: 'سِتر يعمل بوضع فاتح أو داكن، أو يتبع إعداد النظام تلقائيًا.',
      html: `
        <div class="theme-cards" style="margin-top:12px">
          ${[
            ['light', 'فاتح', 'ورقي هادئ'],
            ['dark', 'داكن', 'ليلي عميق'],
            ['system', 'النظام', 'تلقائي'],
          ]
            .map(
              ([value, label, hint]) => `
            <button class="theme-card" data-welcome-theme="${value}" aria-pressed="${(state.snapshot.settings.theme || 'system') === value}">
              <div class="theme-card__preview" style="background:${value === 'light' ? '#f2efe8' : value === 'dark' ? '#0b1219' : 'linear-gradient(90deg,#f2efe8 50%,#0b1219 50%)'}">
                <i style="inset:8px 8px auto auto;width:40%;height:6px;background:${value === 'light' ? '#0d9488' : '#2dd4bf'}"></i>
                <i style="inset:20px 8px auto auto;width:62%;height:18px;background:${value === 'light' ? '#ffffff' : '#16222f'}"></i>
              </div>
              <span class="theme-card__label">${label}</span>
              <span class="theme-card__hint">${hint}</span>
            </button>`
            )
            .join('')}
        </div>`,
    },
    {
      title: 'جهّز محرّك الاتصال',
      text: 'يدعم سِتر WireGuard وOpenVPN والوكلاء. يمكنك استيراد ملف إعداد جاهز في أي وقت.',
      html: `
        <div class="check-list" style="margin-top:12px">
          <div class="check-list__item">${icon('zap')}<span>WireGuard: ${engines?.wireguard?.installed ? 'مثبّت' : 'غير مثبّت'}${engines?.wireguard?.elevated === false ? ' — يحتاج صلاحيات مدير للتشغيل' : ''}</span></div>
          <div class="check-list__item">${icon('lock')}<span>OpenVPN: ${engines?.openvpn?.installed ? 'مثبّت' : 'غير مثبّت'}</span></div>
          <div class="check-list__item">${icon('route')}<span>نفق الاختبار المحلي جاهز فورًا لقياس المسار.</span></div>
        </div>
        <div class="inline-note" style="margin-top:12px">${icon('info')}<span>سِتر لا يضمّ خوادم جاهزة؛ أنت من يضيف خادمك أو ملف إعدادك، تمامًا مثل أي عميل VPN مستقل.</span></div>`,
    },
    {
      title: 'حماية تلقائية',
      text: 'فعّل التأمين التلقائي للشبكات غير الموثوقة، وسيتصل سِتر عند مغادرة شبكاتك المعروفة.',
      html: `
        <div style="margin-top:6px">
          <div class="switch-row">
            <div class="switch-row__text">
              <div class="switch-row__title">تأمين شبكات Wi-Fi غير الموثوقة</div>
              <div class="switch-row__desc">اتصال تلقائي عندما لا تكون الشبكة في قائمة الموثوقة</div>
            </div>
            <label class="switch"><input type="checkbox" data-welcome-toggle="autoConnectUntrustedWifi" checked><span class="switch__track"></span><span class="switch__thumb"></span></label>
          </div>
          <div class="switch-row">
            <div class="switch-row__text">
              <div class="switch-row__title">الاتصال عند بدء التشغيل</div>
              <div class="switch-row__desc">يفتح سِتر النفق مع تشغيل التطبيق</div>
            </div>
            <label class="switch"><input type="checkbox" data-welcome-toggle="autoConnect"><span class="switch__track"></span><span class="switch__thumb"></span></label>
          </div>
        </div>`,
    },
  ];

  const draw = () => {
    const current = steps[step];
    body.innerHTML = `
      <div class="welcome__art"><img src="assets/logo.svg" alt="" /></div>
      <div class="welcome__steps">${steps.map((_, index) => `<i data-on="${index <= step ? '1' : '0'}"></i>`).join('')}</div>
      <h3>${escapeHtml(current.title)}</h3>
      <p>${escapeHtml(current.text)}</p>
      ${current.html || ''}`;
    $$('[data-welcome-theme]', body).forEach((button) => {
      button.addEventListener('click', async () => {
        await updateSetting('theme', button.dataset.welcomeTheme);
        $$('[data-welcome-theme]', body).forEach((item) =>
          item.setAttribute('aria-pressed', String(item.dataset.welcomeTheme === button.dataset.welcomeTheme))
        );
      });
    });
    $$('[data-welcome-toggle]', body).forEach((input) => {
      input.addEventListener('change', () => updateSetting(input.dataset.welcomeToggle, input.checked));
    });
    footer.querySelector('[data-next]').textContent = step === steps.length - 1 ? 'ابدأ الآن' : 'التالي';
  };

  footer.querySelector('[data-next]').addEventListener('click', async () => {
    if (step < steps.length - 1) {
      step += 1;
      draw();
      return;
    }
    await updateSetting('onboarded', true);
    modal.close();
    toast({ title: 'سِتر جاهز', body: 'أضف خادمك الأول وابدأ الحماية', level: 'ok' });
  });
  footer.querySelector('[data-skip]').addEventListener('click', async () => {
    await updateSetting('onboarded', true);
    modal.close();
  });
  draw();
}

/* ---------------- السياق المشترك للصفحات ---------------- */
const ctx = {
  state,
  api: call,
  icon,
  fmt: F,
  toast,
  confirm: confirmDialog,
  openModal,
  closeModal,
  setPage,
  rerender,
  toggleConnection,
  connectTo,
  updateSetting,
  pingAll,
  runDiagnostics,
  refreshLogs,
  showWelcome,
  trackChart(chart) {
    charts.push(chart);
    return chart;
  },
  addLiveHook(fn) {
    liveHooks.add(fn);
    return () => liveHooks.delete(fn);
  },
  onEvent(type, handler) {
    const off = on(type, handler);
    cleanups.push(off);
    return off;
  },
  get server() {
    return (
      state.snapshot?.servers?.find((item) => item.id === state.snapshot?.selectedServerId) ||
      state.snapshot?.servers?.[0] ||
      null
    );
  },
  get session() {
    return state.session || state.snapshot?.status?.session || null;
  },
};

/* ---------------- التشغيل ---------------- */
async function boot() {
  setWindowIcons();
  applyDocumentSettings();

  try {
    state.snapshot = await call('state.snapshot');
  } catch (error) {
    pageRoot().innerHTML = `<div class="page"><div class="card"><div class="empty"><div class="empty__icon">${icon('alertCircle')}</div><h4>تعذّر تحميل التطبيق</h4><p>${escapeHtml(error.message)}</p></div></div></div>`;
    return;
  }

  state.latency = state.snapshot.latency || {};
  state.diagnostics = state.snapshot.diagnostics || null;
  state.ready = true;
  state.net.seriesIn = new Array(60).fill(0);
  state.net.seriesOut = new Array(60).fill(0);
  const now = new Date();
  state.net.labels = Array.from({ length: 60 }, (_, index) => {
    const date = new Date(now.getTime() - (59 - index) * 1000);
    return date.toLocaleTimeString('ar', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  });

  applyDocumentSettings();
  renderNav();
  renderChrome();
  subscribe();
  await setPage('dashboard');

  document.getElementById('side-connect').addEventListener('click', toggleConnection);

  $$('[data-theme-set]').forEach((button) => {
    const themeIcons = { light: 'sun', dark: 'moon', system: 'monitor' };
    button.innerHTML = icon(themeIcons[button.dataset.themeSet] || 'monitor');
    button.addEventListener('click', () => updateSetting('theme', button.dataset.themeSet));
  });

  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openPalette();
      return;
    }
    if (event.ctrlKey && /^[1-7]$/.test(event.key)) {
      event.preventDefault();
      setPage(NAV[Number(event.key) - 1].id);
    }
  });

  if (!state.snapshot.settings.onboarded) setTimeout(() => showWelcome(), 650);

  if (state.snapshot.settings.launchAtStartup) {
    call('app.info').catch(() => {});
  }

  window.__sitrTest = { setPage, state, rerender, updateSetting };
  window.__sitrReady = true;
}

window.__sitrCapture = state.capture;
boot();
