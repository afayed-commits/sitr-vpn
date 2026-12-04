'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { run, isElevated, sleep, subtractCidrsFromAll } = require('../util');
const { resolveEngine, SOURCE } = require('./paths');

const CANDIDATES = [
  'C:\\Program Files\\WireGuard\\wireguard.exe',
  'C:\\Program Files (x86)\\WireGuard\\wireguard.exe',
];

async function locate(settings) {
  return resolveEngine({
    kind: 'wireguard',
    exeName: 'wireguard.exe',
    explicit: settings?.enginePaths?.wireguard,
    systemCandidates: CANDIDATES,
    pathNames: ['wireguard.exe', 'wireguard'],
  });
}

function rewriteAllowedIps(text, exclusions) {
  if (!exclusions?.length) return text;
  const allowed = subtractCidrsFromAll(exclusions);
  if (!allowed.length) return text;
  let inPeer = false;
  let replaced = false;
  const lines = text.split(/\r?\n/).map((line) => {
    const header = /^\s*\[(Interface|Peer)\]\s*$/i.exec(line);
    if (header) inPeer = header[1].toLowerCase() === 'peer';
    if (inPeer && /^\s*AllowedIPs\s*=/i.test(line)) {
      replaced = true;
      return `AllowedIPs = ${allowed.join(', ')}`;
    }
    return line;
  });
  if (!replaced) {
    lines.push(`AllowedIPs = ${allowed.join(', ')}`);
  }
  return lines.join('\r\n');
}

class WireGuardDriver {
  constructor({ logger, engineDir, store }) {
    this.logger = logger;
    this.engineDir = engineDir;
    this.store = store;
    this.tunnelName = null;
    this.exe = null;
    this.source = '';
  }

  async detect() {
    const found = await locate(this.store.getSettings());
    const elevated = await isElevated();
    this.exe = found?.path || null;
    this.source = found?.source || '';
    return {
      installed: Boolean(found),
      path: this.exe || '',
      source: this.source,
      bundled: this.source === SOURCE.BUNDLED,
      elevated,
      usable: Boolean(found) && elevated,
    };
  }

  async listTunnels() {
    const exe = this.exe || (await locate(this.store.getSettings()))?.path;
    if (!exe) return [];
    //wireguard.exe لا يدعم /dumptunnels على Windows؛ واجهة wg show هي المصدر الموثوق.
    const wg = path.join(path.dirname(exe), 'wg.exe');
    const wgExe = fs.existsSync(wg) ? wg : 'wg.exe';
    const result = await run(wgExe, ['show', 'interfaces'], { timeout: 10000 });
    if (result.code !== 0) return [];
    return result.stdout.split(/\s+/).map((name) => name.trim()).filter(Boolean);
  }

  async connect(server) {
    const found = await locate(this.store.getSettings());
    if (!found) {
      return { ok: false, error: 'لم يُعثر على محرّك WireGuard المدمج أو المثبّت. حدّد مساره في الإعدادات.' };
    }
    const exe = found.path;
    this.exe = exe;
    this.source = found.source;
    if (!server.configPath || !fs.existsSync(server.configPath)) {
      return { ok: false, error: 'ملف إعداد WireGuard غير موجود. أعد استيراد الخادم.' };
    }
    if (!(await isElevated())) {
      return {
        ok: false,
        error: 'تشغيل نفق WireGuard يحتاج صلاحيات مدير لإنشاء محوّل الشبكة. أعد تشغيل سِتر كمسؤول.',
        needsElevation: true,
      };
    }
    const raw = fs.readFileSync(server.configPath, 'utf8');
    const exclusions = this.store.getSettings().splitTunnel || [];
    const prepared = rewriteAllowedIps(raw, exclusions);
    const tunnelName = `sitr-${String(server.id).replace(/[^a-z0-9]/gi, '').slice(0, 10) || 'tunnel'}`;
    const target = path.join(this.engineDir, `${tunnelName}.conf`);
    fs.mkdirSync(this.engineDir, { recursive: true });
    fs.writeFileSync(target, prepared, 'utf8');
    this.logger.info('wireguard', 'تثبيت نفق WireGuard', { tunnelName, exclusions: exclusions.length });
    const result = await run(exe, ['/installtunnelservice', target], { timeout: 30000 });
    if (result.code !== 0) {
      const message = (result.stderr || result.stdout || '').trim();
      return { ok: false, error: `تعذّر تثبيت النفق: ${message || `رمز ${result.code}`}` };
    }
    this.tunnelName = tunnelName;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(1000);
      const tunnels = await this.listTunnels();
      if (tunnels.some((name) => name.toLowerCase() === tunnelName.toLowerCase())) {
        return { ok: true, detail: { tunnelName, engine: 'wireguard', source: this.source } };
      }
    }
    return { ok: false, error: 'بدأت خدمة النفق لكنها لم تصبح جاهزة خلال 20 ثانية.' };
  }

  async disconnect() {
    const exe = this.exe || (await locate(this.store.getSettings()))?.path;
    if (!exe || !this.tunnelName) return { ok: true };
    const name = this.tunnelName;
    this.tunnelName = null;
    const result = await run(exe, ['/uninstalltunnelservice', name], { timeout: 20000 });
    if (result.code !== 0) {
      this.logger.warn('wireguard', 'تعذّر إزالة النفق', { name, stderr: result.stderr.trim() });
      return { ok: false, error: result.stderr.trim() };
    }
    return { ok: true };
  }
}

module.exports = { WireGuardDriver, rewriteAllowedIps };
