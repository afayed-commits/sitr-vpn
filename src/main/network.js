'use strict';

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const dns = require('node:dns');
const net = require('node:net');
const https = require('node:https');
const crypto = require('node:crypto');
const { run, sleep } = require('./util');

const SAMPLER_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
while($true){
  $s=@(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface)
  $rx=0;$tx=0;$a=@()
  foreach($x in $s){
    $n=[string]$x.Name
    if($n -match 'Loopback|isatap|Teredo'){ continue }
    $r=[uint64]$x.BytesReceivedPersec; $t=[uint64]$x.BytesSentPersec
    $rx+=$r; $tx+=$t
    $a+=[pscustomobject]@{n=$n;rx=$r;tx=$t}
  }
  $o=[pscustomobject]@{t=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();rx=$rx;tx=$tx;a=$a}
  $o|ConvertTo-Json -Compress -Depth 3
  Start-Sleep -Milliseconds 1000
}
`;

/**
 * Samples real Windows adapter byte counters once per second through a single
 * long-lived PowerShell process. Falls back to proxy-only accounting when
 * PowerShell is unavailable, and always reports which source is in use.
 */
class NetworkSampler extends EventEmitter {
  constructor(logger) {
    super();
    this.logger = logger;
    this.process = null;
    this.buffer = '';
    this.previous = null;
    this.latest = { at: Date.now(), rx: 0, tx: 0, inBps: 0, outBps: 0, source: 'none', adapters: [] };
    this.adapters = [];
    this.proxyCounters = { rx: 0, tx: 0 };
    this.stopped = false;
    this.adapterTimer = null;
  }

  async start() {
    this.stopped = false;
    await this.refreshAdapters();
    this.spawnSampler();
    this.adapterTimer = setInterval(() => this.refreshAdapters(), 20000);
    this.adapterTimer.unref?.();
  }

  spawnSampler() {
    if (this.stopped || this.process) return;
    try {
      this.process = spawn(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SAMPLER_SCRIPT],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      this.process.stdout.setEncoding('utf8');
      this.process.stdout.on('data', (chunk) => this.onData(chunk));
      this.process.stderr.on('data', () => {});
      this.process.on('exit', () => {
        this.process = null;
        if (!this.stopped) setTimeout(() => this.spawnSampler(), 4000);
      });
      this.process.on('error', () => {
        this.process = null;
      });
    } catch (error) {
      this.logger.warn('network', 'تعذّر تشغيل مجمّع الإحصاءات', { error: error.message });
    }
  }

  onData(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== '{') continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      this.consume(parsed);
    }
  }

  consume(sample) {
    const at = Number(sample.t) || Date.now();
    const rx = Number(sample.rx) || 0;
    const tx = Number(sample.tx) || 0;
    let inBps = 0;
    let outBps = 0;
    if (this.previous) {
      const dt = Math.max(0.2, (at - this.previous.at) / 1000);
      inBps = Math.max(0, (rx - this.previous.rx) / dt);
      outBps = Math.max(0, (tx - this.previous.tx) / dt);
    }
    this.previous = { at, rx, tx };
    this.latest = {
      at,
      rx,
      tx,
      inBps,
      outBps,
      source: 'adapter',
      adapters: Array.isArray(sample.a) ? sample.a.map((item) => ({ name: item.n, rx: item.rx, tx: item.tx })) : [],
    };
    this.emit('sample', this.latest);
  }

  async refreshAdapters() {
    const result = await run(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-NetAdapter | Select-Object Name,InterfaceDescription,Status,LinkSpeed,MacAddress | ConvertTo-Json -Compress',
      ],
      { timeout: 12000 }
    );
    if (result.code === 0 && result.stdout.trim()) {
      try {
        const parsed = JSON.parse(result.stdout);
        this.adapters = (Array.isArray(parsed) ? parsed : [parsed]).map((adapter) => ({
          name: adapter.Name,
          description: adapter.InterfaceDescription,
          status: adapter.Status,
          linkSpeed: adapter.LinkSpeed,
          mac: adapter.MacAddress,
        }));
        this.emit('adapters', this.adapters);
        return this.adapters;
      } catch {
        /* ignore */
      }
    }
    return this.adapters;
  }

  addProxyBytes(inBytes, outBytes) {
    this.proxyCounters.rx += Math.max(0, inBytes);
    this.proxyCounters.tx += Math.max(0, outBytes);
  }

  snapshot() {
    return {
      ...this.latest,
      adapters: this.adapters.length ? this.adapters : this.latest.adapters,
      proxy: { ...this.proxyCounters },
    };
  }

  stop() {
    this.stopped = true;
    clearInterval(this.adapterTimer);
    if (this.process) {
      try {
        this.process.kill();
      } catch {
        /* ignore */
      }
      this.process = null;
    }
  }
}

async function fetchJson(url, timeoutMs = 8000) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json', 'user-agent': 'SitrVPN/1.0' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * جلب نص من HTTPS مع حدّ للحجم ومهلة وإعادة توجيه.
 * VPNGate لا يكمل المصافحة مع TLS 1.3 في Node، وبعض عناوين IP الخاصة به تقطع
 * الاتصال حتى مع TLS 1.2، لذلك نجرّب كل عناوين المضيف قبل إعلان الفشل.
 */
function requestTextFromAddress(target, address, options) {
  const { timeout = 30000, maxBytes = 8 * 1024 * 1024, redirects = 3, headers = {} } = options;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const request = https.request(
      {
        protocol: 'https:',
        host: address.address,
        port: target.port || 443,
        family: address.family,
        servername: target.hostname,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: { accept: '*/*', 'user-agent': 'SitrVPN/1.0', ...headers },
        secureOptions: crypto.constants.SSL_OP_NO_TLSv1_3,
      },
      (response) => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location && redirects > 0) {
          response.resume();
          let next;
          try {
            next = new URL(response.headers.location, target).toString();
          } catch (error) {
            fail(error);
            return;
          }
          fetchTextOnce(next, { timeout, maxBytes, redirects: redirects - 1, headers }).then(done, fail);
          return;
        }
        if (status !== 200) {
          response.resume();
          fail(new Error(`HTTP ${status}`));
          return;
        }
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            request.destroy(new Error('الاستجابة كبيرة جدًا'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
        response.on('error', fail);
      }
    );
    request.on('error', fail);
    request.setTimeout(timeout, () => request.destroy(new Error('انتهت مهلة الطلب')));
    request.end();
  });
}

async function fetchTextOnce(url, options = {}) {
  let target;
  try {
    target = new URL(url);
  } catch {
    throw new Error('رابط غير صالح');
  }
  if (target.protocol !== 'https:') throw new Error('يُسمح بـ HTTPS فقط');

  let addresses;
  try {
    addresses = await dns.promises.lookup(target.hostname, { all: true });
  } catch (error) {
    throw new Error(`تعذّر حلّ اسم المضيف: ${error.message}`);
  }
  if (!addresses.length) addresses = [{ address: target.hostname, family: 4 }];

  let lastError;
  for (const address of addresses) {
    try {
      return await requestTextFromAddress(target, address, options);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**إعادة محاولة قصيرة للخوادم التي تقطع الاتصال أحيانًا أثناء المصافحة. */
async function fetchText(url, options = {}) {
  const attempts = Math.max(1, options.attempts || 3);
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetchTextOnce(url, options);
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await sleep(800 * 2 ** attempt);
    }
  }
  throw lastError;
}

function normalizeGeo(data) {
  if (!data || typeof data !== 'object') return null;
  const ip = data.ip || data.query || null;
  if (!ip) return null;
  return {
    ip,
    country: data.country || data.country_name || '',
    countryCode: (data.country_code || data.countryCode || '').toUpperCase(),
    city: data.city || '',
    region: data.region || data.regionName || '',
    isp: data.connection?.isp || data.org || data.isp || '',
    timezone: data.timezone?.id || data.timezone || '',
    latitude: data.latitude ?? data.lat ?? null,
    longitude: data.longitude ?? data.lon ?? null,
    source: data.__source,
    checkedAt: new Date().toISOString(),
  };
}

async function getPublicGeo() {
  const providers = [
    {
      name: 'ipwho.is',
      url: 'https://ipwho.is/?fields=ip,success,country,country_code,city,region,connection,timezone,latitude,longitude',
    },
    { name: 'ipapi.co', url: 'https://ipapi.co/json/' },
    { name: 'ipify', url: 'https://api.ipify.org?format=json' },
  ];
  let lastError = null;
  for (const provider of providers) {
    try {
      const data = await fetchJson(provider.url, 7000);
      const geo = normalizeGeo({ ...data, __source: provider.name });
      if (geo?.ip) return { ok: true, value: geo };
    } catch (error) {
      lastError = error;
    }
  }
  return { ok: false, error: lastError?.message || 'تعذّر الاتصال بخدمة تحديد العنوان' };
}

async function getTrace() {
  try {
    const response = await fetch('https://www.cloudflare.com/cdn-cgi/trace', {
      signal: AbortSignal.timeout(7000),
      headers: { 'user-agent': 'SitrVPN/1.0' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    const out = {};
    for (const line of text.split('\n')) {
      const index = line.indexOf('=');
      if (index > 0) out[line.slice(0, index)] = line.slice(index + 1);
    }
    return { ok: true, value: out };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function pingTcp(host, port = 443, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      socket.destroy();
      resolve({ ok, ms: Math.round(ms), error: ok ? undefined : error });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, 'انتهت المهلة'));
    socket.once('error', (error) => finish(false, error.code || error.message));
    try {
      socket.connect(port, host);
    } catch (error) {
      finish(false, error.message);
    }
  });
}

async function pingMany(servers, concurrency = 6) {
  const results = [];
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, servers.length || 1) }, async () => {
    while (index < servers.length) {
      const current = servers[index++];
      const target = current.port || (current.protocol === 'wireguard' ? 51820 : current.protocol === 'openvpn' ? 1194 : 443);
      const result = await pingTcp(current.host, target, 3500);
      results.push({ id: current.id, ...result, at: new Date().toISOString() });
    }
  });
  await Promise.all(workers);
  return results;
}

async function dnsServers() {
  const result = await run(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-DnsClientServerAddress -AddressFamily IPv4 | Select-Object InterfaceAlias,ServerAddresses | ConvertTo-Json -Compress',
    ],
    { timeout: 10000 }
  );
  if (result.code !== 0 || !result.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(result.stdout);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows
      .filter((row) => Array.isArray(row.ServerAddresses) && row.ServerAddresses.length)
      .map((row) => ({ adapter: row.InterfaceAlias, servers: row.ServerAddresses }));
  } catch {
    return [];
  }
}

async function resolveWithServers(host, servers) {
  const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 2 });
  resolver.setServers(servers);
  const started = Date.now();
  try {
    const addresses = await resolver.resolve4(host);
    return { ok: true, addresses: addresses.sort(), ms: Date.now() - started };
  } catch (error) {
    return { ok: false, error: error.code || error.message, ms: Date.now() - started };
  }
}

async function resolveDoH(host, provider) {
  const started = Date.now();
  try {
    const response = await fetch(`${provider.url}?name=${encodeURIComponent(host)}&type=A`, {
      headers: { accept: 'application/dns-json', 'user-agent': 'SitrVPN/1.0' },
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const addresses = (data.Answer || [])
      .filter((answer) => answer.type === 1)
      .map((answer) => answer.data)
      .sort();
    return { ok: true, addresses, ms: Date.now() - started, provider: provider.name };
  } catch (error) {
    return { ok: false, error: error.message, ms: Date.now() - started, provider: provider.name };
  }
}

/**
 * Compares the local resolver with two independent encrypted resolvers. A
 * mismatch is reported as "possible interception" rather than a proven leak.
 */
async function dnsCheck(host = 'example.com') {
  const systemServers = await dnsServers();
  const flat = systemServers.flatMap((row) => row.servers);
  const system = await resolveWithServers(host, flat.length ? flat : ['1.1.1.1']);
  const cloudflare = await resolveDoH(host, { name: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query' });
  const google = await resolveDoH(host, { name: 'Google', url: 'https://dns.google/resolve' });
  const reference = cloudflare.ok ? cloudflare.addresses : google.addresses;
  const matches = system.ok && reference.length ? system.addresses.join(',') === reference.join(',') : null;
  const privateResolver = flat.some((address) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(address));
  const verdict = matches === true ? 'pass' : matches === false ? 'warn' : 'unknown';
  return {
    host,
    systemServers: flat,
    interfaces: systemServers,
    system,
    cloudflare,
    google,
    reference,
    matches,
    privateResolver,
    verdict,
    checkedAt: new Date().toISOString(),
  };
}

function downloadSpeed({ maxBytes = 30 * 1024 * 1024, timeoutMs = 9000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let bytes = 0;
    let settled = false;
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      const seconds = Math.max(0.05, (Date.now() - started) / 1000);
      resolve({
        ok: bytes > 0,
        bytes,
        seconds: Number(seconds.toFixed(2)),
        mbps: Number(((bytes * 8) / seconds / 1e6).toFixed(2)),
        ...extra,
      });
    };
    const request = https.get(
      'https://speed.cloudflare.com/__down?bytes=50000000',
      {
        headers: { 'user-agent': 'SitrVPN/1.0', accept: '*/*' },
        timeout: timeoutMs,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          finish({ ok: false, error: `HTTP ${response.statusCode}` });
          return;
        }
        response.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes >= maxBytes || Date.now() - started > timeoutMs) {
            response.destroy();
            finish({ capped: true });
          }
        });
        response.on('end', () => finish({ capped: false }));
        response.on('error', () => finish({ capped: true }));
      }
    );
    request.on('timeout', () => {
      request.destroy();
      finish({ capped: true });
    });
    request.on('error', (error) => finish({ ok: false, error: error.code || error.message }));
    setTimeout(() => {
      request.destroy();
      finish({ capped: true });
    }, timeoutMs + 500).unref?.();
  });
}

async function latencyTo(url, samples = 3) {
  const values = [];
  for (let i = 0; i < samples; i += 1) {
    const started = Date.now();
    try {
      await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(6000), cache: 'no-store' });
      values.push(Date.now() - started);
    } catch {
      /* ignore single failure */
    }
    await sleep(120);
  }
  if (!values.length) return { ok: false };
  values.sort((a, b) => a - b);
  return { ok: true, min: values[0], median: values[Math.floor(values.length / 2)], samples: values };
}

module.exports = {
  NetworkSampler,
  fetchText,
  getPublicGeo,
  getTrace,
  pingTcp,
  pingMany,
  dnsCheck,
  downloadSpeed,
  latencyTo,
  dnsServers,
};
