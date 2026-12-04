'use strict';

const { run } = require('../util');

const REG_PATH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

const REFRESH_SCRIPT = `
$signature = @'
using System;
using System.Runtime.InteropServices;
public static class SitrWinInet {
  [DllImport("wininet.dll", SetLastError = true)]
  public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
}
'@
try { Add-Type -TypeDefinition $signature -ErrorAction SilentlyContinue } catch {}
[SitrWinInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null
[SitrWinInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null
`;

async function readProxySettings() {
  const script = `
$p='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
$i=Get-ItemProperty -Path $p
[pscustomobject]@{
  enable=[int]$i.ProxyEnable
  server=[string]$i.ProxyServer
  override=[string]$i.ProxyOverride
  autoConfig=[string]$i.AutoConfigURL
} | ConvertTo-Json -Compress
`;
  const result = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 10000,
  });
  if (result.code !== 0 || !result.stdout.trim()) {
    return { enable: 0, server: '', override: '', autoConfig: '' };
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { enable: 0, server: '', override: '', autoConfig: '' };
  }
}

async function applyProxy(port, bypass = '<local>;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.2*;172.30.*;172.31.*;192.168.*') {
  const server = `127.0.0.1:${port}`;
  const commands = [
    ['add', REG_PATH, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f'],
    ['add', REG_PATH, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', server, '/f'],
    ['add', REG_PATH, '/v', 'ProxyOverride', '/t', 'REG_SZ', '/d', bypass, '/f'],
  ];
  for (const args of commands) {
    const result = await run('reg.exe', args, { timeout: 8000 });
    if (result.code !== 0) {
      return { ok: false, error: result.stderr.trim() || 'تعذّر تعديل إعدادات الوكيل' };
    }
  }
  await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', REFRESH_SCRIPT], {
    timeout: 15000,
  });
  const check = await readProxySettings();
  return { ok: check.enable === 1 && check.server === server, value: check };
}

async function restoreProxy(backup) {
  if (!backup) return { ok: false, error: 'لا توجد نسخة احتياطية لاستعادة إعدادات الوكيل' };
  const enable = Number(backup.enable) ? 1 : 0;
  await run('reg.exe', ['add', REG_PATH, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', String(enable), '/f']);
  if (backup.server) {
    await run('reg.exe', ['add', REG_PATH, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', String(backup.server), '/f']);
  } else {
    await run('reg.exe', ['delete', REG_PATH, '/v', 'ProxyServer', '/f']);
  }
  if (backup.override) {
    await run('reg.exe', ['add', REG_PATH, '/v', 'ProxyOverride', '/t', 'REG_SZ', '/d', String(backup.override), '/f']);
  } else {
    await run('reg.exe', ['delete', REG_PATH, '/v', 'ProxyOverride', '/f']);
  }
  if (backup.autoConfig) {
    await run('reg.exe', ['add', REG_PATH, '/v', 'AutoConfigURL', '/t', 'REG_SZ', '/d', String(backup.autoConfig), '/f']);
  } else {
    await run('reg.exe', ['delete', REG_PATH, '/v', 'AutoConfigURL', '/f']);
  }
  await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', REFRESH_SCRIPT], {
    timeout: 15000,
  });
  const check = await readProxySettings();
  return { ok: Number(check.enable) === enable, value: check };
}

module.exports = { readProxySettings, applyProxy, restoreProxy, REG_PATH };
