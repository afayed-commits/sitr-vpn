'use strict';

const { EventEmitter } = require('node:events');
const { run } = require('./util');

const FIELD_ALIASES = {
  name: ['name', 'الاسم'],
  state: ['state', 'الحالة'],
  ssid: ['ssid'],
  bssid: ['ap bssid', 'bssid'],
  band: ['band', 'النطاق'],
  channel: ['channel', 'القناة'],
  auth: ['authentication', 'المصادقة'],
  cipher: ['cipher', 'التشفير'],
  signal: ['signal', 'الإشارة'],
  profile: ['profile', 'الملف الشخصي'],
  radio: ['radio type', 'نوع الراديو'],
  rxRate: ['receive rate (mbps)'],
  txRate: ['transmit rate (mbps)'],
};

function decodeNetsh(buffer) {
  return Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer);
}

async function netsh(args) {
  const result = await run(
    'cmd.exe',
    ['/d', '/s', '/c', `chcp 65001>nul & netsh ${args.join(' ')}`],
    { timeout: 12000, encoding: 'utf8' }
  );
  return result.stdout;
}

function parseInterfaces(text) {
  const blocks = String(text).split(/\r?\n\r?\n/).filter((block) => /SSID|State|الحالة/i.test(block));
  const interfaces = [];
  for (const block of blocks) {
    const record = {};
    for (const line of block.split(/\r?\n/)) {
      const index = line.indexOf(':');
      if (index === -1) continue;
      const rawKey = line.slice(0, index).trim().toLowerCase();
      const value = line.slice(index + 1).trim();
      for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
        if (aliases.includes(rawKey)) record[field] = value;
      }
    }
    if (record.ssid || record.state) interfaces.push(record);
  }
  return interfaces;
}

function parseProfiles(text) {
  const profiles = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = /:\s*(.+)$/.exec(line);
    if (!match) continue;
    if (!/profile|الملف/i.test(line)) continue;
    const name = match[1].trim();
    if (name && !/^<none>$/i.test(name)) profiles.push(name);
  }
  return [...new Set(profiles)];
}

/**
 * Reads the real Wi-Fi state through netsh, keeps a trusted-network list and
 * emits a change whenever the connected SSID changes, so the app can apply
 * per-network auto-connect rules.
 */
class WifiMonitor extends EventEmitter {
  constructor({ store, logger }) {
    super();
    this.store = store;
    this.logger = logger;
    this.current = null;
    this.interfaces = [];
    this.timer = null;
    this.lastSsid = undefined;
    this.busy = false;
  }

  async read() {
    if (this.busy) return this.current;
    this.busy = true;
    try {
      const [ifaceText, profileText] = await Promise.all([
        netsh(['wlan', 'show', 'interfaces']),
        netsh(['wlan', 'show', 'profiles']),
      ]);
      this.interfaces = parseInterfaces(ifaceText);
      const connected = this.interfaces.find((item) => /connected|متصل/i.test(item.state || '') && item.ssid);
      const settings = this.store.getSettings();
      this.current = {
        connected: Boolean(connected),
        ssid: connected?.ssid || '',
        bssid: connected?.bssid || '',
        auth: connected?.auth || '',
        cipher: connected?.cipher || '',
        signal: Number(String(connected?.signal || '').replace('%', '')) || 0,
        band: connected?.band || '',
        channel: connected?.channel || '',
        profile: connected?.profile || '',
        interfaceName: connected?.name || '',
        trusted: connected ? settings.trustedNetworks.includes(connected.ssid) : null,
        secure: connected ? /WPA|WPA2|WPA3|SAE|802\.1X/i.test(connected.auth || '') : null,
        profiles: parseProfiles(profileText),
        checkedAt: new Date().toISOString(),
      };
      if (this.current.ssid !== this.lastSsid) {
        this.lastSsid = this.current.ssid;
        this.emit('changed', this.current);
        if (this.current.ssid) {
          this.logger.info('wifi', `شبكة Wi-Fi: ${this.current.ssid}`, {
            secure: this.current.secure,
            trusted: this.current.trusted,
          });
        }
      }
      this.emit('update', this.current);
      return this.current;
    } finally {
      this.busy = false;
    }
  }

  start(intervalMs = 10000) {
    this.read().catch(() => {});
    clearInterval(this.timer);
    this.timer = setInterval(() => this.read().catch(() => {}), intervalMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  setTrusted(ssid, trusted) {
    const settings = this.store.getSettings();
    const list = new Set(settings.trustedNetworks);
    if (trusted) list.add(ssid);
    else list.delete(ssid);
    this.store.updateSettings({ trustedNetworks: [...list] });
    return [...list];
  }

  async shouldAutoConnect() {
    const settings = this.store.getSettings();
    const info = await this.read();
    if (!info.connected) return { ok: false, reason: 'لا يوجد اتصال Wi-Fi' };
    if (settings.trustedNetworks.includes(info.ssid)) return { ok: false, reason: 'شبكة موثوقة' };
    if (!settings.autoConnectUntrustedWifi) return { ok: false, reason: 'التأمين التلقائي غير مفعّل' };
    return { ok: true, ssid: info.ssid };
  }
}

module.exports = { WifiMonitor, parseInterfaces, parseProfiles };
