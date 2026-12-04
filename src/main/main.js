'use strict';

const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, nativeTheme, dialog, shell, Notification, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { Store } = require('./store');
const { Logger } = require('./logger');
const { NetworkSampler, getPublicGeo, dnsCheck, downloadSpeed } = require('./network');
const { ConnectionManager } = require('./engine');
const { KillSwitch } = require('./killswitch');
const { WifiMonitor } = require('./wifi');
const { Services } = require('./services');
const { isElevated, formatBytes } = require('./util');
const { configureSecureStorage } = require('./secureStorage');

const SMOKE = process.argv.includes('--smoke');
const CAPTURE_INDEX = process.argv.findIndex((arg) => arg.startsWith('--capture'));
const CAPTURE_DIR = CAPTURE_INDEX >= 0 ? process.argv[CAPTURE_INDEX].split('=')[1] || path.join(process.cwd(), 'captures') : null;
const HIDDEN = process.argv.includes('--hidden');

/*
 * عند تشغيل النسخة المبنية من مربّع حوار أو إنهاء الطرف المستقبل للإخراج قبل
 * نهاية الفحص، قد يُغلق أنبوب stdout فيُطلق EPIPE. لا نسمح لهذا الاستثناء
 * العابر بإنهاء العملية، ونحفظ نتيجة الفحص في ملف يمكن قراءته لاحقًا.
 */
function ignoreBrokenPipe(stream) {
  stream?.on?.('error', (error) => {
    if (error && (error.code === 'EPIPE' || error.code === 'ENOENT')) return;
  });
}
ignoreBrokenPipe(process.stdout);
ignoreBrokenPipe(process.stderr);

function safeWriteStdout(text) {
  try {
    process.stdout.write(text);
  } catch (error) {
    if (error?.code !== 'EPIPE' && error?.code !== 'ENOENT') throw error;
  }
}

function writeSmokeResult(report) {
  const target = path.join(app.getPath('temp'), 'sitr-smoke-result.json');
  try {
    fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
  } catch {
    /* لو تعذّر الكتابة يبقى الإخراج على stdout هو المصدر البديل */
  }
  return target;
}

const userDataDir =
  SMOKE || CAPTURE_DIR
    ? path.join(app.getPath('temp'), `sitr-${SMOKE ? 'smoke' : 'capture'}-${process.pid}`)
    : app.getPath('userData');
app.setPath('userData', userDataDir);

if (!SMOKE) {
  app.setAppUserModelId('app.sitr.vpn');
}

const logger = new Logger({ dir: path.join(userDataDir, 'logs') });
// ربط مسجّل التطبيق بطبقة التشفير قبل تحميل المتجر، ليصل تحذير الاحتياطي
// (غياب safeStorage) إلى السجل بدل console فقط.
configureSecureStorage({ logger });
const store = new Store(userDataDir);
store.load();
const sampler = new NetworkSampler(logger);
const engine = new ConnectionManager({ store, logger, sampler });
const killswitch = new KillSwitch({ logger, sampler });
const wifi = new WifiMonitor({ store, logger });
const services = new Services({
  app,
  store,
  logger,
  sampler,
  engine,
  wifi,
  killswitch,
  notify: (title, body) => {
    try {
      if (store.getSettings().notifications && Notification.isSupported()) {
        new Notification({ title, body, icon: iconPath() }).show();
      }
    } catch {
      /* ignore */
    }
  },
  applyTheme,
});

let mainWindow = null;
let tray = null;
let quitting = false;
const rendererErrors = [];

function iconPath() {
  const candidates = [
    path.join(__dirname, '..', '..', 'build', 'icon.png'),
    path.join(process.resourcesPath || '', 'build', 'icon.png'),
    path.join(app.getAppPath(), 'build', 'icon.png'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

function applyTheme(theme) {
  nativeTheme.themeSource = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
}

applyTheme(store.getSettings().theme);

function broadcast(message) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sitr:event', message);
  }
  if (tray) updateTray();
}

services.on('broadcast', broadcast);

function trayTooltip() {
  const status = engine.getStatus();
  if (status.state === 'connected') return `سِتر — متصل عبر ${status.server?.name || ''}`;
  if (status.state === 'connecting') return 'سِتر — جارٍ الاتصال';
  return 'سِتر — غير متصل';
}

function updateTray() {
  if (!tray) return;
  tray.setToolTip(trayTooltip());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'فتح سِتر', click: () => showWindow() },
      { type: 'separator' },
      {
        label: engine.state === 'connected' ? 'قطع الاتصال' : 'اتصال سريع',
        click: () => {
          engine.toggle().catch(() => {});
        },
      },
      { type: 'separator' },
      {
        label: 'خروج',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ])
  );
}

function createTray() {
  const icon = iconPath();
  if (!icon) return;
  try {
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }));
    tray.on('double-click', () => showWindow());
    updateTray();
  } catch {
    tray = null;
  }
}

function windowState() {
  const saved = store.get().window || {};
  const area = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(Math.max(saved.width || 1380, 960), area.width);
  const height = Math.min(Math.max(saved.height || 880, 640), area.height);
  const x = Number.isFinite(saved.x) ? Math.min(Math.max(saved.x, 0), Math.max(0, area.width - width)) : undefined;
  const y = Number.isFinite(saved.y) ? Math.min(Math.max(saved.y, 0), Math.max(0, area.height - height)) : undefined;
  return { width, height, x, y, maximized: Boolean(saved.maximized) };
}

function createWindow() {
  const bounds = windowState();
  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 960,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: '#0a1018',
    title: 'سِتر',
    icon: iconPath() || undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.webContents.on('console-message', (...args) => {
    const details =
      args[0] && typeof args[0] === 'object' && 'level' in args[0]
        ? args[0]
        : { level: args[1], message: args[2], line: args[3], sourceId: args[4] };
    if (details.level === 'error' || details.level >= 3) {
      rendererErrors.push({
        message: String(details.message || ''),
        source: details.sourceId || '',
        line: details.line || 0,
      });
    }
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    rendererErrors.push({ message: `render-process-gone: ${details.reason}` });
  });

  if (bounds.maximized) mainWindow.maximize();
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
    query: CAPTURE_DIR ? { capture: '1' } : {},
  });

  mainWindow.once('ready-to-show', () => {
    if (!HIDDEN && !CAPTURE_DIR) mainWindow.show();
    if (CAPTURE_DIR) {
      mainWindow.show();
      setTimeout(() => {
        capturePages().catch((error) => {
          safeWriteStdout(`CAPTURE_FAIL ${error.stack}\n`);
          app.exit(1);
        });
      }, 900);
    }
  });

  mainWindow.on('close', (event) => {
    if (!quitting && store.getSettings().closeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    persistWindow();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' && !app.isPackaged) mainWindow.webContents.toggleDevTools();
  });

  mainWindow.on('resize', debounce(persistWindow, 400));
  mainWindow.on('move', debounce(persistWindow, 400));
}

function persistWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const maximized = mainWindow.isMaximized();
  const bounds = maximized ? store.get().window?.normalBounds : mainWindow.getBounds();
  if (!bounds) return;
  store.get().window = { ...bounds, maximized, normalBounds: maximized ? bounds : undefined };
  store.touchSoon();
}

function debounce(fn, wait) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const METHODS = {
  'state.snapshot': () => services.snapshot(),
  'engine.connect': ({ serverId }) => engine.connect(serverId),
  'engine.disconnect': () => engine.disconnect(),
  'engine.toggle': ({ serverId }) => engine.toggle(serverId),
  'engine.detect': () => engine.detectEngines(),
  'engine.status': () => engine.getStatus(),

  'servers.add': (payload) => services.addServer(payload),
  'servers.update': ({ id, patch }) => {
    const server = store.updateServer(id, patch);
    if (server) {
      services.broadcast('servers:changed', services.publicServers());
      // لا تعود كلمة السر (نصًا أو مشفرة) إلى الواجهة أبدًا.
      return { ok: true, server: { ...server, password: '' } };
    }
    return { ok: false, error: 'تعذّر تحديث الخادم' };
  },
  'servers.remove': ({ id }) => {
    const removed = store.removeServer(id);
    if (removed) services.broadcast('servers:changed', services.publicServers());
    return { ok: removed, error: removed ? undefined : 'لا يمكن حذف هذا الخادم' };
  },
  'servers.select': ({ id }) => ({ ok: store.selectServer(id) }),
  'servers.favorite': ({ id }) => {
    const server = store.getServer(id);
    if (!server) return { ok: false };
    server.favorite = !server.favorite;
    store.touch();
    services.broadcast('servers:changed', services.publicServers());
    return { ok: true, favorite: server.favorite };
  },
  'servers.ping': ({ ids }) => services.pingAll(ids),
  'servers.import': (payload) => services.importConfig(payload),
  'servers.refreshFree': (payload) => services.refreshFreeServers(payload),
  'servers.pickConfig': async ({ kind }) => {
    const filters =
      kind === 'openvpn'
        ? [{ name: 'OpenVPN', extensions: ['ovpn', 'conf'] }]
        : [{ name: 'WireGuard', extensions: ['conf'] }];
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters });
    return { ok: !result.canceled, filePath: result.filePaths[0] || '' };
  },

  'settings.update': (patch) => services.updateSettings(patch),
  'stats.summary': ({ period }) => services.summary(period),
  'stats.export': async () => {
    const { csv } = services.exportStats();
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'تصدير الإحصاءات',
      defaultPath: `sitr-stats-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false };
    fs.writeFileSync(result.filePath, `\ufeff${csv}`, 'utf8');
    return { ok: true, filePath: result.filePath };
  },

  'logs.list': (query) => logger.list(query || {}),
  'logs.clear': () => {
    logger.clear();
    return { ok: true };
  },
  'logs.export': async () => {
    const entries = logger.list({ limit: 5000 });
    const text = entries
      .slice()
      .reverse()
      .map((entry) => `${entry.at} [${entry.level}] [${entry.scope}] ${entry.message}${entry.meta ? ` ${JSON.stringify(entry.meta)}` : ''}`)
      .join('\n');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'تصدير السجلات',
      defaultPath: `sitr-logs-${new Date().toISOString().slice(0, 10)}.txt`,
      filters: [{ name: 'Text', extensions: ['txt', 'log'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false };
    fs.writeFileSync(result.filePath, text, 'utf8');
    return { ok: true, filePath: result.filePath };
  },

  'wifi.get': () => wifi.read(),
  'wifi.trust': ({ ssid, trusted }) => ({ ok: true, trustedNetworks: wifi.setTrusted(ssid, trusted) }),

  'killswitch.status': () => killswitch.status(),
  'killswitch.enable': async () => {
    const result = await killswitch.enable();
    services.killSwitchStatus = await killswitch.status();
    return result;
  },
  'killswitch.disable': async () => {
    const result = await killswitch.disable();
    services.killSwitchStatus = await killswitch.status();
    return result;
  },

  'diagnostics.run': () => services.diagnosticsFull(),
  'diagnostics.ip': () => getPublicGeo(),
  'diagnostics.dns': () => dnsCheck('example.com'),
  'diagnostics.speed': () => downloadSpeed({ maxBytes: 20 * 1024 * 1024, timeoutMs: 8000 }),
  'diagnostics.interfaces': async () => {
    await sampler.refreshAdapters();
    return sampler.adapters;
  },
  'diagnostics.snapshot': () => sampler.snapshot(),

  'data.export': async () => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'تصدير نسخة من البيانات',
      defaultPath: `sitr-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false };
    fs.writeFileSync(result.filePath, JSON.stringify(store.exportData(), null, 2), 'utf8');
    return { ok: true, filePath: result.filePath };
  },
  'data.reset': ({ scope }) => {
    if (scope === 'stats') store.resetStatistics();
    else store.resetAll();
    services.broadcast('settings:changed', store.getSettings());
    return { ok: true };
  },

  'shell.openExternal': async ({ url }) => {
    if (!/^https?:\/\//i.test(String(url))) return { ok: false };
    await shell.openExternal(url);
    return { ok: true };
  },
  'shell.showItem': ({ filePath }) => {
    if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
    return { ok: true };
  },
  'shell.openPath': async ({ path: target }) => {
    if (!target || !fs.existsSync(target)) return { ok: false, error: 'المسار غير موجود' };
    const failure = await shell.openPath(target);
    return { ok: !failure, error: failure || undefined };
  },
  'app.relaunchElevated': async () => {
    const { spawn } = require('node:child_process');
    try {
      spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath '${process.execPath}' -Verb RunAs`], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      }).unref();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  'app.info': async () => ({
    version: app.getVersion(),
    elevated: await isElevated(),
    userData: userDataDir,
    logFile: path.join(userDataDir, 'logs', 'sitr.log'),
  }),

  'window.minimize': () => mainWindow?.minimize(),
  'window.maximize': () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  },
  'window.close': () => mainWindow?.close(),
  'window.isMaximized': () => Boolean(mainWindow?.isMaximized()),
};

ipcMain.handle('sitr:invoke', async (_event, { method, args }) => {
  const handler = METHODS[method];
  if (!handler) return { ok: false, error: `طريقة غير معروفة: ${method}` };
  try {
    const value = await handler(args || {});
    return { ok: true, value };
  } catch (error) {
    logger.error('ipc', `فشل تنفيذ ${method}`, { error: error.message });
    return { ok: false, error: error.message };
  }
});

async function waitForRenderer(timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
      const ready = await mainWindow.webContents.executeJavaScript('Boolean(window.__sitrReady)');
      if (ready) return true;
    } catch {
      /* window still loading */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function capturePages() {
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  if (!(await waitForRenderer())) throw new Error('renderer did not become ready');
  const pages = ['dashboard', 'servers', 'stats', 'protection', 'diagnostics', 'logs', 'settings'];
  for (const id of pages) {
    await mainWindow.webContents.executeJavaScript(`window.__sitrTest.setPage(${JSON.stringify(id)})`);
    await new Promise((resolve) => setTimeout(resolve, id === 'stats' ? 1200 : 750));
    const image = await mainWindow.webContents.capturePage();
    fs.writeFileSync(path.join(CAPTURE_DIR, `${id}.png`), image.toPNG());
  }
  await mainWindow.webContents.executeJavaScript(
    `window.__sitrTest.setPage('dashboard'); document.documentElement.dataset.theme='light';`
  );
  await new Promise((resolve) => setTimeout(resolve, 800));
  fs.writeFileSync(path.join(CAPTURE_DIR, 'dashboard-light.png'), (await mainWindow.webContents.capturePage()).toPNG());

  await mainWindow.webContents.executeJavaScript(`window.__sitrTest.setPage('settings');`);
  await new Promise((resolve) => setTimeout(resolve, 800));
  fs.writeFileSync(path.join(CAPTURE_DIR, 'settings-light.png'), (await mainWindow.webContents.capturePage()).toPNG());

  await mainWindow.webContents.executeJavaScript(`document.documentElement.dataset.theme='dark';`);
  mainWindow.setSize(1000, 700);
  await mainWindow.webContents.executeJavaScript(`window.__sitrTest.setPage('dashboard');`);
  await new Promise((resolve) => setTimeout(resolve, 900));
  fs.writeFileSync(path.join(CAPTURE_DIR, 'dashboard-narrow.png'), (await mainWindow.webContents.capturePage()).toPNG());

  safeWriteStdout(`CAPTURE_OK ${CAPTURE_DIR}\n`);
  app.exit(0);
}

async function boot() {
  await sampler.start();
  await engine.detectEngines().catch(() => {});
  engine.recoverStaleProxy().catch(() => {});
  createWindow();
  createTray();
  services.start();
  logger.info('app', 'بدأ سِتر', {
    version: app.getVersion(),
    packaged: app.isPackaged,
    dataDir: userDataDir,
  });
}

if (SMOKE) {
  app
    .whenReady()
    .then(async () => {
      await sampler.start();
      createWindow();
      const report = await runSmoke();
      const resultFile = writeSmokeResult(report);
      safeWriteStdout(`\nSMOKE_RESULT ${JSON.stringify(report)}\n`);
      safeWriteStdout(`SMOKE_RESULT_FILE ${resultFile}\n`);
      app.exit(report.failed ? 1 : 0);
    })
    .catch((error) => {
      const report = { failed: true, error: error.stack };
      const resultFile = writeSmokeResult(report);
      safeWriteStdout(`\nSMOKE_RESULT ${JSON.stringify(report)}\n`);
      safeWriteStdout(`SMOKE_RESULT_FILE ${resultFile}\n`);
      app.exit(1);
    });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => showWindow());
    app.whenReady().then(boot);
    app.on('window-all-closed', () => {
      if (!tray) app.quit();
    });
    app.on('activate', () => showWindow());
    app.on('before-quit', async (event) => {
      quitting = true;
      if (engine.state === 'connected' || engine.state === 'connecting') {
        event.preventDefault();
        try {
          await engine.disconnect();
        } catch {
          /* ignore */
        }
        store.saveNow();
        sampler.stop();
        services.stop();
        app.exit(0);
      } else {
        store.saveNow();
        sampler.stop();
        services.stop();
      }
    });
  }
}

async function runSmoke() {
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail });
  };
  //قراءة Wi-Fi تُطلق حدث تغيير الشبكة، الذي قد يبدأ اتصالًا تلقائيًا.
  //نوقف هذه الميزة مؤقتًا أثناء الاختبار ثم نعيدها كما كانت.
  const originalAutoSecure = store.getSettings().autoConnectUntrustedWifi;
  store.updateSettings({ autoConnectUntrustedWifi: false });
  try {
    const renderer = { ready: false, pages: [], errors: [], dir: '', theme: '', navCount: 0 };
    try {
      renderer.ready = await waitForRenderer(25000);
      if (renderer.ready) {
        const result = await mainWindow.webContents.executeJavaScript(`
          (async () => {
            const ids = ['dashboard', 'servers', 'stats', 'protection', 'diagnostics', 'logs', 'settings'];
            const pages = [];
            for (const id of ids) {
              await window.__sitrTest.setPage(id);
              await new Promise((resolve) => setTimeout(resolve, 500));
              const root = document.querySelector('#page-root .page');
              const nav = document.querySelector('[data-nav="' + id + '"]');
              pages.push({
                id,
                rendered: Boolean(root),
                active: nav?.getAttribute('aria-current') === 'page',
                cards: root ? root.querySelectorAll('.card').length : 0,
                height: root ? root.scrollHeight : 0,
              });
            }
            await window.__sitrTest.setPage('dashboard');
            return {
              pages,
              dir: document.documentElement.dir,
              theme: document.documentElement.dataset.theme,
              navCount: document.querySelectorAll('[data-nav]').length,
              title: document.title,
            };
          })()
        `);
        Object.assign(renderer, result);
      }
    } catch (error) {
      renderer.error = error.message;
    }
    renderer.errors = rendererErrors.slice();
    check(
      'renderer',
      renderer.ready &&
        renderer.dir === 'rtl' &&
        renderer.navCount === 7 &&
        renderer.pages.length === 7 &&
        renderer.pages.every((page) => page.rendered && page.active && page.cards > 0) &&
        renderer.errors.length === 0,
      renderer
    );

    const ui = await mainWindow.webContents.executeJavaScript(`
      (async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        let settingsMutations = 0;
        const settingsRoot = document.getElementById('page-root');
        const settingsObserver = new MutationObserver((records) => {
          settingsMutations += records.filter((record) => record.type === 'childList').length;
        });
        settingsObserver.observe(settingsRoot, { childList: true });
        window.__sitrTest.setPage('settings'); await wait(1200);
        settingsObserver.disconnect();
        document.querySelector('[data-theme-choice="dark"]')?.click(); await wait(300);
        const theme = document.documentElement.dataset.theme;
        const accentButton = Boolean(document.querySelector('[data-accent-choice="violet"]'));
        document.querySelector('[data-accent-choice="violet"]')?.click(); await wait(600);
        const accent = document.documentElement.dataset.accent;
        const storedAccent = window.__sitrTest.state.snapshot.settings.accent;
        const pressedAccent = document.querySelector('[data-accent-choice="violet"]')?.getAttribute('aria-pressed');
        window.__sitrTest.setPage('dashboard'); await wait(200);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
        await wait(250);
        const palette = Boolean(document.querySelector('.modal.palette'));
        const paletteItems = document.querySelectorAll('.palette__item').length;
        document.querySelector('.modal.palette [data-close]')?.click(); await wait(200);
        const closed = !document.querySelector('.modal.palette');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: '2', ctrlKey: true, bubbles: true }));
        await wait(250);
        const navTitle = document.querySelector('#page-root h1')?.textContent?.trim() || '';
        const freeServerButton = Boolean(document.querySelector('[data-action="refresh-free"]'));
        let logsMutations = 0;
        const logsObserver = new MutationObserver((records) => {
          logsMutations += records.filter((record) => record.type === 'childList').length;
        });
        logsObserver.observe(document.getElementById('page-root'), { childList: true });
        window.__sitrTest.setPage('logs'); await wait(1200);
        document.querySelector('[data-action="refresh"]')?.click(); await wait(600);
        logsObserver.disconnect();
        const logsStable = Boolean(document.querySelector('[data-action="refresh"]'));
        window.__sitrTest.setPage('settings'); await wait(200);
        document.querySelector('[data-theme-choice="system"]')?.click(); await wait(250);
        document.querySelector('[data-accent-choice="teal"]')?.click(); await wait(250);
        await window.__sitrTest.setPage('dashboard');
        return { theme, accent, accentButton, storedAccent, pressedAccent, palette, paletteItems, closed, navTitle, freeServerButton, settingsMutations, logsMutations, logsStable };
      })()
    `).catch((error) => ({ error: error.message }));
    check(
      'ui-interactions',
      ui.theme === 'dark' &&
        ui.accent === 'violet' &&
        ui.palette &&
        ui.paletteItems >= 7 &&
        ui.closed &&
        ui.navTitle.includes('الخوادم') &&
        ui.freeServerButton &&
        ui.settingsMutations <= 6 &&
        ui.logsStable &&
        ui.logsMutations <= 6,
      ui
    );

    const snapshot = await services.snapshot();
    check('snapshot', Boolean(snapshot.app.version && snapshot.settings && snapshot.servers.length >= 1), {
      servers: snapshot.servers.length,
      version: snapshot.app.version,
      elevated: snapshot.app.elevated,
    });

    const geo = await getPublicGeo();
    check('public-ip', geo.ok, geo.ok ? { ip: geo.value.ip, country: geo.value.countryCode } : geo.error);

    const dns = await dnsCheck('example.com');
    check('dns', dns.system.ok, {
      servers: dns.systemServers,
      matches: dns.matches,
      verdict: dns.verdict,
    });

    const speed = await downloadSpeed({ maxBytes: 5 * 1024 * 1024, timeoutMs: 6000 });
    check('speed', speed.ok, { mbps: speed.mbps, bytes: speed.bytes });

    const added = await services.addServer({
      name: 'خادم اختبار',
      host: '127.0.0.1',
      port: 9,
      protocol: 'proxy',
      country: 'اختبار',
      countryCode: 'TS',
    });
    check('server-add', added.ok, added.ok ? { id: added.server.id } : added.error);

    const connect = await engine.connect('local-test-tunnel');
    const verified = connect.ok;
    let proxied = null;
    if (verified) {
      proxied = await new Promise((resolve) => {
        const http = require('node:http');
        const req = http.request(
          {
            host: '127.0.0.1',
            port: engine.proxyPort,
            method: 'GET',
            path: 'http://example.com/',
            headers: { host: 'example.com' },
            timeout: 8000,
          },
          (res) => {
            let bytes = 0;
            res.on('data', (chunk) => {
              bytes += chunk.length;
            });
            res.on('end', () => resolve({ status: res.statusCode, bytes }));
          }
        );
        req.on('error', (error) => resolve({ error: error.message }));
        req.on('timeout', () => {
          req.destroy();
          resolve({ error: 'timeout' });
        });
        req.end();
      });
    }
    check('tunnel-connect', verified && proxied?.status === 200, { connect, proxied });
    const sessionBefore = engine.sessionSnapshot();
    const disconnect = await engine.disconnect();
    const after = store.get().sessions.slice(-1)[0];
    check('tunnel-disconnect', disconnect.ok && Boolean(after), {
      bytesIn: after?.bytesIn,
      bytesOut: after?.bytesOut,
      seconds: after?.seconds,
      sessionSeen: Boolean(sessionBefore),
    });

    const removed = store.removeServer(added.server?.id);
    check('server-remove', removed, { removed });

    const summary = services.summary(30);
    check('stats', summary.series.length === 30 && summary.totals.sessions >= 1, {
      sessions: summary.totals.sessions,
      total: formatBytes(summary.totals.total),
    });

    const wifiState = await wifi.read();
    check('wifi', Boolean(wifiState?.checkedAt), { ssid: wifiState?.ssid, connected: wifiState?.connected });

    const ks = await killswitch.status();
    check('killswitch', typeof ks.elevated === 'boolean', { elevated: ks.elevated, active: ks.active });

    const engines = await engine.detectEngines();
    const bothBundled =
      engines.wireguard?.source === 'bundled' && engines.openvpn?.source === 'bundled';
    check('engines', bothBundled, {
      wireguard: engines.wireguard.installed,
      openvpn: engines.openvpn.installed,
      wireguardSource: engines.wireguard.source,
      openvpnSource: engines.openvpn.source,
      wireguardBundled: engines.wireguard.bundled,
      openvpnBundled: engines.openvpn.bundled,
    });

    const logs = logger.list({ limit: 5 });
    check('logs', logs.length > 0, { entries: logger.entries.length });

    const settings = store.updateSettings({ accent: 'amber' });
    check('settings', settings.accent === 'amber', { accent: settings.accent });
    store.updateSettings({ accent: 'teal' });

    check('proxy-restored', !store.get().proxyBackup, {
      proxyBackup: store.get().proxyBackup,
      engineBackup: engine.proxyBackup,
      engineState: engine.state,
      serverProtocol: engine.server?.protocol,
      disconnect,
    });

    return { failed: checks.some((item) => !item.ok), checks, at: new Date().toISOString() };
  } catch (error) {
    checks.push({ name: 'fatal', ok: false, detail: error.stack });
    return { failed: true, checks, error: error.message };
  } finally {
    store.updateSettings({ autoConnectUntrustedWifi: originalAutoSecure });
    try {
      if (engine.state !== 'disconnected') await engine.disconnect();
      await engine.recoverStaleProxy();
      sampler.stop();
      store.saveNow();
    } catch {
      /* ignore cleanup errors */
    }
  }
}
