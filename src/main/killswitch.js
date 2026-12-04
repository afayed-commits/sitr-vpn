'use strict';

const { run, isElevated } = require('./util');

const PREFIX = 'SitrVPN';

/**
 * Leak protection. Windows Firewall block rules always win, so a global
 * "block everything except the tunnel" rule cannot be expressed with netsh
 * (a driver/WFP callout is required, as the original app uses). What we can
 * enforce reliably, and do, is interface-scoped DNS leak protection: DNS is
 * blocked on every physical adapter while the tunnel owns resolution.
 */
class KillSwitch {
  constructor({ logger, sampler }) {
    this.logger = logger;
    this.sampler = sampler;
  }

  async status() {
    const elevated = await isElevated();
    const script = `Get-NetFirewallRule -DisplayName '${PREFIX}*' -ErrorAction SilentlyContinue | Select-Object DisplayName,Enabled,Direction,Action | ConvertTo-Json -Compress`;
    const result = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 15000,
    });
    let rules = [];
    if (result.code === 0 && result.stdout.trim()) {
      try {
        const parsed = JSON.parse(result.stdout);
        rules = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        rules = [];
      }
    }
    return {
      elevated,
      supported: elevated,
      active: rules.some((rule) => rule.Enabled !== false && rule.Enabled !== 0),
      rules: rules.map((rule) => rule.DisplayName),
      mode: 'dns-guard',
    };
  }

  physicalAdapters() {
    return (this.sampler?.adapters || [])
      .filter((adapter) => adapter.status === 'Up' && !/phantom|tap|wireguard|wintun|vpn/i.test(adapter.name))
      .map((adapter) => adapter.name);
  }

  async enable() {
    const elevated = await isElevated();
    if (!elevated) {
      return {
        ok: false,
        needsElevation: true,
        error: 'حماية التسريب على مستوى جدار الحماية تحتاج تشغيل التطبيق كمسؤول. حماية الوكيل (fail-closed) تعمل بدون صلاحيات.',
      };
    }
    const adapters = this.physicalAdapters();
    if (!adapters.length) {
      return { ok: false, error: 'لم يتم العثور على محوّل شبكة فعّال لحمايته' };
    }
    const commands = [];
    for (const adapter of adapters) {
      for (const protocol of ['UDP', 'TCP']) {
        const safe = adapter.replace(/'/g, "''");
        commands.push(
          `New-NetFirewallRule -DisplayName '${PREFIX}-DNS-${protocol}-${safe}' -Direction Outbound -Action Block -Protocol ${protocol} -RemotePort 53 -InterfaceAlias '${safe}' -Profile Any -ErrorAction Stop | Out-Null`
        );
      }
    }
    const script = `$ErrorActionPreference='Stop'; ${commands.join('; ')}; 'ok'`;
    const result = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 30000,
    });
    if (result.code !== 0 || !result.stdout.includes('ok')) {
      this.logger.error('killswitch', 'فشل تفعيل حماية التسريب', { stderr: result.stderr.trim() });
      return { ok: false, error: result.stderr.trim() || 'تعذّر إنشاء قواعد جدار الحماية' };
    }
    this.logger.info('killswitch', 'تم تفعيل حماية تسريب DNS', { adapters });
    return { ok: true, adapters };
  }

  async disable() {
    const elevated = await isElevated();
    if (!elevated) {
      return { ok: false, needsElevation: true, error: 'إزالة قواعد جدار الحماية تحتاج صلاحيات مدير' };
    }
    const result = await run(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Remove-NetFirewallRule -DisplayName '${PREFIX}*' -ErrorAction SilentlyContinue; 'ok'`,
      ],
      { timeout: 25000 }
    );
    if (result.code !== 0) {
      return { ok: false, error: result.stderr.trim() || 'تعذّر حذف القواعد' };
    }
    this.logger.info('killswitch', 'تم إيقاف حماية التسريب');
    return { ok: true };
  }
}

module.exports = { KillSwitch, PREFIX };
