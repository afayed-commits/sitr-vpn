/* اختبارات وحدة منفصلة عن Electron — تعمل بـ node فقط وبلا إنترنت. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (relative) => require(path.join(root, relative));

const util = load('src/main/util.js');
const { Store, DEFAULT_SETTINGS, SCHEMA_VERSION } = load('src/main/store.js');
const { Logger } = load('src/main/logger.js');
const { Services } = load('src/main/services.js');
const { hostMatches, SEED_BLOCKLIST } = load('src/main/engine/localproxy.js');
const { EventEmitter } = await import('node:events');

const results = [];
const pending = [];
let currentGroup = '';
function group(name) {
  currentGroup = name;
}
function test(name, fn) {
  const index = results.push({ group: currentGroup, name, ok: true }) - 1;
  pending.push(
    Promise.resolve()
      .then(fn)
      .catch((error) => {
        results[index] = { ...results[index], ok: false, error: error.message };
      })
  );
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sitr-unit-'));
const dir = (name) => {
  const target = path.join(tmpRoot, name);
  fs.mkdirSync(target, { recursive: true });
  return target;
};

group('util');
test('clamp يحصر القيم', () => {
  assert.equal(util.clamp(5, 0, 3), 3);
  assert.equal(util.clamp(-2, 0, 3), 0);
  assert.equal(util.clamp(2, 0, 3), 2);
});
test('formatBytes يستخدم وحدات ثنائية', () => {
  assert.equal(util.formatBytes(0), '0 B');
  assert.equal(util.formatBytes(1024), '1.0 KB');
  assert.equal(util.formatBytes(1024 * 1024 * 1.5), '1.5 MB');
});
test('uuid فريد', () => {
  const values = new Set(Array.from({ length: 50 }, () => util.uuid()));
  assert.equal(values.size, 50);
});
test('parseProxyUrl يقبل الصيغ الثلاث ويرفض البروتوكولات الأخرى', () => {
  assert.deepEqual(util.parseProxyUrl('127.0.0.1:8080').value.port, 8080);
  const auth = util.parseProxyUrl('socks5://user:p%40ss@proxy.local:1080');
  assert.equal(auth.ok, true);
  assert.equal(auth.value.username, 'user');
  assert.equal(auth.value.password, 'p@ss');
  assert.equal(auth.value.protocol, 'socks5');
  assert.equal(util.parseProxyUrl('ftp://host:21').ok, false);
  assert.equal(util.parseProxyUrl('').ok, false);
  assert.equal(util.parseProxyUrl('host:99999').ok, false);
});
test('parseCidr يتعامل مع الحدود', () => {
  assert.deepEqual(util.parseCidr('10.0.0.0/8'), { start: 0x0a000000, end: 0x0affffff, prefix: 8 });
  assert.equal(util.parseCidr('999.1.1.1'), null);
  assert.equal(util.parseCidr('10.0.0.0/33'), null);
});
test('subtractCidrsFromAll يستبعد النطاق ويعطي نطاقات صالحة', () => {
  const ranges = util.subtractCidrsFromAll(['10.0.0.0/8']);
  assert.ok(ranges.length >= 2);
  const ipToInt = (ip) => {
    const p = ip.split('.').map(Number);
    return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
  };
  for (const range of ranges) {
    const [base, prefixText] = range.split('/');
    const prefix = Number(prefixText);
    const start = ipToInt(base);
    const end = start + 2 ** (32 - prefix) - 1;
    assert.ok(end < 0x0a000000 || start > 0x0affffff, `range ${range} overlaps exclusion`);
  }
  assert.ok(ranges.some((range) => range.startsWith('11.')), 'should cover after the excluded block');
});
test('parseWireGuardConfig يتحقق من الحقول المطلوبة', () => {
  const bad = util.parseWireGuardConfig('[Interface]\nAddress = 10.0.0.2/32\n');
  assert.equal(bad.ok, false);
  const good = util.parseWireGuardConfig(
    '[Interface]\nPrivateKey = abc\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = def\nEndpoint = vpn.example:51820\nAllowedIPs = 0.0.0.0/0\n'
  );
  assert.equal(good.ok, true);
  assert.equal(good.value.host, 'vpn.example');
  assert.equal(good.value.port, 51820);
  assert.equal(good.value.peers, 1);
});
test('validateOpenVpnConfig يتحقق من client وremote', () => {
  assert.equal(util.validateOpenVpnConfig('remote vpn.example 1194').ok, false);
  const parsed = util.validateOpenVpnConfig('client\ndev tun\nproto udp\nremote vpn.example 1194\n');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.host, 'vpn.example');
  assert.equal(parsed.value.port, 1194);
  const staticKey = util.validateOpenVpnConfig('dev tun\nsecret key.txt 1\nremote 127.0.0.1 1194\nifconfig 10.8.0.2 10.8.0.1\n');
  assert.equal(staticKey.ok, true);
  assert.equal(staticKey.value.host, '127.0.0.1');
});
test('قارئ CSV يتعامل مع الحقول المقتبسة', () => {
  assert.deepEqual(util.parseCsvRow('a,"b,c","d""e"'), ['a', 'b,c', 'd"e']);
});
test('قائمة VPNGate تُقرأ وتُفك وتُنظّف من التوجيهات الخطرة', () => {
  const config = [
    'dev tun', 'proto udp', 'remote 203.0.113.4 1194', 'cipher AES-128-CBC', 'client', 'verb 3',
    'script-security 2', 'up /tmp/evil.sh', 'plugin /tmp/evil.dll', '<ca>', 'CERT', '</ca>',
    '<extra>', 'SECRET', '</extra>', '',
  ].join('\n');
  const row = [
    'public-vpn-1', '203.0.113.4', '100', '10', '20', 'Japan', 'JP', '1', '2', '3', '4',
    '2weeks', 'Operator', 'message', Buffer.from(config).toString('base64'),
  ].join(',');
  const list = util.parseVpnGateList(`*vpn_servers\n#HostName,IP,Score\n${row}\n`);
  assert.equal(list.ok, true);
  assert.equal(list.entries.length, 1);
  assert.equal(list.entries[0].hostName, 'public-vpn-1');
  assert.equal(list.entries[0].countryLong, 'Japan');
  assert.equal(list.entries[0].countryShort, 'JP');
  const decoded = util.decodeVpnGateConfig(list.entries[0].configBase64);
  assert.equal(decoded.ok, true);
  const cleaned = util.sanitizeOpenVpnConfig(decoded.value);
  assert.equal(cleaned.ok, true);
  assert.ok(cleaned.value.includes('client'));
  assert.ok(cleaned.value.includes('remote 203.0.113.4 1194'));
  assert.ok(cleaned.value.includes('<ca>'));
  assert.ok(!cleaned.value.includes('script-security'));
  assert.ok(!cleaned.value.includes('evil.sh'));
  assert.ok(!cleaned.value.includes('SECRET'));
  assert.equal(util.decodeVpnGateConfig('not-base64!').ok, false);
});

group('store');
test('الحالة الافتراضية تحتوي نفق الاختبار ولا تحتوي بيانات مزيفة', () => {
  const store = new Store(dir('default'));
  store.load();
  const state = store.get();
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.servers.length, 1);
  assert.equal(state.servers[0].id, 'local-test-tunnel');
  assert.equal(state.sessions.length, 0);
  assert.equal(state.counters.lifetimeIn, 0);
  assert.deepEqual(state.settings.enginePaths, DEFAULT_SETTINGS.enginePaths);
});
test('إضافة وتعديل وحذف الخادم مع حماية الخادم المدمج', () => {
  const store = new Store(dir('servers'));
  store.load();
  const added = store.addServer({ name: 'خادمي', host: 'proxy.test', port: 3128, protocol: 'proxy' });
  assert.equal(added.builtin, false);
  assert.equal(store.getServer(added.id).name, 'خادمي');
  assert.equal(store.updateServer(added.id, { port: 8080 }).port, 8080);
  assert.equal(store.updateServer('local-test-tunnel', { name: 'معدّل' }), null);
  assert.equal(store.getServer('local-test-tunnel').name, 'نفق الاختبار المحلي');
  assert.equal(store.removeServer('local-test-tunnel'), false);
  store.selectServer(added.id);
  assert.equal(store.removeServer(added.id), true);
  assert.equal(store.get().selectedServerId, 'local-test-tunnel');
});
test('الإعدادات ترفض المفاتيح المجهولة وتقصّ القوائم', () => {
  const store = new Store(dir('settings'));
  store.load();
  const settings = store.updateSettings({ accent: 'rose', unknownKey: 'x', blockedDomains: ['a', 'b', 'c'] });
  assert.equal(settings.accent, 'rose');
  assert.equal('unknownKey' in settings, false);
  assert.deepEqual(settings.blockedDomains, ['a', 'b', 'c']);
  store.updateSettings({ enginePaths: { openvpn: 'C:\\openvpn.exe' } });
  assert.equal(store.getSettings().enginePaths.openvpn, 'C:\\openvpn.exe');
  assert.ok(store.getSettings().enginePaths.wireguard !== undefined);
});
test('الجلسة اليومية والعدادات وتحديد السقف', () => {
  const store = new Store(dir('sessions'));
  store.load();
  const now = new Date().toISOString();
  for (let i = 0; i < 505; i += 1) {
    store.recordSession({
      id: `s-${i}`,
      startedAt: now,
      endedAt: now,
      seconds: 2,
      bytesIn: 100,
      bytesOut: 50,
      blocked: 1,
    });
  }
  assert.equal(store.get().sessions.length, 500);
  assert.equal(store.get().counters.sessions, 505);
  const day = new Date(now).toLocaleDateString('en-CA');
  assert.equal(store.get().daily[day].sessions, 505);
  assert.equal(store.get().daily[day].in, 50500);
  store.resetStatistics();
  assert.equal(store.get().counters.sessions, 0);
  assert.equal(Object.keys(store.get().daily).length, 0);
  assert.equal(store.get().servers.length, 1);
  store.addServer({ name: 'احتفاظ', host: 'x', port: 1, protocol: 'proxy' });
  store.resetAll();
  assert.equal(store.get().servers.length, 1);
  assert.equal(store.get().settings.accent, DEFAULT_SETTINGS.accent);
});
test('الحفظ والتحميل يحفظان البيانات ويصلحان الملف التالف', () => {
  const target = dir('persist');
  const store = new Store(target);
  store.load();
  store.updateSettings({ theme: 'light' });
  store.addServer({ name: 'بعد إعادة التشغيل', host: 'h', port: 1, protocol: 'proxy' });
  store.saveNow();
  const reopened = new Store(target);
  reopened.load();
  assert.equal(reopened.getSettings().theme, 'light');
  assert.equal(reopened.get().servers.length, 2);
  const broken = dir('broken');
  fs.writeFileSync(path.join(broken, 'sitr-state.json'), '{not json');
  const recovered = new Store(broken);
  recovered.load();
  assert.equal(recovered.get().servers.length, 1);
  assert.ok(fs.readdirSync(broken).some((name) => name.startsWith('sitr-state.json.corrupt-')));
});

group('secureStorage');
test('كلمات السر تُشفَّر عند الحفظ وتُفك عند الاستخدام ولا تظهر بنص عادي', async () => {
  const secure = load('src/main/secureStorage.js');
  // safeStorage مزيّف بتحويل عكسي بسيط على مستوى البايت (آمن لأي UTF-8).
  const fakeSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => {
      const buf = Buffer.from(text, 'utf8');
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= 0xa5;
      return buf;
    },
    decryptString: (buffer) => {
      const buf = Buffer.from(buffer);
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= 0xa5;
      return buf.toString('utf8');
    },
  };
  secure.configureSecureStorage({ safeStorage: fakeSafeStorage });
  assert.equal(secure.isEncryptionAvailable(), true);

  const secret = 'p@ss-w0rd-كلمة-سر-🔑';
  const encrypted = secure.encryptSecret(secret);
  assert.ok(encrypted.startsWith('enc:v1:'));
  assert.ok(!encrypted.includes(secret));
  assert.equal(secure.decryptSecret(encrypted), secret);

  // الفاضي يفضل فاضي
  assert.equal(secure.encryptSecret(''), '');
  assert.equal(secure.decryptSecret(''), '');

  // قيمة قديمة بلا بادئة تُعامَل كنص عادي (مسار الترحيل)
  assert.equal(secure.decryptSecret('legacy-plain'), 'legacy-plain');

  // فشل فك التشفير يرجع '' من غير ما يرمي
  secure.configureSecureStorage({
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: () => { throw new Error('nope'); },
      decryptString: () => { throw new Error('nope'); },
    },
  });
  assert.equal(secure.decryptSecret('enc:v1:AAAA'), '');
  secure.configureSecureStorage({ safeStorage: fakeSafeStorage });

  // التخزين: لا نص عادي في الملف، والتصدير نظيف، والتحديث بالقناع لا يفسد
  const target = dir('secure-store');
  const store = new Store(target);
  store.load();
  const added = store.addServer({
    name: 'خادم مشفر', host: 'proxy.test', port: 3128, protocol: 'proxy',
    username: 'user', password: secret,
  });
  store.saveNow();
  const written = fs.readFileSync(path.join(target, 'sitr-state.json'), 'utf8');
  assert.ok(!written.includes(secret), 'password must not appear in plaintext on disk');
  assert.ok(written.includes('enc:v1:'));
  assert.equal(secure.decryptSecret(store.getServer(added.id).password), secret);
  assert.ok(!JSON.stringify(store.exportData()).includes(secret));

  store.updateServer(added.id, { password: secure.PASSWORD_MASK });
  assert.equal(secure.decryptSecret(store.getServer(added.id).password), secret);
  store.updateServer(added.id, { password: 'new-pass' });
  assert.equal(secure.decryptSecret(store.getServer(added.id).password), 'new-pass');
  store.updateServer(added.id, { password: '' });
  assert.equal(store.getServer(added.id).password, '');

  // الترحيل: ملف قديم فيه نص عادي يتحول لمشفّر عند التحميل، ولا يتشفّر مرتين
  const legacyDir = dir('secure-migrate');
  fs.writeFileSync(
    path.join(legacyDir, 'sitr-state.json'),
    JSON.stringify({
      schemaVersion: 1,
      servers: [
        { id: 'legacy-1', name: 'قديم', host: 'h', port: 8080, protocol: 'proxy', username: 'u', password: 'legacy-plain', builtin: false },
      ],
    }),
    'utf8'
  );
  const migrated = new Store(legacyDir);
  migrated.load();
  const afterMigration = fs.readFileSync(path.join(legacyDir, 'sitr-state.json'), 'utf8');
  assert.ok(!afterMigration.includes('legacy-plain'));
  assert.equal(secure.decryptSecret(migrated.getServer('legacy-1').password), 'legacy-plain');
  const reopened = new Store(legacyDir);
  reopened.load();
  assert.equal(secure.decryptSecret(reopened.getServer('legacy-1').password), 'legacy-plain');
});

group('logger');
test('فلترة المستوى والبحث وترتيب الأحدث أولًا', () => {
  const logger = new Logger({ dir: dir('logs'), maxEntries: 50 });
  logger.debug('proxy', 'رسالة تصحيح');
  logger.info('engine', 'تم الاتصال');
  logger.warn('wifi', 'شبكة غير موثوقة SSID=TestNet');
  logger.error('engine', 'فشل الاتصال');
  assert.equal(logger.list({ level: 'error' }).length, 1);
  assert.equal(logger.list({ level: 'info' }).length, 3);
  assert.equal(logger.list({ search: 'testnet' })[0].scope, 'wifi');
  assert.equal(logger.list()[0].message, 'فشل الاتصال');
  logger.clear();
  assert.equal(logger.list().length, 0);
});
test('السجل المحدود يحتفظ بأحدث السجلات', () => {
  const logger = new Logger({ dir: dir('logs-cap'), maxEntries: 10 });
  for (let i = 0; i < 30; i += 1) logger.info('test', `سطر ${i}`);
  assert.equal(logger.entries.length, 10);
  assert.equal(logger.list({ limit: 3 })[0].message, 'سطر 29');
});

group('services');
function fakeServices(store, killswitch = {}, extras = {}) {
  return new Services({
    store,
    logger: new Logger({ dir: dir(`svc-${Math.random().toString(36).slice(2)}`) }),
    sampler: new EventEmitter(),
    engine: new EventEmitter(),
    wifi: new EventEmitter(),
    killswitch: {
      status: async () => ({ active: false, elevated: false }),
      enable: async () => ({ ok: true }),
      disable: async () => ({ ok: true }),
      ...killswitch,
    },
    app: { setLoginItemSettings() {} },
    notify() {},
    ...extras,
  });
}
test('updateSettings يُعيد الإعدادات مباشرة كما تتوقع الواجهة', async () => {
  const store = new Store(dir('svc-return'));
  store.load();
  const services = fakeServices(store);
  const settings = await services.updateSettings({ accent: 'rose' });
  assert.equal(settings.accent, 'rose');
  assert.equal('ok' in settings, false);
});
test('فشل تفعيل حماية التسريب يُعيد الإعداد ويُطلق خطأ', async () => {
  const store = new Store(dir('svc-fail'));
  store.load();
  const services = fakeServices(store, { enable: async () => ({ ok: false, error: 'صلاحيات غير كافية' }) });
  await assert.rejects(() => services.updateSettings({ killSwitch: true }), /صلاحيات غير كافية/);
  assert.equal(store.getSettings().killSwitch, false);
});
test('تحديث VPNGate يضيف الخوادم ويمنع التكرار دون إنترنت', async () => {
  const store = new Store(dir('svc-vpngate'));
  store.load();
  const config = [
    'client', 'dev tun', 'proto tcp', 'remote 198.51.100.7 443', '<ca>', 'CERT', '</ca>',
    'script-security 2', 'up /tmp/evil.sh', '',
  ].join('\n');
  const row = [
    'vpn-free-1', '198.51.100.7', '100', '10', '20', 'Japan', 'JP', '1', '2', '3', '4',
    '2weeks', 'Operator', '', Buffer.from(config).toString('base64'),
  ].join(',');
  const csv = `*vpn_servers\n#HostName,IP,Score,Ping,Speed,CountryLong,CountryShort,NumVpnSessions,Uptime,TotalUsers,TotalTraffic,LogType,Operator,Message,OpenVPN_ConfigData_Base64\n${row}\n`;
  const services = fakeServices(store, {}, { fetchText: async () => csv });

  const first = await services.refreshFreeServers({ limit: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.added, 1);
  const inserted = store.get().servers.find((server) => server.name === 'vpn-free-1');
  assert.ok(inserted);
  assert.equal(inserted.country, 'Japan');
  assert.equal(inserted.countryCode, 'JP');
  assert.equal(inserted.host, '198.51.100.7');
  assert.equal(inserted.port, 443);
  const saved = fs.readFileSync(inserted.configPath, 'utf8');
  assert.ok(saved.includes('client'));
  assert.ok(saved.includes('remote 198.51.100.7 443'));
  assert.ok(!saved.includes('script-security'));
  assert.ok(!saved.includes('/tmp/evil.sh'));

  const second = await services.refreshFreeServers({ limit: 1 });
  assert.equal(second.ok, true);
  assert.equal(second.added, 0);
  assert.equal(second.skipped, 1);
  assert.equal(store.get().servers.filter((server) => server.name === 'vpn-free-1').length, 1);
});

group('localproxy');
test('مطابقة النطاقات للحجب', () => {
  assert.equal(hostMatches('www.google-analytics.com', SEED_BLOCKLIST), true);
  assert.equal(hostMatches('GOOGLE-ANALYTICS.COM.', SEED_BLOCKLIST), true);
  assert.equal(hostMatches('example.com', SEED_BLOCKLIST), false);
  assert.equal(hostMatches('notgoogle-analytics.com', ['google-analytics.com']), false);
  assert.equal(hostMatches('anything', []), false);
});

await Promise.all(pending);
const failed = results.filter((item) => !item.ok);
for (const item of results) {
  const label = `${item.group} / ${item.name}`;
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'} ${label}${item.error ? ` — ${item.error}` : ''}\n`);
}
process.stdout.write(`\nUNIT_RESULT ${JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length })}\n`);
fs.rmSync(tmpRoot, { recursive: true, force: true });
process.exitCode = failed.length ? 1 : 0;
