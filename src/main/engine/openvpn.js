'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { run, isElevated, fileExists, sleep } = require('../util');
const { resolveEngine, SOURCE } = require('./paths');

const TAP_ADAPTER_NAME = 'SITR TAP';
const TAP_HWID = 'root\\tap0901';

const CANDIDATES = [
  'C:\\Program Files\\OpenVPN\\bin\\openvpn.exe',
  'C:\\Program Files (x86)\\OpenVPN\\bin\\openvpn.exe',
  'C:\\Program Files\\OpenVPN\\openvpn.exe',
  'C:\\Program Files\\OpenVPN Connect\\resources\\openvpn.exe',
];

async function locate(settings) {
  return resolveEngine({
    kind: 'openvpn',
    exeName: 'openvpn.exe',
    explicit: settings?.enginePaths?.openvpn,
    systemCandidates: CANDIDATES,
    pathNames: ['openvpn.exe', 'openvpn'],
  });
}

/** يقرأ محوّلات TUN/TAP المسجّلة عبر tapctl: كل سطر "GUID<TAB>الاسم". */
async function listTapAdapters(tapctl) {
  const result = await run(tapctl, ['list'], { timeout: 20000 });
  const rows = result.stdout
    .split(/\r?\n/)
    .map((line) => {
      const [guid, ...rest] = line.split('\t');
      return { guid: String(guid || '').trim(), name: rest.join('\t').trim() };
    })
    .filter((row) => row.name);
  return { code: result.code, rows, stderr: result.stderr || '' };
}

class OpenVpnDriver {
  constructor({ logger, store }) {
    this.logger = logger;
    this.store = store;
    this.child = null;
    this.exe = null;
    this.source = '';
    this.connected = false;
    this.lastError = '';
    this.listeners = new Set();
  }

  onLine(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emitLine(line) {
    for (const listener of this.listeners) {
      try {
        listener(line);
      } catch {
        /* ignore */
      }
    }
  }

  async detect() {
    const found = await locate(this.store?.getSettings?.() || {});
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

  /**
   * يضمن وجود محوّل TAP مخصّص لسِتر. يُثبَّت مشغّل tap-windows6 المدمج عند
   * الحاجة فقط، ثم يُنشأ المحوّل مرة واحدة ويُعاد استخدامه. لا يحتاج المستخدم
   * إلى تثبيت OpenVPN أو TAP يدويًا.
   */
  async ensureTapAdapter() {
    const tapctl = path.join(path.dirname(this.exe || ''), 'tapctl.exe');
    if (!fileExists(tapctl)) {
      return { ok: false, error: 'أداة tapctl.exe المدمجة مفقودة. أعد تثبيت سِتر.' };
    }
    const adapterExists = async () => {
      const listing = await listTapAdapters(tapctl);
      return listing.rows.some((row) => row.name.toLowerCase() === TAP_ADAPTER_NAME.toLowerCase());
    };
    if (await adapterExists()) return { ok: true, adapter: TAP_ADAPTER_NAME, created: false };

    const create = () =>
      run(tapctl, ['create', '--name', TAP_ADAPTER_NAME, '--hwid', TAP_HWID], { timeout: 60000 });
    const tryCreate = async () => {
      const result = await create();
      if (result.code === 0 || (await adapterExists())) return { ok: true };
      return { ok: false, result };
    };

    let attempt = await tryCreate();
    if (attempt.ok) return { ok: true, adapter: TAP_ADAPTER_NAME, created: true };

    //المشغّل غير موجود في مخزن المشغّلات؛ يُثبَّت من الملفات المدمجة مرة واحدة.
    const inf = path.join(path.dirname(this.exe || ''), 'tap', 'OemVista.inf');
    if (!fileExists(inf)) {
      return {
        ok: false,
        error: `تعذّر إنشاء محوّل TAP، وملف المشغّل المدمج غير موجود: ${inf}`,
      };
    }
    this.logger.info('openvpn', 'تثبيت مشغّل TAP المدمج لأول مرة');
    const pnp = await run('pnputil.exe', ['/add-driver', inf, '/install'], { timeout: 120000 });
    this.logger.info('openvpn', 'نتيجة تثبيت مشغّل TAP', {
      code: pnp.code,
      output: (pnp.stdout || pnp.stderr || '').trim().slice(-400),
    });

    //قد يتأخر ظهور المشغّل في المخزن بضع ثوانٍ بعد pnputil، لذلك نعيد المحاولة.
    for (let i = 0; i < 4; i += 1) {
      await sleep(1200);
      attempt = await tryCreate();
      if (attempt.ok) return { ok: true, adapter: TAP_ADAPTER_NAME, created: true };
    }
    const detail = [attempt.result?.stderr, attempt.result?.stdout, pnp.stderr, pnp.stdout]
      .map((part) => String(part || '').trim())
      .filter(Boolean)
      .join(' ')
      .slice(-500);
    return {
      ok: false,
      error:
        'تعذّر تجهيز محوّل TAP المدمج. تأكّد من تشغيل سِتر كمسؤول، وقد يلزم إعادة تشغيل Windows مرة واحدة بعد تثبيت المشغّل.' +
        (detail ? ` التفاصيل: ${detail}` : ''),
    };
  }

  /** يحذف محوّل سِتر بعد الفصل حتى لا يبقى أثر شبكي في الجهاز. */
  async removeTapAdapter() {
    if (this.source !== SOURCE.BUNDLED || !this.exe) return { ok: true };
    const tapctl = path.join(path.dirname(this.exe), 'tapctl.exe');
    if (!fileExists(tapctl)) return { ok: false };
    for (let i = 0; i < 6; i += 1) {
      const result = await run(tapctl, ['delete', TAP_ADAPTER_NAME], { timeout: 20000 });
      if (result.code === 0) return { ok: true };
      const listing = await listTapAdapters(tapctl);
      if (!listing.rows.some((row) => row.name.toLowerCase() === TAP_ADAPTER_NAME.toLowerCase())) {
        return { ok: true };
      }
      await sleep(800);
    }
    this.logger.warn('openvpn', 'تعذّر حذف محوّل TAP بعد الفصل', { adapter: TAP_ADAPTER_NAME });
    return { ok: false };
  }

  async connect(server) {
    if (this.child) return { ok: false, error: 'يوجد اتصال OpenVPN قائم بالفعل' };
    const found = await locate(this.store?.getSettings?.() || {});
    if (!found) {
      return { ok: false, error: 'لم يُعثر على محرّك OpenVPN المدمج أو المثبّت. حدّد مسار openvpn.exe في الإعدادات.' };
    }
    const exe = found.path;
    this.exe = exe;
    this.source = found.source;
    if (!server.configPath || !fs.existsSync(server.configPath)) {
      return { ok: false, error: 'ملف إعداد OpenVPN غير موجود. أعد استيراد الخادم.' };
    }
    if (!(await isElevated())) {
      return {
        ok: false,
        error: 'إنشاء نفق OpenVPN يضيف مسارات ومحوّل شبكة ويحتاج صلاحيات مدير. أعد تشغيل سِتر كمسؤول.',
        needsElevation: true,
      };
    }
    const args = ['--config', server.configPath, '--verb', '3', '--auth-nocache'];
    if (this.source === SOURCE.BUNDLED) {
      const adapter = await this.ensureTapAdapter();
      if (!adapter.ok) return adapter;
      //OpenVPN 2.6 يقبل --windows-driver؛ نستخدم مشغّل tap-windows6 المدمج
      //ونمرّر dev-node بعد --config حتى يتجاوز أي dev-node داخل الملف.
      args.push(
        '--windows-driver', 'tap-windows6',
        '--disable-dco',
        '--dev-node', adapter.adapter
      );
    }
    this.logger.info('openvpn', 'بدء عملية OpenVPN', {
      config: server.configPath,
      source: this.source,
      driver: this.source === SOURCE.BUNDLED ? 'tap-windows6' : 'auto',
      adapter: this.source === SOURCE.BUNDLED ? TAP_ADAPTER_NAME : undefined,
    });
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      await this.removeTapAdapter();
      return { ok: false, error: `تعذّر تشغيل openvpn.exe: ${error.message}` };
    }
    this.child = child;
    this.connected = false;
    this.lastError = '';
    let spawnError = null;
    const fail = async (error) => {
      await this.disconnect();
      return { ok: false, error };
    };
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        this.emitLine(trimmed);
        this.logger.debug('openvpn', trimmed);
        if (/Initialization Sequence Completed/i.test(trimmed)) this.connected = true;
        if (/FATAL|ERROR:|Cannot open|Options error/i.test(trimmed)) this.lastError = trimmed;
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('error', (error) => {
      spawnError = error;
      this.lastError = `تعذّر تشغيل openvpn.exe: ${error.message}`;
      this.emitLine(this.lastError);
    });
    child.on('exit', (code) => {
      this.connected = false;
      this.emitLine(`[exit ${code}]`);
    });
    const started = Date.now();
    while (Date.now() - started < 30000) {
      if (this.connected) return { ok: true, detail: { engine: 'openvpn', source: this.source } };
      if (spawnError) return fail(this.lastError || `تعذّر تشغيل openvpn.exe: ${spawnError.message}`);
      if (child.exitCode !== null) {
        return fail(this.lastError || `انتهت عملية OpenVPN برمز ${child.exitCode}`);
      }
      await sleep(400);
    }
    return fail(this.lastError || 'انتهت المهلة قبل اكتمال تهيئة OpenVPN');
  }

  async disconnect() {
    const bundled = this.source === SOURCE.BUNDLED;
    if (!this.child) {
      return bundled ? this.removeTapAdapter() : { ok: true };
    }
    const child = this.child;
    this.child = null;
    this.connected = false;
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    await sleep(600);
    if (child.exitCode === null && child.pid) {
      await run('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { timeout: 8000 });
    }
    await sleep(400);
    if (bundled) await this.removeTapAdapter();
    return { ok: true };
  }
}

module.exports = { OpenVpnDriver };
