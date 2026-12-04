'use strict';

const { EventEmitter } = require('node:events');
const net = require('node:net');
const { LocalProxy } = require('./localproxy');
const { WireGuardDriver } = require('./wireguard');
const { OpenVpnDriver } = require('./openvpn');
const { readProxySettings, applyProxy, restoreProxy } = require('./systemproxy');
const { parseProxyUrl, uuid, sleep, formatBytes } = require('../util');
const { decryptSecret } = require('../secureStorage');

const STATES = ['disconnected', 'connecting', 'connected', 'disconnecting', 'error'];

function verifyProxy(port, timeout = 8000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, detail });
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => {
      socket.write('CONNECT 1.1.1.1:443 HTTP/1.1\r\nHost: 1.1.1.1:443\r\n\r\n');
    });
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      if (buffer.includes('\r\n')) {
        const status = Number((buffer.split('\r\n')[0] || '').split(' ')[1] || 0);
        finish(status === 200, { status });
      }
    });
    socket.once('timeout', () => finish(false, { error: 'انتهت مهلة التحقق' }));
    socket.once('error', (error) => finish(false, { error: error.message }));
  });
}

/**
 * نسخة آمنة من كائن الخادم للواجهة: بلا كلمة سر أبدًا (النص العادي أو المشفر)،
 * مع مؤشر `hasPassword` فقط. كل ما يعبر إلى الريندرر يمر من هنا.
 */
function publicServer(server) {
  if (!server) return null;
  return { ...server, password: '', hasPassword: Boolean(server.password) };
}

class ConnectionManager extends EventEmitter {
  constructor({ store, logger, sampler }) {
    super();
    this.store = store;
    this.logger = logger;
    this.sampler = sampler;
    this.state = 'disconnected';
    this.server = null;
    this.session = null;
    this.lastError = null;
    this.proxy = new LocalProxy(logger);
    this.wireguard = new WireGuardDriver({ logger, engineDir: store.dir + '\\engine', store });
    this.openvpn = new OpenVpnDriver({ logger, store });
    this.proxyBackup = null;
    this.proxyPort = 0;
    this.startedAt = null;
    this._baseline = null;
    this._finalizing = false;

    this.proxy.on('blocked', ({ host }) => {
      this.store.addBlocked(1);
      this.logger.info('blocker', 'حجب طلبًا', { host });
      this.emit('blocked', { host });
    });
    this.proxy.on('upstream-error', ({ host, error }) => {
      this.logger.warn('proxy', 'خطأ في الوكيل الأعلى', { host, error });
      this.emit('log', { level: 'warn', message: `تعذّر تمرير ${host}: ${error}` });
    });
    this.openvpn.onLine((line) => this.emit('engine-log', { engine: 'openvpn', line }));
  }

  setState(state, patch = {}) {
    if (!STATES.includes(state)) return;
    this.state = state;
    const payload = { state, server: publicServer(this.server), error: this.lastError, ...patch };
    this.logger.info('engine', `الحالة: ${state}`, {
      server: this.server?.name,
      error: this.lastError || undefined,
    });
    this.emit('state', payload);
  }

  getStatus() {
    const session = this.session ? this.sessionSnapshot() : null;
    return {
      state: this.state,
      server: publicServer(this.server),
      error: this.lastError,
      session,
      proxyPort: this.proxyPort,
      startedAt: this.startedAt,
      engines: this.engineCache || null,
    };
  }

  sessionSnapshot() {
    if (!this.session) return null;
    const now = Date.now();
    const proxy = this.proxy.stats;
    let bytesIn = proxy.bytesIn;
    let bytesOut = proxy.bytesOut;
    if (this._baseline && this.sampler?.latest) {
      bytesIn += Math.max(0, this.sampler.latest.rx - this._baseline.rx);
      bytesOut += Math.max(0, this.sampler.latest.tx - this._baseline.tx);
    }
    return {
      id: this.session.id,
      serverId: this.server?.id,
      serverName: this.server?.name,
      protocol: this.server?.protocol,
      startedAt: this.session.startedAt,
      seconds: Math.round((now - this.session.startedMs) / 1000),
      bytesIn,
      bytesOut,
      requests: proxy.requests,
      blocked: proxy.blocked,
      activeConnections: proxy.active,
      rateIn: this.sampler?.latest?.inBps || 0,
      rateOut: this.sampler?.latest?.outBps || 0,
    };
  }

  async detectEngines() {
    const [wireguard, openvpn] = await Promise.all([this.wireguard.detect(), this.openvpn.detect()]);
    this.engineCache = { wireguard, openvpn, checkedAt: new Date().toISOString() };
    return this.engineCache;
  }

  async connect(serverId) {
    if (this.state === 'connecting' || this.state === 'disconnecting') {
      return { ok: false, error: 'هناك عملية اتصال أو فصل قيد التنفيذ' };
    }
    if (this.state === 'connected') {
      await this.disconnect();
    }
    const server = this.store.getServer(serverId) || this.store.getSelectedServer();
    if (!server) return { ok: false, error: 'لم يتم اختيار خادم' };

    this.server = server;
    this.lastError = null;
    this.setState('connecting');
    this.store.selectServer(server.id);
    const startedMs = Date.now();
    this.startedAt = new Date(startedMs).toISOString();
    this._baseline = this.sampler?.latest ? { rx: this.sampler.latest.rx, tx: this.sampler.latest.tx } : null;

    try {
      let result;
      if (server.protocol === 'wireguard') {
        result = await this.wireguard.connect(server);
      } else if (server.protocol === 'openvpn') {
        result = await this.openvpn.connect(server);
      } else {
        result = await this.connectProxy(server);
      }

      if (!result.ok) {
        this.lastError = result.error || 'فشل الاتصال';
        this.setState('error');
        this.logger.error('engine', 'فشل الاتصال', { server: server.name, error: this.lastError });
        this._baseline = null;
        return result;
      }

      this.session = {
        id: uuid(),
        startedAt: new Date(startedMs).toISOString(),
        startedMs,
      };
      this.setState('connected');
      this.emit('connected', { server: publicServer(server), detail: result.detail });
      return { ok: true, state: this.state, detail: result.detail };
    } catch (error) {
      this.lastError = error.message;
      this.setState('error');
      this._baseline = null;
      return { ok: false, error: error.message };
    }
  }

  async connectProxy(server) {
    let upstream = null;
    if (server.builtin) {
      upstream = null;
    } else {
      // فك تشفير كلمة السر وقت الاستخدام فقط؛ القيمة المخزنة في state
      // تبقى مشفرة ولا تُستبدل أبدًا بالنص العادي. الترميز مهم لأن كلمة
      // سر فيها @ أو : كانت ستكسر تحليل العنوان.
      const password = decryptSecret(server.password);
      const parsed = parseProxyUrl(
        server.username
          ? `${server.protocol === 'proxy' ? 'http' : server.protocol}://${encodeURIComponent(server.username)}:${encodeURIComponent(password)}@${server.host}:${server.port}`
          : `${server.host}:${server.port}`
      );
      if (!parsed.ok) return { ok: false, error: parsed.error };
      upstream = parsed.value;
    }
    const settings = this.store.getSettings();
    const blocking = settings.blockAds || settings.blockTrackers;
    if (this.proxyBackup === null) {
      this.proxyBackup = await readProxySettings();
      this.store.get().proxyBackup = this.proxyBackup;
      this.store.touch();
    }
    try {
      this.proxyPort = await this.proxy.start({
        port: 0,
        upstream,
        failClosed: Boolean(settings.killSwitch),
        blocking,
        extraBlocked: settings.blockedDomains,
      });
    } catch (error) {
      return { ok: false, error: `تعذّر بدء الوكيل المحلي: ${error.message}` };
    }
    const verification = await verifyProxy(this.proxyPort);
    if (!verification.ok) {
      await this.proxy.stop();
      this.proxyPort = 0;
      return { ok: false, error: `الوكيل المحلي لا يستجيب: ${verification.detail?.error || 'فشل التحقق'}` };
    }
    const applied = await applyProxy(this.proxyPort);
    if (!applied.ok) {
      this.logger.warn('proxy', 'تعذّر تعيين وكيل النظام', applied);
    }
    this.logger.info('proxy', 'النفق جاهز', {
      port: this.proxyPort,
      upstream: upstream ? `${upstream.host}:${upstream.port}` : 'مباشر',
      systemProxy: applied.ok,
    });
    return {
      ok: true,
      detail: {
        engine: 'proxy',
        port: this.proxyPort,
        upstream: upstream ? `${upstream.host}:${upstream.port}` : 'direct',
        systemProxy: applied.ok,
      },
    };
  }

  async disconnect() {
    if (this.state === 'disconnected') return { ok: true, state: 'disconnected' };
    if (this.state === 'connecting') {
      this.setState('disconnecting');
      await this.cleanupTransport();
      this.setState('disconnected');
      return { ok: true, state: 'disconnected' };
    }
    this.setState('disconnecting');
    const snapshot = this.sessionSnapshot();
    await this.cleanupTransport();
    if (snapshot && this.session) {
      const session = {
        id: snapshot.id,
        serverId: snapshot.serverId,
        serverName: snapshot.serverName,
        protocol: snapshot.protocol,
        startedAt: snapshot.startedAt,
        endedAt: new Date().toISOString(),
        seconds: snapshot.seconds,
        bytesIn: snapshot.bytesIn,
        bytesOut: snapshot.bytesOut,
        blocked: snapshot.blocked,
      };
      this.store.recordSession(session);
      this.emit('session-ended', session);
      this.logger.info('engine', 'انتهت الجلسة', {
        duration: session.seconds,
        received: formatBytes(session.bytesIn),
        sent: formatBytes(session.bytesOut),
      });
    }
    this.session = null;
    this._baseline = null;
    this.startedAt = null;
    this.setState('disconnected');
    return { ok: true, state: 'disconnected' };
  }

  async cleanupTransport() {
    try {
      if (this.server?.protocol === 'wireguard') await this.wireguard.disconnect();
      if (this.server?.protocol === 'openvpn') await this.openvpn.disconnect();
      if (this.server?.protocol === 'proxy') {
        await this.proxy.stop();
        this.proxyPort = 0;
        if (this.proxyBackup) {
          await restoreProxy(this.proxyBackup);
          this.proxyBackup = null;
          this.store.get().proxyBackup = null;
          this.store.touch();
        }
      }
    } catch (error) {
      this.logger.warn('engine', 'خطأ أثناء تنظيف النفق', { error: error.message });
    }
  }

  /** Recovers a system proxy left behind by a crash or a killed process. */
  async recoverStaleProxy() {
    const backup = this.store.get().proxyBackup;
    if (!backup) return false;
    this.logger.warn('proxy', 'استعادة إعدادات وكيل النظام من جلسة سابقة');
    await restoreProxy(backup);
    this.store.get().proxyBackup = null;
    this.store.touch();
    return true;
  }

  async toggle(serverId) {
    if (this.state === 'connected' || this.state === 'connecting') return this.disconnect();
    return this.connect(serverId || this.store.get().selectedServerId);
  }
}

module.exports = { ConnectionManager, verifyProxy };
