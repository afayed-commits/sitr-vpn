/* صفحة الإعدادات */

import { icon } from '../icons.js';
import { h, escapeHtml, toast } from '../ui.js';
import { pageHeader, cardHead, switchRow, kvList } from '../parts.js';
import { num } from '../format.js';

const THEMES = [
  { value: 'light', label: 'فاتح', hint: 'ورقي هادئ', bg: '#f2efe8', bar: '#0d9488', card: '#ffffff' },
  { value: 'dark', label: 'داكن', hint: 'ليلي عميق', bg: '#0b1219', bar: '#2dd4bf', card: '#16222f' },
  { value: 'system', label: 'النظام', hint: 'تلقائي', bg: 'linear-gradient(90deg,#f2efe8 50%,#0b1219 50%)', bar: '#14b8a6', card: '#22303d' },
];

const ACCENTS = [
  ['teal', '#2dd4bf'],
  ['azure', '#38bdf8'],
  ['violet', '#a78bfa'],
  ['amber', '#f5b942'],
  ['rose', '#fb7185'],
];

function engineRow(name, engine) {
  const installed = Boolean(engine?.installed);
  const sourceLabel =
    engine?.source === 'bundled' ? 'مدمج' : engine?.source === 'custom' ? 'مخصّص' : engine?.source === 'system' ? 'نظام' : '';
  return `
    <div class="engine-row">
      <span class="security-item__icon" style="${installed ? 'color:var(--ok);background:color-mix(in srgb,var(--ok) 14%,transparent)' : ''}">${icon(installed ? 'check' : 'x')}</span>
      <div class="grow">
        <div class="engine-row__name">${escapeHtml(name)}</div>
        <div class="engine-row__path">${escapeHtml(engine?.path || 'غير موجود')}</div>
      </div>
      ${sourceLabel ? `<span class="chip chip--accent">${sourceLabel}</span>` : ''}
      <span class="chip ${installed ? 'chip--ok' : ''}">${installed ? 'متاح' : 'غير متاح'}</span>
      ${installed && engine?.elevated === false ? '<span class="chip chip--warn">يحتاج مسؤول</span>' : ''}
    </div>`;
}

export default {
  id: 'settings',
  render(ctx) {
    const snapshot = ctx.state.snapshot;
    const settings = snapshot.settings || {};
    const app = snapshot.app || {};
    const engines = snapshot.engines || {};

    const element = h(`
      <div class="page stagger">
        ${pageHeader({
          eyebrow: 'التفضيلات',
          title: 'الإعدادات',
          subtitle: 'المظهر، بدء التشغيل، محرّكات الاتصال، والبيانات — كلها محلية بالكامل.',
        })}

        <div class="grid grid-2">
          <div class="card">
            ${cardHead('المظهر', { iconName: 'sun', sub: 'السمة واللون الأساسي' })}
            <div class="theme-cards">
              ${THEMES.map(
                (theme) => `
                <button class="theme-card" data-theme-choice="${theme.value}" aria-pressed="${(settings.theme || 'system') === theme.value}">
                  <div class="theme-card__preview" style="background:${theme.bg}">
                    <i style="inset:8px 8px auto auto;width:42%;height:6px;background:${theme.bar}"></i>
                    <i style="inset:20px 8px auto auto;width:66%;height:16px;background:${theme.card}"></i>
                    <i style="inset:42px 8px auto auto;width:48%;height:6px;background:${theme.card}"></i>
                  </div>
                  <span class="theme-card__label">${theme.label}</span>
                  <span class="theme-card__hint">${theme.hint}</span>
                </button>`
              ).join('')}
            </div>
            <div class="field" style="margin-top:16px">
              <label>لون التمييز</label>
              <div class="accent-row">
                ${ACCENTS.map(
                  ([value, color]) => `
                  <button class="accent-dot" data-accent-choice="${value}" aria-pressed="${(settings.accent || 'teal') === value}" title="${value}">
                    <span style="background:${color}"></span>
                  </button>`
                ).join('')}
              </div>
            </div>
            <div style="margin-top:12px">
              ${switchRow({
                key: 'reduceMotion',
                title: 'تقليل الحركة',
                desc: 'إيقاف الحركات والانتقالات لتجربة أهدأ.',
                checked: Boolean(settings.reduceMotion),
              })}
            </div>
          </div>

          <div class="card">
            ${cardHead('بدء التشغيل والنافذة', { iconName: 'power', sub: 'سلوك التطبيق على هذا الجهاز' })}
            <div>
              ${switchRow({
                key: 'launchAtStartup',
                title: 'التشغيل مع Windows',
                desc: 'يفتح سِتر تلقائيًا عند تسجيل الدخول.',
                checked: Boolean(settings.launchAtStartup),
              })}
              ${switchRow({
                key: 'startMinimized',
                title: 'البدء مصغّرًا',
                desc: 'يفتح التطبيق في شريط المهام دون إظهار النافذة.',
                checked: Boolean(settings.startMinimized),
              })}
              ${switchRow({
                key: 'closeToTray',
                title: 'الإغلاق إلى شريط النظام',
                desc: 'يبقى سِتر يعمل في الخلفية عند إغلاق النافذة.',
                checked: Boolean(settings.closeToTray),
              })}
              ${switchRow({
                key: 'autoConnect',
                title: 'الاتصال عند بدء التشغيل',
                desc: 'يبدأ النفق تلقائيًا مع تشغيل التطبيق.',
                checked: Boolean(settings.autoConnect),
              })}
              ${switchRow({
                key: 'autoReconnect',
                title: 'إعادة الاتصال التلقائية',
                desc: 'محاولة استعادة النفق عند انقطاعه.',
                checked: Boolean(settings.autoReconnect),
              })}
              ${switchRow({
                key: 'notifications',
                title: 'إشعارات النظام',
                desc: 'إشعارات الاتصال والقطع والأخطاء.',
                checked: Boolean(settings.notifications),
              })}
            </div>
            <div class="field" style="margin-top:14px">
              <label>فاصل قياس زمن استجابة الخوادم</label>
              <select class="select" data-setting-select="pingInterval">
                ${[30, 60, 120, 300]
                  .map(
                    (value) =>
                      `<option value="${value}" ${Number(settings.pingInterval) === value ? 'selected' : ''}>كل ${num(value)} ثانية</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>
        </div>

        <div class="card">
          ${cardHead('محرّكات الاتصال', {
            iconName: 'cpu',
            sub: 'WireGuard وOpenVPN مدمجان، مع إمكانية تجاوزهما بمسار نظامي',
            actions: `<button class="btn btn--sm btn--ghost" data-action="detect">${icon('refresh')}إعادة الكشف</button>`,
          })}
          <div>
            ${engineRow('WireGuard', engines.wireguard)}
            ${engineRow('OpenVPN', engines.openvpn)}
          </div>
          <div class="form-grid" style="margin-top:14px">
            <div class="field">
              <label>مسار wireguard.exe (اختياري — يتجاوز المدمج)</label>
              <input class="input ltr" data-engine-path="wireguard" value="${escapeHtml(settings.enginePaths?.wireguard || '')}" placeholder="اتركه فارغًا لاستخدام النسخة المدمجة" />
            </div>
            <div class="field">
              <label>مسار openvpn.exe (اختياري — يتجاوز المدمج)</label>
              <input class="input ltr" data-engine-path="openvpn" value="${escapeHtml(settings.enginePaths?.openvpn || '')}" placeholder="اتركه فارغًا لاستخدام النسخة المدمجة" />
            </div>
          </div>
          <div class="row" style="margin-top:12px;gap:8px">
            <button class="btn btn--sm btn--soft" data-action="save-engines">${icon('save')}حفظ المسارات</button>
            <span class="tiny faint">${app.elevated ? 'التطبيق يعمل بصلاحيات مدير.' : 'التطبيق يعمل بدون صلاحيات مدير — محرّكات النفق تحتاج ترقية.'}</span>
          </div>
          <div class="inline-note" style="margin-top:12px">${icon('info')}<span>يشمل المثبّت محرّكي WireGuard 1.1.1 وOpenVPN 2.6.19 مع مشغّل tap-windows6، فلا حاجة لتثبيتهما يدويًا. يبقى إنشاء النفق بحاجة إلى صلاحيات مدير. راجع <span class="mono">resources/engines/THIRD-PARTY-NOTICES.md</span> للتراخيص وعرض المصدر.</span></div>
        </div>

        <div class="grid grid-2">
          <div class="card">
            ${cardHead('البيانات', { iconName: 'database', sub: 'نسخ احتياطي وإعادة ضبط' })}
            <div class="stack">
              <div class="row-between">
                <div>
                  <div class="bold small">نسخة احتياطية كاملة</div>
                  <div class="tiny muted">إعدادات، خوادم، جلسات وإحصاءات في ملف JSON.</div>
                </div>
                <button class="btn btn--sm" data-action="export-data">${icon('download')}تصدير</button>
              </div>
              <hr />
              <div class="row-between">
                <div>
                  <div class="bold small">إعادة ضبط الإحصاءات</div>
                  <div class="tiny muted">حذف الجلسات والأرقام مع الإبقاء على الخوادم والإعدادات.</div>
                </div>
                <button class="btn btn--sm" data-action="reset-stats">${icon('rotate')}إعادة ضبط</button>
              </div>
              <hr />
              <div class="row-between">
                <div>
                  <div class="bold small">حذف كل البيانات</div>
                  <div class="tiny muted">يعيد التطبيق لحالته الأولى بما في ذلك الخوادم المضافة.</div>
                </div>
                <button class="btn btn--sm btn--danger" data-action="reset-all">${icon('trash')}حذف الكل</button>
              </div>
              <hr />
              <div class="row-between">
                <div>
                  <div class="bold small">مجلد البيانات</div>
                  <div class="tiny muted mono truncate" style="max-width:320px">${escapeHtml(app.dataDir || '')}</div>
                </div>
                <button class="btn btn--sm" data-action="open-folder">${icon('folder')}فتح</button>
              </div>
            </div>
          </div>

          <div class="card">
            ${cardHead('حول سِتر', { iconName: 'sparkles', sub: 'معلومات البناء' })}
            <div class="about-card">
              <img src="assets/logo.svg" alt="" />
              <div>
                <h3 style="font-size:1.15rem">سِتر</h3>
                <p class="tiny muted">عميل VPN عربي مستقل، يعمل محليًا بلا حساب أو خادم وسيط.</p>
              </div>
            </div>
            <dl class="kv" style="margin-top:16px">
              <dt>الإصدار</dt><dd class="num">${escapeHtml(app.version || '1.0.0')}</dd>
              <dt>Electron</dt><dd class="num">${escapeHtml(app.electron || '—')}</dd>
              <dt>Node</dt><dd class="num">${escapeHtml(app.node || '—')}</dd>
              <dt>النظام</dt><dd>${escapeHtml(app.platform === 'win32' ? 'Windows' : app.platform || '—')} • ${escapeHtml(app.arch || '—')}</dd>
              <dt>الصلاحيات</dt><dd>${app.elevated ? 'مسؤول' : 'مستخدم عادي'}</dd>
              <dt>الوضع</dt><dd>${app.packaged ? 'نسخة مثبّتة' : 'تشغيل من المصدر'}</dd>
            </dl>
            <div class="inline-note" style="margin-top:14px">${icon('fingerprint')}<span>هذا التطبيق مستقل تمامًا ولا يعتمد على Avira أو أي برنامج آخر. لا تُستخدم مفاتيح أو شهادات أو بيانات من أي تطبيق طرف ثالث.</span></div>
          </div>
        </div>
      </div>
    `);

    element.querySelectorAll('[data-setting]').forEach((input) => {
      input.addEventListener('change', async () => {
        const key = input.dataset.setting;
        const value = input.checked;
        input.disabled = true;
        const ok = await ctx.updateSetting(key, value);
        if (!ok) input.checked = !value;
        input.disabled = false;
      });
    });

    element.querySelectorAll('[data-theme-choice]').forEach((button) => {
      button.addEventListener('click', async () => {
        await ctx.updateSetting('theme', button.dataset.themeChoice);
        ctx.rerender();
      });
    });

    element.querySelectorAll('[data-accent-choice]').forEach((button) => {
      button.addEventListener('click', async () => {
        await ctx.updateSetting('accent', button.dataset.accentChoice);
        ctx.rerender();
      });
    });

    element.querySelector('[data-setting-select="pingInterval"]')?.addEventListener('change', async (event) => {
      await ctx.updateSetting('pingInterval', Number(event.target.value));
    });

    element.querySelector('[data-action="detect"]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const enginesNow = await ctx.api('engine.detect');
        ctx.state.snapshot.engines = enginesNow;
        toast({ title: 'تم الكشف', body: 'حُدّثت حالة المحرّكات', level: 'ok' });
        ctx.rerender();
      } catch (error) {
        toast({ title: 'تعذّر الكشف', body: error.message, level: 'error' });
      } finally {
        button.disabled = false;
      }
    });

    element.querySelector('[data-action="save-engines"]')?.addEventListener('click', async () => {
      const paths = {};
      element.querySelectorAll('[data-engine-path]').forEach((input) => {
        paths[input.dataset.enginePath] = input.value.trim();
      });
      try {
        await ctx.updateSetting('enginePaths', paths);
        const enginesNow = await ctx.api('engine.detect');
        ctx.state.snapshot.engines = enginesNow;
        toast({ title: 'تم حفظ المسارات', level: 'ok' });
        ctx.rerender();
      } catch (error) {
        toast({ title: 'تعذّر الحفظ', body: error.message, level: 'error' });
      }
    });

    element.querySelector('[data-action="export-data"]')?.addEventListener('click', async () => {
      try {
        const result = await ctx.api('data.export');
        if (result.ok) toast({ title: 'تم التصدير', body: result.filePath, level: 'ok', timeout: 6000 });
      } catch (error) {
        toast({ title: 'تعذّر التصدير', body: error.message, level: 'error' });
      }
    });

    element.querySelector('[data-action="reset-stats"]')?.addEventListener('click', async () => {
      const confirmed = await ctx.confirm({
        title: 'إعادة ضبط الإحصاءات',
        message: 'سيتم حذف كل الجلسات والأرقام اليومية. لن تُحذف الخوادم أو الإعدادات.',
        confirmText: 'إعادة الضبط',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await ctx.api('data.reset', { scope: 'stats' });
        const snapshotNow = await ctx.api('state.snapshot');
        ctx.state.snapshot = snapshotNow;
        toast({ title: 'تمت إعادة الضبط', level: 'ok' });
        ctx.rerender();
      } catch (error) {
        toast({ title: 'تعذّرت إعادة الضبط', body: error.message, level: 'error' });
      }
    });

    element.querySelector('[data-action="reset-all"]')?.addEventListener('click', async () => {
      const confirmed = await ctx.confirm({
        title: 'حذف كل البيانات',
        message: 'سيُعاد التطبيق إلى حالته الأولى: ستُحذف الخوادم المضافة والإعدادات والجلسات. لا يمكن التراجع.',
        confirmText: 'حذف الكل',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await ctx.api('data.reset', { scope: 'all' });
        location.reload();
      } catch (error) {
        toast({ title: 'تعذّر الحذف', body: error.message, level: 'error' });
      }
    });

    element.querySelector('[data-action="open-folder"]')?.addEventListener('click', async () => {
      try {
        await ctx.api('shell.openPath', { path: app.dataDir });
      } catch (error) {
        toast({ title: 'تعذّر فتح المجلد', body: error.message, level: 'error' });
      }
    });

    return element;
  },
};
