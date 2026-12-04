/* صفحة السجلات */

import { icon } from '../icons.js';
import { h, escapeHtml, toast, debounce } from '../ui.js';
import { pageHeader, cardHead, emptyState } from '../parts.js';
import { num } from '../format.js';

const LEVELS = [
  ['debug', 'الكل'],
  ['info', 'معلومات'],
  ['warn', 'تحذير'],
  ['error', 'أخطاء'],
];

function timeOf(value) {
  try {
    return new Date(value).toLocaleTimeString('en-GB', { hour12: false });
  } catch {
    return '—';
  }
}

export default {
  id: 'logs',
  render(ctx) {
    const query = ctx.state.logQuery;
    const entries = ctx.state.logs || [];
    const element = h(`
      <div class="page stagger">
        ${pageHeader({
          eyebrow: 'التتبّع',
          title: 'السجلات',
          subtitle: 'سجل محلي بحجم محدود. لا يُرسل إلى أي خادم، ويمكنك تصديره أو حذفه في أي وقت.',
          actions: `
            <button class="btn btn--sm" data-action="refresh">${icon('refresh')}تحديث</button>
            <button class="btn btn--sm" data-action="export">${icon('download')}تصدير</button>
            <button class="btn btn--sm btn--danger" data-action="clear">${icon('trash')}مسح</button>
          `,
        })}

        <div class="card card--flat">
          <div class="filter-bar">
            <div class="search">
              ${icon('search')}
              <input class="input" data-search placeholder="ابحث في الرسائل أو النطاقات…" value="${escapeHtml(query.search || '')}" />
            </div>
            <div class="segmented" data-levels>
              ${LEVELS.map(
                ([value, label]) =>
                  `<button data-level-value="${value}" aria-pressed="${query.level === value}">${label}</button>`
              ).join('')}
            </div>
            <span class="chip">${icon('list')}${num(entries.length)} سطر</span>
          </div>
        </div>

        <div class="card">
          ${cardHead('سجل الأحداث', { iconName: 'terminal', sub: 'الأحدث أولًا • حتى 300 سطر معروض' })}
          <div class="logs-view" data-logs>
            ${
              entries.length
                ? entries
                    .map(
                      (entry) => `
              <div class="log-row" style="grid-template-columns:74px 58px 84px minmax(0,1fr)">
                <span class="log-row__time">${escapeHtml(timeOf(entry.at))}</span>
                <span class="log-level" data-level="${escapeHtml(entry.level)}">${escapeHtml(entry.level)}</span>
                <span class="log-row__scope">${escapeHtml(entry.scope || '—')}</span>
                <span class="log-row__msg">${escapeHtml(entry.message)}
                  ${entry.meta ? `<div class="mono tiny faint truncate" style="margin-top:2px">${escapeHtml(JSON.stringify(entry.meta))}</div>` : ''}
                </span>
              </div>`
                    )
                    .join('')
                : emptyState({
                    iconName: 'terminal',
                    title: 'لا سجلات مطابقة',
                    text: 'غيّر الفلتر أو نفّذ إجراءً لتظهر الأحداث هنا.',
                  })
            }
          </div>
        </div>
      </div>
    `);

    const reload = () => ctx.refreshLogs();

    element.querySelector('[data-action="refresh"]')?.addEventListener('click', async (event) => {
      event.currentTarget.disabled = true;
      await reload();
      event.currentTarget.disabled = false;
    });

    element.querySelector('[data-search]')?.addEventListener(
      'input',
      debounce((event) => {
        ctx.state.logQuery.search = event.target.value;
        reload();
      }, 320)
    );

    element.querySelectorAll('[data-level-value]').forEach((button) => {
      button.addEventListener('click', () => {
        ctx.state.logQuery.level = button.dataset.levelValue;
        element.querySelectorAll('[data-level-value]').forEach((item) =>
          item.setAttribute('aria-pressed', String(item.dataset.levelValue === ctx.state.logQuery.level))
        );
        reload();
      });
    });

    element.querySelector('[data-action="export"]')?.addEventListener('click', async () => {
      try {
        const result = await ctx.api('logs.export');
        if (result.ok) toast({ title: 'تم تصدير السجل', body: result.filePath, level: 'ok', timeout: 6000 });
      } catch (error) {
        toast({ title: 'تعذّر التصدير', body: error.message, level: 'error' });
      }
    });

    element.querySelector('[data-action="clear"]')?.addEventListener('click', async () => {
      const confirmed = await ctx.confirm({
        title: 'مسح السجلات',
        message: 'سيتم حذف السجل المعروض والملف المحلي. لا يمكن التراجع.',
        confirmText: 'مسح',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await ctx.api('logs.clear');
        ctx.state.logs = [];
        toast({ title: 'تم المسح', level: 'ok' });
        ctx.rerender();
      } catch (error) {
        toast({ title: 'تعذّر المسح', body: error.message, level: 'error' });
      }
    });

    return element;
  },
};
