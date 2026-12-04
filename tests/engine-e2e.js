'use strict';

/*
 * اختبار اتصال فعلي للمحرّكين بصلاحية مدير، باستخدام خوادم محلية مؤقتة.
 * التشغيل من PowerShell:
 *   Start-Process -FilePath node.exe -ArgumentList '"tests\engine-e2e.js"' -Verb RunAs -Wait
 * النتيجة تُطبع بصيغة ENGINE_E2E_RESULT وتُحفظ في مجلد مؤقت.
 * الخوادم والمفاتيح تُولَّد هنا وتُحذف في النهاية؛ لا تُستخدم أي بيانات شخصية.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const { Store } = require(path.join(root, 'src/main/store'));
const { Logger } = require(path.join(root, 'src/main/logger'));
const { ConnectionManager } = require(path.join(root, 'src/main/engine'));
const { run, isElevated, sleep } = require(path.join(root, 'src/main/util'));

const dir = path.join(os.tmpdir(), 'sitr-engine-e2e');
//نستخدم المحرّكات المدمجة نفسها التي يشحنها المثبّت، لا النسخ المثبّتة على الجهاز.
//SITR_ENGINE_ROOT يتيح اختبار نسخة الحزمة داخل release/win-unpacked/resources/engines.
const ENGINES = process.env.SITR_ENGINE_ROOT
  ? path.resolve(process.env.SITR_ENGINE_ROOT)
  : path.join(root, 'vendor', 'engines');
const WG = path.join(ENGINES, 'wireguard', 'wg.exe');
const WG_EXE = path.join(ENGINES, 'wireguard', 'wireguard.exe');
const OVPN = path.join(ENGINES, 'openvpn', 'openvpn.exe');
const TAPCTL = path.join(ENGINES, 'openvpn', 'tapctl.exe');
const TAP_INF = path.join(ENGINES, 'openvpn', 'tap', 'OemVista.inf');
const SERVER_TAP = 'SITR-TEST-TAP-SRV';
const CLIENT_TAP = 'SITR TAP';

const report = { startedAt: new Date().toISOString(), elevated: null, cleanup: [] };
const reportPath = path.join(dir, 'result.json');
const writeReport = () => {
  try {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  } catch (error) {
    process.stdout.write(`REPORT_WRITE_ERROR ${error.message}\n`);
  }
};
const safe = async (label, fn) => {
  try {
    return await fn();
  } catch (error) {
    report.cleanup.push(`${label}:error:${error.message}`);
    writeReport();
    return null;
  }
};

async function ping(host) {
  const result = await run('ping.exe', ['-n', '3', '-w', '1200', host], { timeout: 12000 });
  const text = `${result.stdout}\n${result.stderr}`;
  const match = /Average = (\d+)ms/.exec(text);
  return { ok: /Reply from/.test(text), averageMs: match ? Number(match[1]) : null };
}

function probeTcp(host, port, timeout = 3500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok, detail) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ ok, detail });
    };
    socket.setTimeout(timeout);
    socket.on('error', () => {});
    socket.once('connect', () => finish(true, 'connected'));
    socket.once('timeout', () => finish(false, 'timeout'));
    socket.once('error', (error) => finish(false, error.message));
  });
}

function tcpListener(port) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.end('ok');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve(server));
  });
}

async function waitForOutput(child, needle, timeout = 15000) {
  return new Promise((resolve) => {
    let buffer = '';
    const started = Date.now();
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setInterval(() => {
      if (buffer.includes(needle) || Date.now() - started > timeout || child.exitCode !== null) {
        clearInterval(timer);
        resolve({ ok: buffer.includes(needle), text: buffer.slice(-600) });
      }
    }, 300);
  });
}

function tapNames(listing) {
  return String(listing.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.split('\t')[1] || '')
    .map((name) => name.trim())
    .filter(Boolean);
}

async function ensureTapDriver() {
  if (!fs.existsSync(TAP_INF)) return { ok: false, error: `ملف المشغّل المدمج مفقود: ${TAP_INF}` };
  const result = await run('pnputil.exe', ['/add-driver', TAP_INF, '/install'], { timeout: 120000 });
  const output = (result.stdout || result.stderr || '').trim();
  //pnputil يعيد 259 (ERROR_NO_MORE_ITEMS) عندما يكون المشغّل مثبّتًا مسبقًا.
  return {
    ok: result.code === 0 || result.code === 259 || /added successfully|up-to-date/i.test(output),
    code: result.code,
    output: output.slice(-500),
  };
}

async function generateConfigs() {
  fs.mkdirSync(dir, { recursive: true });
  const serverKey = (await run(WG, ['genkey'])).stdout.trim();
  const clientKey = (await run(WG, ['genkey'])).stdout.trim();
  const serverPub = (await run(WG, ['pubkey'], { input: serverKey })).stdout.trim();
  const clientPub = (await run(WG, ['pubkey'], { input: clientKey })).stdout.trim();
  const wgServerConf = path.join(dir, 'wg-server.conf');
  const wgClientConf = path.join(dir, 'wg-client.conf');
  fs.writeFileSync(wgServerConf, [
    '[Interface]', `PrivateKey = ${serverKey}`, 'ListenPort = 51821', 'Address = 10.9.0.1/32', '',
    '[Peer]', `PublicKey = ${clientPub}`, 'AllowedIPs = 10.9.0.2/32', '',
  ].join('\n'), 'ascii');
  fs.writeFileSync(wgClientConf, [
    '[Interface]', `PrivateKey = ${clientKey}`, 'Address = 10.9.0.2/32', '',
    '[Peer]', `PublicKey = ${serverPub}`, 'Endpoint = 127.0.0.1:51821',
    'AllowedIPs = 10.9.0.1/32', 'PersistentKeepalive = 25', '',
  ].join('\n'), 'ascii');

  const staticKey = path.join(dir, 'static.key');
  await run(OVPN, ['--genkey', '--secret', staticKey]);
  const keyPath = staticKey.replace(/\\/g, '/');
  const ovServerConf = path.join(dir, 'ov-server.ovpn');
  const ovClientConf = path.join(dir, 'ov-client.ovpn');
  //المفتاح الثابت مخصّص للاختبار المحلي فقط؛ إعدادات المستخدم الحقيقية تستخدم TLS.
  fs.writeFileSync(ovServerConf, [
    'dev tun', `dev-node "${SERVER_TAP}"`, 'proto udp', 'local 127.0.0.1', 'port 1195',
    `secret ${keyPath} 0`, 'cipher AES-256-CBC',
    'ifconfig 10.8.0.1 10.8.0.2', 'verb 3', '',
  ].join('\n'), 'ascii');
  //لا نضع dev-node في إعداد العميل: مدير الاتصال يضيف محوّل سِتر تلقائيًا.
  fs.writeFileSync(ovClientConf, [
    'dev tun', 'proto udp', 'remote 127.0.0.1 1195',
    `secret ${keyPath} 1`, 'cipher AES-256-CBC',
    'ifconfig 10.8.0.2 10.8.0.1', 'verb 3', '',
  ].join('\n'), 'ascii');
  return { wgServerConf, wgClientConf, ovServerConf, ovClientConf };
}

(async () => {
  let engine;
  let serverProcess;
  let wgServerInstalled = false;
  let serverTapCreated = false;
  let wgListener;
  let ovListener;
  try {
    report.elevated = await isElevated();
    if (!report.elevated) throw new Error('العملية غير مرتفعة الصلاحية؛ شغّل الاختبار كمسؤول');
    report.engines = { wireguard: WG_EXE, openvpn: OVPN, tapctl: TAPCTL };

    //تنظيف أي أثر من محاولة سابقة توقفت قبل اكتمالها.
    const leftovers = await run(WG, ['show', 'interfaces'], { timeout: 10000 });
    for (const name of (leftovers.stdout || '').split(/\s+/).filter((n) => /^sitr-/.test(n))) {
      const removed = await run(WG_EXE, ['/uninstalltunnelservice', name], { timeout: 20000 });
      report.cleanup.push(`leftover-wg:${name}:${removed.code}`);
    }
    const oldServer = await run(WG_EXE, ['/uninstalltunnelservice', 'wg-server'], { timeout: 20000 });
    report.cleanup.push(`leftover-wg-server:${oldServer.code}`);
    for (const name of [SERVER_TAP, CLIENT_TAP]) {
      const oldTap = await run(TAPCTL, ['delete', name], { timeout: 20000 });
      report.cleanup.push(`leftover-tap:${name}:${oldTap.code}`);
    }
    await sleep(3000); //إلغاء التثبيت في WireGuard غير متزامن.

    report.tapDriver = await ensureTapDriver();
    await sleep(1500);
    if (!report.tapDriver.ok) {
      throw new Error(`تعذّر تثبيت مشغّل TAP المدمج: ${report.tapDriver.output}`);
    }

    const configs = await generateConfigs();
    const store = new Store(path.join(dir, 'state'));
    store.load();
    const logger = new Logger({ dir: path.join(dir, 'logs') });
    const sampler = { latest: { rx: 0, tx: 0, inBps: 0, outBps: 0, source: 'adapter' } };
    engine = new ConnectionManager({ store, logger, sampler });
    report.detected = await engine.detectEngines();
    report.sources = {
      wireguard: report.detected.wireguard?.source,
      openvpn: report.detected.openvpn?.source,
    };
    if (report.sources.wireguard !== 'bundled' || report.sources.openvpn !== 'bundled') {
      throw new Error(`لم يُستخدم المحرّك المدمج: ${JSON.stringify(report.sources)}`);
    }

    /* ---------------- WireGuard ---------------- */
    const installed = await run(WG_EXE, ['/installtunnelservice', configs.wgServerConf], { timeout: 30000 });
    if (installed.code !== 0) throw new Error(`فشل تثبيت خادم WireGuard: ${installed.stderr || installed.stdout}`);
    wgServerInstalled = true;
    const wgServer = store.addServer({
      name: 'خادم WireGuard محلي', protocol: 'wireguard', host: '127.0.0.1', port: 51821,
      configPath: configs.wgClientConf,
    });
    wgListener = await tcpListener(19521);
    const wgConnect = await engine.connect(wgServer.id);
    const wgPing = wgConnect.ok ? await ping('10.9.0.1') : null;
    const wgTcp = wgConnect.ok ? await probeTcp('10.9.0.1', 19521) : null;
    const wgShow = await run(WG, ['show', 'wg-server', 'latest-handshakes'], { timeout: 10000 });
    const wgTransfer = wgConnect.ok
      ? await run(WG, ['show', wgConnect.detail.tunnelName, 'transfer'], { timeout: 10000 })
      : null;
    const wgDisconnect = await engine.disconnect();
    await new Promise((resolve) => wgListener.close(resolve));
    report.wireguard = {
      connect: wgConnect, ping: wgPing, tcp: wgTcp,
      handshakeRaw: (wgShow.stdout || '').trim().slice(0, 200),
      transferRaw: (wgTransfer?.stdout || '').trim().slice(0, 200),
      disconnect: wgDisconnect, stateAfter: engine.state,
    };
    writeReport();
    const removed = await run(WG_EXE, ['/uninstalltunnelservice', 'wg-server'], { timeout: 20000 });
    report.cleanup.push(`wg-server-uninstall:${removed.code}`);
    wgServerInstalled = false;

    /* ---------------- OpenVPN ---------------- */
    const adapter = await run(TAPCTL, ['create', '--name', SERVER_TAP, '--hwid', 'root\\tap0901'], { timeout: 60000 });
    serverTapCreated = adapter.code === 0;
    report.openvpnAdapter = {
      ok: serverTapCreated,
      output: (adapter.stdout || adapter.stderr || '').trim().slice(0, 200),
    };
    if (!serverTapCreated) throw new Error('تعذّر إنشاء بطاقة TAP للخادم المحلي');
    serverProcess = spawn(
      OVPN,
      ['--config', configs.ovServerConf, '--windows-driver', 'tap-windows6', '--disable-dco', '--verb', '3'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const serverReady = await waitForOutput(serverProcess, 'UDPv4 link local');
    const ovServer = store.addServer({
      name: 'خادم OpenVPN محلي', protocol: 'openvpn', host: '127.0.0.1', port: 1195,
      configPath: configs.ovClientConf,
    });
    ovListener = await tcpListener(19522);
    const ovConnect = await engine.connect(ovServer.id);
    const adaptersDuring = await run(TAPCTL, ['list'], { timeout: 20000 });
    const ovPing = ovConnect.ok ? await ping('10.8.0.1') : null;
    const ovTcp = ovConnect.ok ? await probeTcp('10.8.0.1', 19522) : null;
    const ovDisconnect = await engine.disconnect();
    const adaptersAfter = await run(TAPCTL, ['list'], { timeout: 20000 });
    await new Promise((resolve) => ovListener.close(resolve));
    report.openvpn = {
      serverReady, connect: ovConnect, ping: ovPing, tcp: ovTcp,
      adaptersDuring: tapNames(adaptersDuring),
      adapterCleanup: !tapNames(adaptersAfter).some((name) => name.toLowerCase() === CLIENT_TAP.toLowerCase()),
      disconnect: ovDisconnect, stateAfter: engine.state,
    };
    writeReport();
  } catch (error) {
    report.fatal = error.stack || error.message;
  } finally {
    report.finishedAt = new Date().toISOString();
    writeReport();
    await safe('engine-disconnect-final', async () => {
      if (engine && engine.state !== 'disconnected') await engine.disconnect();
    });
    if (wgServerInstalled) {
      await safe('wg-server-uninstall-final', async () => {
        const removed = await run(WG_EXE, ['/uninstalltunnelservice', 'wg-server'], { timeout: 20000 });
        report.cleanup.push(`wg-server-uninstall-final:${removed.code}`);
      });
    }
    if (serverProcess && serverProcess.exitCode === null) {
      await safe('openvpn-server-kill', async () => {
        try { serverProcess.kill(); } catch {}
        if (serverProcess.pid) {
          await run('taskkill.exe', ['/pid', String(serverProcess.pid), '/t', '/f'], { timeout: 10000 });
        }
        report.cleanup.push('openvpn-server-killed');
      });
    }
    for (const name of [SERVER_TAP, CLIENT_TAP]) {
      await safe(`tap-delete:${name}`, async () => {
        const removed = await run(TAPCTL, ['delete', name], { timeout: 20000 });
        report.cleanup.push(`tap-delete:${name}:${removed.code}`);
      });
    }
    report.finishedAt = new Date().toISOString();
    writeReport();
    process.stdout.write(`ENGINE_E2E_RESULT ${JSON.stringify(report)}\n`);
    process.stdout.write(`REPORT_PATH ${reportPath}\n`);
    process.exit(0);
  }
})();
