'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  uuid, parseWireGuardConfig, validateOpenVpnConfig, parseProxyUrl, formatBytes, isElevated,
  parseVpnGateList, decodeVpnGateConfig, sanitizeOpenVpnConfig,
} = require('./util');
const {
  getPublicGeo, getTrace, pingMany, dnsCheck, downloadSpeed, latencyTo, fetchText,
} = require('./network');
const { PASSWORD_MASK } = require('./secureStorage');

const VPNGATE_URL = 'https://www.vpngate.net/api/iphone/';

class Services extends EventEmitter {
  constructor(context) {
    super();
    this.ctx = context;
    this.store = context.store;
    this.logger = context.logger;
    this.sampler = context.sampler;
    this.engine = context.engine;
    this.wifi = context.wifi;
    this.killswitch = context.killswitch;
    this.fetchText = context.fetchText || fetchText;
    this.latency = {};
    this.pingTimer = null;
    this.sessionTimer = null;
    this.killSwitchStatus = { active: false, elevated: false, mode: 'dns-guard' };
    this.lastDiagnostics = null;
    this.autoConnecting = false;

    this.engine.on('state', (payload) => {
      this.broadcast('engine:state', payload);
      this.pushToastForState(payload);
    });
    this.engine.on('session-ended', () => this.broadcast('stats:changed', this.summary()));
    this.engine.on('blocked', (payload) => this.broadcast('blocker:hit', payload));
    this.engine.on('engine-log', (payload) => this.broadcast('engine:log', payload));
    this.wifi.on('update', (payload) => this.broadcast('wifi:update', payload));
    this.wifi.on('changed', (payload) => this.handleWifiChange(payload));
  }

  broadcast(type, payload) {
    this.emit('broadcast', { type, payload });
  }

  pushToastForState({ state, error, server }) {
    if (state === 'connected') {
      this.notify('تم الاتصال', `النفق جاهز عبر ${server?.name || 'الخادم المحدد'}`);
    } else if (state === 'disconnected') {
      this.notify('تم قطع الاتصال', 'عاد جهازك إلى الشبكة العادية', 'info');
    } else if (state === 'error' && error) {
      this.notify('تعذّر الاتصال', error, 'error');
    }
  }

  notify(title, body, level = 'info') {
    this.broadcast('toast', { title, body, level, at: Date.now() });
    this.ctx.notify?.(title, body);
  }

  async handleWifiChange(info) {
    if (!info.connected || !info.ssid) return;
    if (info.trusted) return;
    const settings = this.store.getSettings();
    if (!settings.autoConnectUntrustedWifi || this.autoConnecting) return;
    if (this.engine.state !== 'disconnected') return;
    this.autoConnecting = true;
    try {
      this.logger.info('wifi', 'شبكة غير موثوقة — بدء التأمين التلقائي', { ssid: info.ssid });
      this.broadcast('toast', {
        title: 'شبكة غير موثوقة',
        body: `تم بدء الاتصال تلقائيًا على «${info.ssid}»`,
        level: 'warn',
        at: Date.now(),
      });
      await this.engine.connect(this.store.get().selectedServerId);
    } finally {
      this.autoConnecting = false;
    }
  }

  start() {
    this.sampler.on('sample', (sample) => {
      const now = Date.now();
      if (now - (this._lastSampleAt || 0) < 850) return;
      this._lastSampleAt = now;
      this.broadcast('net:sample', {
        inBps: sample.inBps,
        outBps: sample.outBps,
        rx: sample.rx,
        tx: sample.tx,
        source: sample.source,
        at: sample.at,
      });
    });
    this.sampler.on('adapters', (adapters) => this.broadcast('net:adapters', adapters));
    this.sessionTimer = setInterval(() => {
      if (this.engine.state === 'connected') {
        this.broadcast('session:update', this.engine.sessionSnapshot());
      }
    }, 1000);
    this.sessionTimer.unref?.();
    this.pingTimer = setInterval(() => {
      this.pingAll().catch(() => {});
    }, Math.max(30, this.store.getSettings().pingInterval) * 1000);
    this.pingTimer.unref?.();
    this.pingAll().catch(() => {});
    this.wifi.start(10000);
    this.killswitch.status().then((status) => {
      this.killSwitchStatus = status;
      this.broadcast('killswitch:status', status);
    }).catch(() => {});
    if (this.store.getSettings().autoConnect) {
      setTimeout(() => {
        if (this.engine.state === 'disconnected') {
          this.logger.info('engine', 'اتصال تلقائي عند بدء التشغيل');
          this.engine.connect(this.store.get().selectedServerId).catch(() => {});
        }
      }, 2500);
    }
  }

  stop() {
    clearInterval(this.sessionTimer);
    clearInterval(this.pingTimer);
    this.wifi.stop();
  }

  publicServers() {
    return this.store.get().servers.map((server) => ({
      ...server,
      password: server.password ? PASSWORD_MASK : '',
      hasPassword: Boolean(server.password),
      latency: this.latency[server.id] || null,
    }));
  }

  summary(period = 30) {
    const state = this.store.get();
    const days = Math.max(1, Math.min(365, Number(period) || 30));
    const series = [];
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const date = new Date();
      date.setDate(date.getDate() - offset);
      const key = date.toLocaleDateString('en-CA');
      const bucket = state.daily[key] || { in: 0, out: 0, seconds: 0, sessions: 0 };
      series.push({ date: key, ...bucket });
    }
    const byServer = {};
    for (const session of state.sessions) {
      const key = session.serverName || 'غير معروف';
      const entry = byServer[key] || { name: key, bytes: 0, seconds: 0, sessions: 0 };
      entry.bytes += (session.bytesIn || 0) + (session.bytesOut || 0);
      entry.seconds += session.seconds || 0;
      entry.sessions += 1;
      byServer[key] = entry;
    }
    const totals = {
      in: state.counters.lifetimeIn,
      out: state.counters.lifetimeOut,
      total: state.counters.lifetimeIn + state.counters.lifetimeOut,
      seconds: state.counters.lifetimeSeconds,
      sessions: state.counters.sessions,
      blocked: state.counters.blocked,
    };
    const avgMbps = totals.seconds > 0 ? (totals.total * 8) / totals.seconds / 1e6 : 0;
    return {
      period: days,
      series,
      totals,
      avgMbps: Number(avgMbps.toFixed(2)),
      byServer: Object.values(byServer).sort((a, b) => b.bytes - a.bytes),
      recent: state.sessions.slice(-25).reverse(),
    };
  }

  async snapshot() {
    const settings = this.store.getSettings();
    return {
      app: {
        version: this.ctx.app.getVersion(),
        name: this.ctx.app.getName(),
        packaged: this.ctx.app.isPackaged,
        elevated: await isElevated(),
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        node: process.versions.node,
        dataDir: this.store.dir,
      },
      settings,
      servers: this.publicServers(),
      selectedServerId: this.store.get().selectedServerId,
      status: this.engine.getStatus(),
      counters: this.store.get().counters,
      sessions: this.store.get().sessions.slice(-40).reverse(),
      daily: this.store.get().daily,
      wifi: this.wifi.current,
      killswitch: this.killSwitchStatus,
      engines: this.engine.engineCache,
      latency: this.latency,
      stats: this.summary(30),
      lastIp: this.store.get().lastIp,
      diagnostics: this.lastDiagnostics,
    };
  }

  async pingAll(ids) {
    const servers = this.store
      .get()
      .servers.filter((server) => !ids || ids.includes(server.id))
      .filter((server) => server.host && server.host !== '127.0.0.1');
    if (!servers.length) return this.latency;
    const results = await pingMany(servers);
    for (const result of results) {
      this.latency[result.id] = result.ok ? result.ms : -1;
    }
    this.broadcast('latency:update', this.latency);
    return this.latency;
  }

  async addServer(payload) {
    const protocol = payload.protocol;
    if (!['wireguard', 'openvpn', 'proxy'].includes(protocol)) {
      return { ok: false, error: 'نوع الاتصال غير مدعوم' };
    }
    if (protocol === 'proxy') {
      const parsed = parseProxyUrl(
        payload.username
          ? `http://${encodeURIComponent(payload.username)}:${encodeURIComponent(payload.password || '')}@${payload.host}:${payload.port}`
          : `${payload.host}:${payload.port}`
      );
      if (!parsed.ok) return { ok: false, error: parsed.error };
    } else {
      if (!payload.configPath || !fs.existsSync(payload.configPath)) {
        return { ok: false, error: 'ملف الإعداد غير موجود' };
      }
      const text = fs.readFileSync(payload.configPath, 'utf8');
      const validation =
        protocol === 'wireguard' ? parseWireGuardConfig(text) : validateOpenVpnConfig(text);
      if (!validation.ok) return { ok: false, error: validation.error };
      const target = path.join(this.store.dir, 'engine', 'imports', `${uuid()}.${protocol === 'wireguard' ? 'conf' : 'ovpn'}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, 'utf8');
      payload.configPath = target;
      payload.host = payload.host || validation.value.host;
      payload.port = payload.port || validation.value.port;
    }
    const server = this.store.addServer(payload);
    this.broadcast('servers:changed', this.publicServers());
    this.pingAll([server.id]).catch(() => {});
    return { ok: true, server: { ...server, password: '' } };
  }

  async importConfig({ kind, filePath, name }) {
    if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: 'لم يتم اختيار ملف' };
    const text = fs.readFileSync(filePath, 'utf8');
    if (kind === 'wireguard') {
      const parsed = parseWireGuardConfig(text);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const target = path.join(this.store.dir, 'engine', 'imports', `${uuid()}.conf`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, 'utf8');
      const server = this.store.addServer({
        name: name || parsed.value.name || path.basename(filePath, '.conf'),
        protocol: 'wireguard',
        host: parsed.value.host,
        port: parsed.value.port,
        country: '',
        countryCode: 'XX',
        city: '',
        configPath: target,
        note: `WireGuard • ${parsed.value.peers} peer`,
      });
      this.broadcast('servers:changed', this.publicServers());
      return { ok: true, server: { ...server, password: '' }, parsed: { ...parsed.value, raw: undefined } };
    }
    if (kind === 'openvpn') {
      const parsed = validateOpenVpnConfig(text);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const target = path.join(this.store.dir, 'engine', 'imports', `${uuid()}.ovpn`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, 'utf8');
      const server = this.store.addServer({
        name: name || path.basename(filePath, '.ovpn'),
        protocol: 'openvpn',
        host: parsed.value.host,
        port: parsed.value.port,
        country: '',
        countryCode: 'XX',
        city: '',
        configPath: target,
        note: `OpenVPN • ${parsed.value.proto.toUpperCase()}`,
      });
      this.broadcast('servers:changed', this.publicServers());
      return { ok: true, server: { ...server, password: '' }, parsed: { ...parsed.value, raw: undefined } };
    }
    return { ok: false, error: 'نوع الملف غير مدعوم' };
  }

  /**تحديث اختياري لخوادم VPNGate المجانية؛ كل شيء يتم في العملية الرئيسية. */
  async refreshFreeServers({ limit = 200 } = {}) {
    let raw;
    try {
      raw = await this.fetchText(VPNGATE_URL, { timeout: 30000, maxBytes: 8 * 1024 * 1024 });
    } catch (error) {
      return { ok: false, error: `تعذّر جلب القائمة: ${error.message}` };
    }
    const parsed = parseVpnGateList(raw);
    if (!parsed.ok) return { ok: false, error: parsed.error };

    const known = new Set(this.store.get().servers.map((server) => `${server.host}:${server.port}`));
    const importsDir = path.join(this.store.dir, 'engine', 'imports');
    fs.mkdirSync(importsDir, { recursive: true });
    const errors = [];
    let added = 0;
    let skipped = 0;

    const candidates = limit > 0 ? parsed.entries.slice(0, limit) : parsed.entries;
    for (const entry of candidates) {
      try {
        const decoded = decodeVpnGateConfig(entry.configBase64);
        if (!decoded.ok) throw new Error(decoded.error);
        const cleaned = sanitizeOpenVpnConfig(decoded.value);
        if (!cleaned.ok) throw new Error(cleaned.error);
        const validated = validateOpenVpnConfig(cleaned.value);
        if (!validated.ok) throw new Error(validated.error);
        const key = `${validated.value.host}:${validated.value.port}`;
        if (known.has(key)) {
          skipped += 1;
          continue;
        }
        const target = path.join(importsDir, `${uuid()}.ovpn`);
        fs.writeFileSync(target, cleaned.value, { encoding: 'utf8', mode: 0o600 });
        this.store.addServer({
          name: entry.hostName,
          protocol: 'openvpn',
          host: validated.value.host,
          port: validated.value.port,
          country: entry.countryLong,
          countryCode: entry.countryShort || 'XX',
          city: '',
          configPath: target,
          note: `VPNGate • ${validated.value.proto.toUpperCase()} • مصدر خارجي`,
        });
        known.add(key);
        added += 1;
      } catch (error) {
        skipped += 1;
        if (errors.length < 5) errors.push(error.message);
      }
    }

    if (!added && errors.length) {
      return {
        ok: false,
        error: errors[0],
        fetched: parsed.entries.length,
        skipped,
        errors,
      };
    }
    if (added) {
      this.broadcast('servers:changed', this.publicServers());
      this.logger.info('vpngate', 'تم تحديث الخوادم المجانية', {
        fetched: parsed.entries.length,
        added,
        skipped,
      });
    }
    return { ok: true, fetched: parsed.entries.length, added, skipped, errors };
  }

  async updateSettings(patch) {
    const before = { ...this.store.getSettings() };
    const settings = this.store.updateSettings(patch);
    if (patch.launchAtStartup !== undefined) {
      this.ctx.app.setLoginItemSettings({
        openAtLogin: Boolean(patch.launchAtStartup),
        path: process.execPath,
        args: ['--hidden'],
      });
    }
    if (patch.theme !== undefined) this.ctx.applyTheme?.(settings.theme);
    if (patch.killSwitch !== undefined) {
      if (settings.killSwitch) {
        const result = await this.killswitch.enable();
        if (!result.ok) {
          this.store.updateSettings({ killSwitch: false });
          this.killSwitchStatus = await this.killswitch.status();
          this.broadcast('killswitch:status', this.killSwitchStatus);
          this.broadcast('settings:changed', this.store.getSettings());
          throw new Error(result.error || 'تعذّر تفعيل حماية التسريب');
        }
        this.killSwitchStatus = await this.killswitch.status();
      } else {
        await this.killswitch.disable();
        const status = await this.killswitch.status();
        if (status.active) {
          this.store.updateSettings({ killSwitch: true });
          this.killSwitchStatus = status;
          this.broadcast('killswitch:status', status);
          this.broadcast('settings:changed', this.store.getSettings());
          throw new Error('تعذّر إزالة قواعد جدار الحماية. أعد تشغيل سِتر كمسؤول.');
        }
        this.killSwitchStatus = status;
      }
      this.broadcast('killswitch:status', this.killSwitchStatus);
    }
    if (patch.pingInterval !== undefined) {
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.pingAll().catch(() => {}), Math.max(30, settings.pingInterval) * 1000);
    }
    this.broadcast('settings:changed', settings);
    if (before.accent !== settings.accent || before.theme !== settings.theme) {
      this.ctx.applyTheme?.(settings.theme);
    }
    return settings;
  }

  async diagnosticsFull() {
    const report = {
      startedAt: new Date().toISOString(),
      steps: [],
      ip: null,
      trace: null,
      dns: null,
      latency: null,
      speed: null,
      wifi: null,
    };
    const step = (id, status, detail) => {
      report.steps.push({ id, status, detail, at: new Date().toISOString() });
      this.broadcast('diagnostics:progress', { id, status, detail });
    };

    step('network', 'running', 'فحص واجهات الشبكة');
    report.wifi = this.wifi.current;
    step('network', report.wifi?.connected ? 'pass' : 'warn', report.wifi?.connected ? `متصل عبر ${report.wifi.ssid}` : 'لا يوجد اتصال شبكة');

    step('ip', 'running', 'جلب عنوان IP العام');
    const geo = await getPublicGeo();
    report.ip = geo.ok ? geo.value : null;
    step('ip', geo.ok ? 'pass' : 'fail', geo.ok ? `${geo.value.ip} • ${geo.value.country || 'غير معروف'}` : geo.error);
    if (geo.ok) {
      this.store.get().lastIp = geo.value;
      this.store.touch();
      this.broadcast('ip:update', geo.value);
    }

    step('trace', 'running', 'التحقق من مسار الخروج');
    const trace = await getTrace();
    report.trace = trace.ok ? trace.value : null;
    step('trace', trace.ok ? 'pass' : 'warn', trace.ok ? `Colo: ${trace.value.colo || '—'} • WARP: ${trace.value.warp || 'off'}` : trace.error);

    step('dns', 'running', 'مقارنة محلّل DNS المحلي مع Cloudflare وGoogle');
    const dns = await dnsCheck('example.com');
    report.dns = dns;
    step(
      'dns',
      dns.verdict === 'pass' ? 'pass' : dns.verdict === 'warn' ? 'warn' : 'unknown',
      dns.verdict === 'pass'
        ? 'نتائج DNS متطابقة'
        : dns.verdict === 'warn'
          ? 'اختلاف في النتائج — قد يوجد اعتراض DNS'
          : 'تعذّر إكمال المقارنة'
    );

    step('latency', 'running', 'قياس زمن الاستجابة');
    const latency = await latencyTo('https://1.1.1.1/cdn-cgi/trace', 3);
    report.latency = latency;
    step('latency', latency.ok ? 'pass' : 'warn', latency.ok ? `${latency.median} ms` : 'تعذّر القياس');

    step('speed', 'running', 'قياس سرعة التنزيل الفعلية');
    const speed = await downloadSpeed({ maxBytes: 20 * 1024 * 1024, timeoutMs: 8000 });
    report.speed = speed;
    step('speed', speed.ok ? 'pass' : 'warn', speed.ok ? `${speed.mbps} Mbps (${formatBytes(speed.bytes)})` : speed.error || 'تعذّر القياس');

    report.finishedAt = new Date().toISOString();
    this.lastDiagnostics = report;
    this.broadcast('diagnostics:done', report);
    return report;
  }

  exportStats() {
    const summary = this.summary(365);
    const header = 'session_id,server,protocol,started_at,ended_at,seconds,bytes_in,bytes_out,blocked\n';
    const rows = this.store
      .get()
      .sessions.map((session) =>
        [
          session.id,
          csvCell(session.serverName),
          session.protocol,
          session.startedAt,
          session.endedAt,
          session.seconds,
          session.bytesIn,
          session.bytesOut,
          session.blocked || 0,
        ].join(',')
      )
      .join('\n');
    return { csv: header + rows, summary };
  }
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

module.exports = { Services };
