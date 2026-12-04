'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function uuid() {
  return crypto.randomUUID();
}

/**
 * Runs a command and resolves with { code, stdout, stderr, timedOut }.
 * Never rejects for a non-zero exit code: callers decide what an error means.
 */
function run(command, args = [], options = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        windowsHide: true,
        timeout: options.timeout ?? 15000,
        maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
        encoding: 'utf8',
        env: { ...process.env, ...(options.env || {}) },
      },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || '') + (error && !stderr ? String(error.message || '') : ''),
          timedOut: Boolean(error && error.killed),
        });
      }
    );
    if (options.input && child.stdin) {
      child.stdin.end(options.input);
    }
  });
}

let elevationCache = null;
async function isElevated() {
  if (elevationCache !== null) return elevationCache;
  const result = await run('whoami', ['/groups']);
  elevationCache = /S-1-16-12288/.test(result.stdout);
  return elevationCache;
}

function fileExists(candidate) {
  try {
    return Boolean(candidate) && fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Finds an executable in an explicit list of candidates plus PATH. */
async function findExecutable(candidates, pathNames = []) {
  for (const candidate of candidates) {
    if (fileExists(candidate)) return candidate;
  }
  for (const name of pathNames) {
    const result = await run('where.exe', [name], { timeout: 5000 });
    if (result.code === 0) {
      const first = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0];
      if (first && fileExists(first)) return first;
    }
  }
  return null;
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeFileAtomic(file, contents) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, contents, 'utf8');
  fs.renameSync(tmp, file);
}

/** "http://user:pass@host:8080" | "socks5://host:1080" | "host:3128" */
function parseProxyUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'عنوان الوكيل فارغ' };
  }
  let value = raw.trim();
  if (!/^[a-z0-9+.-]+:\/\//i.test(value)) value = `http://${value}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: 'صيغة عنوان الوكيل غير صحيحة' };
  }
  const protocol = url.protocol.replace(':', '').toLowerCase();
  if (!['http', 'https', 'socks5', 'socks5h', 'socks4'].includes(protocol)) {
    return { ok: false, error: `بروتوكول الوكيل غير مدعوم: ${protocol}` };
  }
  const port = Number(url.port || (protocol.startsWith('socks') ? 1080 : 8080));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'منفذ الوكيل غير صالح' };
  }
  const username = url.username ? decodeURIComponent(url.username) : '';
  const password = url.password ? decodeURIComponent(url.password) : '';
  return {
    ok: true,
    value: {
      protocol,
      host: url.hostname,
      port,
      username,
      password,
      url: `${protocol}://${url.hostname}:${port}`,
    },
  };
}

function ipToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function intToIp(value) {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
}

function parseCidr(cidr) {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/.exec(String(cidr).trim());
  if (!match) return null;
  const base = ipToInt(match[1]);
  if (base === null) return null;
  const prefix = match[2] === undefined ? 32 : Number(match[2]);
  if (prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { start: (base & mask) >>> 0, end: ((base & mask) >>> 0) + (2 ** (32 - prefix) - 1), prefix };
}

/**
 * Computes the AllowedIPs list that covers 0.0.0.0/0 while excluding the
 * supplied CIDRs. Used for route-level split tunnelling with WireGuard.
 */
function subtractCidrsFromAll(exclusions) {
  const parsed = exclusions.map(parseCidr).filter(Boolean).sort((a, b) => a.start - b.start);
  const ranges = [];
  let cursor = 0;
  for (const range of parsed) {
    if (range.start > cursor) ranges.push([cursor, range.start - 1]);
    cursor = Math.max(cursor, range.end + 1);
    if (cursor > 0xffffffff) break;
  }
  if (cursor <= 0xffffffff) ranges.push([cursor, 0xffffffff]);
  return ranges
    .filter(([start, end]) => start <= end)
    .map(([start, end]) => {
      const prefix = 32 - Math.floor(Math.log2(end - start + 1));
      return `${intToIp(start)}/${prefix}`;
    });
}

function parseWireGuardConfig(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: 'ملف الإعداد فارغ' };
  }
  const lines = text.split(/\r?\n/);
  const sections = { interface: {}, peers: [] };
  let current = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[(Interface|Peer)\]$/i.exec(line);
    if (header) {
      if (header[1].toLowerCase() === 'interface') {
        current = sections.interface;
      } else {
        current = {};
        sections.peers.push(current);
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1 || !current) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    current[key] = value;
  }
  const iface = sections.interface;
  const errors = [];
  if (!iface.privatekey) errors.push('المفتاح الخاص (PrivateKey) مفقود');
  if (!sections.peers.length) errors.push('لا يوجد أي Peer في الإعداد');
  for (const [index, peer] of sections.peers.entries()) {
    if (!peer.publickey) errors.push(`المفتاح العام للـ Peer رقم ${index + 1} مفقود`);
    if (!peer.endpoint) errors.push(`عنوان Endpoint للـ Peer رقم ${index + 1} مفقود`);
  }
  if (errors.length) return { ok: false, error: errors.join('، ') };
  const endpoint = sections.peers[0].endpoint;
  const [host, portText] = endpoint.split(':');
  const port = Number(portText || 51820);
  return {
    ok: true,
    value: {
      kind: 'wireguard',
      name: path.basename(iface.name || 'wireguard'),
      address: iface.address || '',
      dns: iface.dns || '',
      host,
      port,
      endpoint,
      peers: sections.peers.length,
      allowedIps: sections.peers[0].allowedips || '',
      raw: text,
    },
  };
}

function validateOpenVpnConfig(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: 'ملف الإعداد فارغ' };
  }
  const hasClient = /^\s*client\s*$/im.test(text);
  const hasStaticKey = /^\s*secret\s+\S+/im.test(text);
  const remotes = [...text.matchAll(/^\s*remote\s+(\S+)\s+(\d+)/gim)].map((match) => ({
    host: match[1],
    port: Number(match[2]),
  }));
  if (!hasClient && !hasStaticKey) {
    return { ok: false, error: 'الملف لا يحتوي على السطر client ولا على مفتاح ثابت secret' };
  }
  if (!remotes.length) return { ok: false, error: 'لا يوجد سطر remote صالح' };
  const proto = /^\s*proto\s+(\S+)/im.exec(text)?.[1] || 'udp';
  const dev = /^\s*dev\s+(\S+)/im.exec(text)?.[1] || 'tun';
  return {
    ok: true,
    value: {
      kind: 'openvpn',
      host: remotes[0].host,
      port: remotes[0].port,
      remotes,
      proto,
      dev,
      raw: text,
    },
  };
}

/**قارئ صفوف CSV بسيط يدعم الحقول المقتبسة والفواصل داخلها. */
function parseCsvRow(line) {
  const cells = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

/**يقرأ قائمة VPNGate (صيغة iPhone API) إلى سجلات مطابقة لواجهة سِتر. */
function parseVpnGateList(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: 'قائمة VPNGate فارغة', entries: [] };
  }
  const entries = [];
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('*') || line.startsWith('#')) continue;
    const cells = parseCsvRow(line);
    if (cells.length < 15 || !cells[0].trim() || !cells[14].trim()) {
      skipped += 1;
      continue;
    }
    entries.push({
      hostName: cells[0].trim(),
      ip: cells[1].trim(),
      countryLong: cells[5].trim(),
      countryShort: cells[6].trim().toUpperCase().slice(0, 2),
      configBase64: cells[14].trim(),
    });
  }
  if (!entries.length) {
    return { ok: false, error: 'لم يتم العثور على خوادم صالحة في القائمة', entries: [], skipped };
  }
  return { ok: true, entries, skipped };
}

/**فك ترميز Base64 (ليس تشفيرًا) لحقل إعدادات OpenVPN مع حدّ للحجم. */
function decodeVpnGateConfig(base64, maxBytes = 256 * 1024) {
  if (typeof base64 !== 'string' || !base64.trim()) {
    return { ok: false, error: 'لا يوجد محتوى للإعداد' };
  }
  const compact = base64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    return { ok: false, error: 'ترميز Base64 غير صالح' };
  }
  const buffer = Buffer.from(compact, 'base64');
  if (!buffer.length || buffer.length > maxBytes) {
    return { ok: false, error: 'حجم الإعداد أكبر من الحد المسموح' };
  }
  return { ok: true, value: buffer.toString('utf8') };
}

/*
 * إعدادات VPNGate مصدر خارجي غير موثوق. نحتفظ فقط بالتوجيهات اللازمة للاتصال
 * ونحذف أي توجيه يشغّل سكربتات أو إضافات أو يغيّر مسار السجلات/المنافذ.
 */
const OPENVPN_SAFE_DIRECTIVES = new Set([
  'client', 'dev', 'proto', 'remote', 'remote-random', 'resolv-retry', 'nobind',
  'persist-key', 'persist-tun', 'cipher', 'data-ciphers', 'data-ciphers-fallback',
  'auth', 'tls-client', 'remote-cert-tls', 'key-direction', 'verb',
  'mute-replay-warnings', 'auth-nocache', 'float', 'connect-retry',
  'connect-retry-max', 'connect-timeout', 'server-poll-timeout', 'keepalive',
  'ping', 'ping-restart', 'explicit-exit-notify', 'route', 'route-gateway',
  'redirect-gateway', 'block-outside-dns', 'disable-ipv6',
]);
const OPENVPN_SAFE_SECTIONS = new Set(['ca', 'cert', 'key', 'tls-crypt', 'tls-auth']);

function sanitizeOpenVpnConfig(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: 'محتوى الإعداد فارغ' };
  }
  const output = [];
  let openSection = null;
  let skipSection = null;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (skipSection) {
      if (line.toLowerCase() === `</${skipSection}>`) skipSection = null;
      continue;
    }
    if (openSection) {
      output.push(raw);
      if (line.toLowerCase() === `</${openSection}>`) openSection = null;
      continue;
    }
    if (!line || /^(#|;)/.test(line)) {
      output.push(raw);
      continue;
    }
    const section = /^<([a-z-]+)>\s*$/i.exec(line);
    if (section) {
      const name = section[1].toLowerCase();
      if (OPENVPN_SAFE_SECTIONS.has(name)) {
        openSection = name;
        output.push(raw);
      } else {
        skipSection = name;
      }
      continue;
    }
    if (line.startsWith('</')) continue;
    const directive = line.split(/\s+/)[0].toLowerCase();
    if (OPENVPN_SAFE_DIRECTIVES.has(directive)) output.push(raw);
  }
  const clean = `${output.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
  if (!/^\s*client\s*$/im.test(clean)) {
    return { ok: false, error: 'الإعداد لا يحتوي على client بعد التنظيف' };
  }
  if (!/^\s*remote\s+\S+\s+\d+/im.test(clean)) {
    return { ok: false, error: 'الإعداد لا يحتوي على remote بعد التنظيف' };
  }
  return { ok: true, value: clean };
}

function formatBytes(bytes, decimals = 1) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(decimals)} ${units[unit]}`;
}

module.exports = {
  sleep,
  clamp,
  uuid,
  run,
  isElevated,
  findExecutable,
  fileExists,
  readJsonSafe,
  writeFileAtomic,
  parseProxyUrl,
  parseCidr,
  subtractCidrsFromAll,
  parseWireGuardConfig,
  validateOpenVpnConfig,
  parseCsvRow,
  parseVpnGateList,
  decodeVpnGateConfig,
  sanitizeOpenVpnConfig,
  formatBytes,
};
