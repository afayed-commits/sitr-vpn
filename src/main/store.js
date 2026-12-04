'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { readJsonSafe, writeFileAtomic, uuid } = require('./util');
const { encryptSecret, isEncrypted, PASSWORD_MASK } = require('./secureStorage');

const SCHEMA_VERSION = 1;

const DEFAULT_SETTINGS = {
  theme: 'system',
  accent: 'teal',
  reduceMotion: false,
  launchAtStartup: false,
  startMinimized: false,
  closeToTray: true,
  notifications: true,
  autoConnect: false,
  autoConnectUntrustedWifi: true,
  killSwitch: false,
  blockAds: true,
  blockTrackers: true,
  dnsProtection: true,
  protocol: 'auto',
  autoReconnect: true,
  pingInterval: 60,
  splitTunnel: [],
  enginePaths: { wireguard: '', openvpn: '' },
  trustedNetworks: [],
  blockedDomains: [],
  onboarded: false,
  language: 'ar',
};

function builtinServers() {
  return [
    {
      id: 'local-test-tunnel',
      name: 'نفق الاختبار المحلي',
      country: 'جهازك',
      countryCode: 'LO',
      city: '127.0.0.1',
      host: '127.0.0.1',
      port: 0,
      protocol: 'proxy',
      configPath: '',
      favorite: false,
      builtin: true,
      note: 'نفق وكيل حقيقي يعمل داخل التطبيق لاختبار المسار والقياس. لا يغيّر عنوان IP.',
      createdAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
    },
  ];
}

function defaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    settings: structuredClone(DEFAULT_SETTINGS),
    servers: builtinServers(),
    selectedServerId: 'local-test-tunnel',
    sessions: [],
    daily: {},
    counters: { lifetimeIn: 0, lifetimeOut: 0, lifetimeSeconds: 0, sessions: 0, blocked: 0 },
    lastIp: null,
    proxyBackup: null,
    window: { width: 1380, height: 880, maximized: false },
    appVersion: null,
  };
}

function coerceState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const state = { ...base, ...raw };
  state.settings = { ...base.settings, ...(raw.settings || {}) };
  state.settings.enginePaths = { ...base.settings.enginePaths, ...(raw.settings?.enginePaths || {}) };
  state.settings.splitTunnel = Array.isArray(state.settings.splitTunnel) ? state.settings.splitTunnel : [];
  state.settings.trustedNetworks = Array.isArray(state.settings.trustedNetworks)
    ? state.settings.trustedNetworks
    : [];
  state.settings.blockedDomains = Array.isArray(state.settings.blockedDomains)
    ? state.settings.blockedDomains
    : [];
  state.servers = Array.isArray(raw.servers) && raw.servers.length ? raw.servers : base.servers;
  if (!state.servers.some((server) => server.id === 'local-test-tunnel')) {
    state.servers = [...builtinServers(), ...state.servers];
  }
  state.sessions = Array.isArray(raw.sessions) ? raw.sessions.slice(-500) : [];
  state.daily = raw.daily && typeof raw.daily === 'object' ? raw.daily : {};
  state.counters = { ...base.counters, ...(raw.counters || {}) };
  state.schemaVersion = SCHEMA_VERSION;
  return state;
}

class Store extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir;
    this.file = path.join(dir, 'sitr-state.json');
    this.state = defaultState();
    this._saveTimer = null;
    this._loaded = false;
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    const raw = readJsonSafe(this.file);
    if (raw === null) {
      if (fs.existsSync(this.file)) {
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch {
          /* ignore */
        }
      }
      this.state = defaultState();
    } else {
      this.state = coerceState(raw);
    }
    this._loaded = true;
    const migrated = this.migrateStoredSecrets();
    if (raw === null || migrated) this.saveNow();
    return this.state;
  }

  /**
   * ترحيل كلمات السر القديمة (نص عادي) إلى الصيغة المشفرة. يُستدعى مرة واحدة
   * عند التحميل؛ إذا لم يكن التشفير متاحًا (اختبارات node) تبقى القيم كما هي
   * ولا يُعاد حفظ الملف.
   */
  migrateStoredSecrets() {
    let migrated = false;
    for (const server of this.state.servers || []) {
      if (!server || typeof server !== 'object') continue;
      const password = server.password;
      if (typeof password === 'string' && password.length > 0 && !isEncrypted(password)) {
        const encrypted = encryptSecret(password);
        if (encrypted !== password) {
          server.password = encrypted;
          migrated = true;
        }
      }
    }
    return migrated;
  }

  get() {
    return this.state;
  }

  getSettings() {
    return this.state.settings;
  }

  getServer(id) {
    return this.state.servers.find((server) => server.id === id) || null;
  }

  getSelectedServer() {
    return this.getServer(this.state.selectedServerId) || this.state.servers[0] || null;
  }

  selectServer(id) {
    if (!this.getServer(id)) return false;
    this.state.selectedServerId = id;
    this.touch();
    return true;
  }

  addServer(server) {
    const record = {
      id: server.id || uuid(),
      name: String(server.name || 'خادم جديد').slice(0, 80),
      country: String(server.country || '').slice(0, 60),
      countryCode: String(server.countryCode || 'XX').toUpperCase().slice(0, 2),
      city: String(server.city || '').slice(0, 60),
      host: String(server.host || '').slice(0, 255),
      port: Number(server.port) || 0,
      protocol: ['wireguard', 'openvpn', 'proxy'].includes(server.protocol) ? server.protocol : 'proxy',
      configPath: String(server.configPath || ''),
      username: String(server.username || ''),
      // تُحفظ كلمة السر مشفرة دائمًا في state (انظر secureStorage.js)؛
      // لا يصل نص عادي أبدًا إلى saveNow().
      password: encryptSecret(String(server.password || '')),
      favorite: Boolean(server.favorite),
      builtin: false,
      note: String(server.note || '').slice(0, 240),
      createdAt: new Date().toISOString(),
    };
    this.state.servers.push(record);
    this.touch();
    return record;
  }

  updateServer(id, patch) {
    const server = this.getServer(id);
    if (!server || server.builtin) return null;
    Object.assign(server, {
      name: patch.name !== undefined ? String(patch.name).slice(0, 80) : server.name,
      country: patch.country !== undefined ? String(patch.country).slice(0, 60) : server.country,
      countryCode:
        patch.countryCode !== undefined
          ? String(patch.countryCode).toUpperCase().slice(0, 2)
          : server.countryCode,
      city: patch.city !== undefined ? String(patch.city).slice(0, 60) : server.city,
      host: patch.host !== undefined ? String(patch.host).slice(0, 255) : server.host,
      port: patch.port !== undefined ? Number(patch.port) || 0 : server.port,
      protocol: patch.protocol !== undefined ? patch.protocol : server.protocol,
      configPath: patch.configPath !== undefined ? String(patch.configPath) : server.configPath,
      username: patch.username !== undefined ? String(patch.username) : server.username,
      // إذا عاد قناع العرض («••••••••») من نموذج التعديل، فهذا يعني أن
      // المستخدم لم يغيّر كلمة السر — نُبقي المخزنة كما هي بدل استبدالها بالقناع.
      password:
        patch.password !== undefined && patch.password !== PASSWORD_MASK
          ? encryptSecret(String(patch.password))
          : server.password,
      note: patch.note !== undefined ? String(patch.note).slice(0, 240) : server.note,
      favorite: patch.favorite !== undefined ? Boolean(patch.favorite) : server.favorite,
    });
    this.touch();
    return server;
  }

  removeServer(id) {
    const index = this.state.servers.findIndex((server) => server.id === id && !server.builtin);
    if (index === -1) return false;
    this.state.servers.splice(index, 1);
    if (this.state.selectedServerId === id) {
      this.state.selectedServerId = this.state.servers[0]?.id || null;
    }
    this.touch();
    return true;
  }

  updateSettings(patch) {
    const allowed = Object.keys(DEFAULT_SETTINGS);
    for (const [key, value] of Object.entries(patch || {})) {
      if (!allowed.includes(key)) continue;
      if (key === 'enginePaths') {
        this.state.settings.enginePaths = { ...this.state.settings.enginePaths, ...(value || {}) };
      } else if (key === 'splitTunnel' || key === 'trustedNetworks' || key === 'blockedDomains') {
        if (Array.isArray(value)) this.state.settings[key] = value.map(String).slice(0, 500);
      } else {
        this.state.settings[key] = value;
      }
    }
    this.touch();
    return this.state.settings;
  }

  recordSession(session) {
    this.state.sessions.push(session);
    if (this.state.sessions.length > 500) this.state.sessions = this.state.sessions.slice(-500);
    this.state.counters.lifetimeIn += Math.max(0, session.bytesIn || 0);
    this.state.counters.lifetimeOut += Math.max(0, session.bytesOut || 0);
    this.state.counters.lifetimeSeconds += Math.max(0, session.seconds || 0);
    this.state.counters.sessions += 1;
    this.addDaily(session);
    this.touch();
  }

  addDaily(session) {
    const day = new Date(session.startedAt).toLocaleDateString('en-CA');
    const bucket = this.state.daily[day] || { in: 0, out: 0, seconds: 0, sessions: 0 };
    bucket.in += Math.max(0, session.bytesIn || 0);
    bucket.out += Math.max(0, session.bytesOut || 0);
    bucket.seconds += Math.max(0, session.seconds || 0);
    bucket.sessions += 1;
    this.state.daily[day] = bucket;
  }

  addBlocked(count = 1) {
    this.state.counters.blocked += Math.max(0, count);
    this.touchSoon();
  }

  resetStatistics() {
    this.state.sessions = [];
    this.state.daily = {};
    this.state.counters = { lifetimeIn: 0, lifetimeOut: 0, lifetimeSeconds: 0, sessions: 0, blocked: 0 };
    this.touch();
  }

  resetAll() {
    const preserved = {
      schemaVersion: SCHEMA_VERSION,
      createdAt: this.state.createdAt,
    };
    this.state = { ...defaultState(), ...preserved };
    this.touch();
    this.saveNow();
  }

  exportData() {
    return structuredClone(this.state);
  }

  touch() {
    this.state.updatedAt = new Date().toISOString();
    this.saveSoon();
    this.emit('changed', this.state);
  }

  touchSoon() {
    this.saveSoon();
  }

  saveSoon() {
    if (!this._loaded) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 250);
  }

  saveNow() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    if (!this._loaded) return;
    try {
      writeFileAtomic(this.file, JSON.stringify(this.state, null, 2));
    } catch (error) {
      this.emit('error', error);
    }
  }
}

module.exports = { Store, DEFAULT_SETTINGS, SCHEMA_VERSION };
