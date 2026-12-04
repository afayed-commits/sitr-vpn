/* صفحة الإحصاءات */

import { icon } from '../icons.js';
import { areaChart, barsChart, donut } from '../charts.js';
import { h, escapeHtml, toast } from '../ui.js';
import { pageHeader, cardHead, emptyState, protocolBadge } from '../parts.js';
import { num, bytesText, duration, durationText, dateShort, dateTime, weekday } from '../format.js';

const view = { period: 30, cache: {} };
const GB = 1024 ** 3;
const COLORS = ['var(--accent)', 'var(--violet)', 'var(--info)', 'var(--warn)', 'var(--ok)', 'var(--err)'];

async function load(ctx, period) {
  view.period = period;
  if (!view.cache[period]) {
    try {
      view.cache[period] = await ctx.api('stats.summary', { period });
    } catch (error) {
      toast({ title: 'تعذّر تحميل الإحصاءات', body: error.message, level: 'error' });
      return;
    }
  }
  ctx.rerender();
}

export default {
  id: 'stats',
  render(ctx) {
    const snapshot = ctx.state.snapshot;
    const data = view.cache[view.period] || (view.period === 30 ? snapshot.stats : null);
    const element = h(`
      <div class="page stagger">
        ${pageHeader({
          eyebrow: 'القياس',
          title: 'الإحصاءات',
          subtitle: 'كل الأرقام محسوبة من جلساتك الحقيقية على هذا الجهاز — لا بيانات تجريبية.',
          actions: `
            <div class="segmented" data-period>
              ${[7, 30, 90]
                .map(
                  (value) =>
                    `<button data-period-value="${value}" aria-pressed="${view.period === value}">${num(value)} يوم</button>`
                )
                .join('')}
            </div>
            <button class="btn btn--sm" data-action="export">${icon('download')}تصدير CSV</button>
          `,
        })}
        <div data-body></div>
      </div>
    `);

    const body = element.querySelector('[data-body]');

    const draw = (stats) => {
      if (!stats) {
        body.innerHTML = `<div class="card">${emptyState({
          iconName: 'chart',
          title: 'جارٍ تحميل الإحصاءات…',
          text: 'يتم جمع بيانات الفترة المحددة من التخزين المحلي.',
        })}</div>`;
        return;
      }
      const totals = stats.totals || {};
      const hasData = (totals.total || 0) > 0 || (totals.sessions || 0) > 0;
      const series = stats.series || [];
      const labels = series.map((row) => dateShort(row.date));
      const inGb = series.map((row) => (row.in || 0) / GB);
      const outGb = series.map((row) => (row.out || 0) / GB);
      const recent = stats.recent || [];
      const byServer = (stats.byServer || []).slice(0, 5);
      const barsRows = series.slice(-14).map((row) => ({
        in: row.in || 0,
        out: row.out || 0,
        label: dateShort(row.date),
        short: String(new Date(row.date).getDate()),
      }));
      const totalGb = (totals.total || 0) / GB;

      body.innerHTML = `
        <div class="grid grid-4" style="margin-bottom:16px">
          <div class="stat">
            <span class="stat__label">${icon('database')}إجمالي البيانات</span>
            <span class="stat__value"><span class="num">${bytesText(totals.total || 0)}</span></span>
            <span class="stat__hint">تنزيل ${bytesText(totals.in || 0)} • رفع ${bytesText(totals.out || 0)}</span>
          </div>
          <div class="stat">
            <span class="stat__label">${icon('power')}عدد الجلسات</span>
            <span class="stat__value"><span class="num">${num(totals.sessions || 0)}</span></span>
            <span class="stat__hint">آخر ${num(view.period)} يوم</span>
          </div>
          <div class="stat">
            <span class="stat__label">${icon('clock')}زمن الاتصال</span>
            <span class="stat__value">${durationText(totals.seconds || 0)}</span>
            <span class="stat__hint">مجموع مدة الجلسات</span>
          </div>
          <div class="stat">
            <span class="stat__label">${icon('gauge')}متوسط السرعة</span>
            <span class="stat__value"><span class="num">${num(stats.avgMbps || 0, 2)}</span><small>Mbps</small></span>
            <span class="stat__hint">${icon('ban')} ${num(totals.blocked || 0)} طلب محجوب</span>
          </div>
        </div>

        ${
          hasData
            ? `
        <div class="stats-hero" style="margin-bottom:16px">
          <div class="card">
            ${cardHead('حركة البيانات اليومية', { iconName: 'chart', sub: 'غيغابايت • تنزيل ورفع' })}
            <div class="legend" style="margin-bottom:6px"><span><i></i>تنزيل</span><span><i class="up"></i>رفع</span></div>
            <div data-daily-chart></div>
          </div>
          <div class="card">
            ${cardHead('توزيع الاستخدام', { iconName: 'server', sub: 'أعلى الخوادم استهلاكًا' })}
            ${
              byServer.length
                ? `<div class="donut-wrap"><div data-donut></div>
                    <div class="donut-legend">
                      ${byServer
                        .map(
                          (row, index) => `
                        <div class="donut-legend__row">
                          <i style="background:${COLORS[index % COLORS.length]}"></i>
                          <span class="truncate">${escapeHtml(row.name)}</span>
                          <b>${num(((row.bytes || 0) / (totals.total || 1)) * 100, 0)}%</b>
                        </div>`
                        )
                        .join('')}
                    </div>
                  </div>`
                : emptyState({ iconName: 'server', title: 'لا يوجد توزيع بعد', text: 'ستظهر الخوادم بعد أول جلسة.' })
            }
          </div>
        </div>

        <div class="grid grid-2" style="margin-bottom:16px">
          <div class="card">
            ${cardHead('آخر 14 يومًا', { iconName: 'activity', sub: 'تنزيل ورفع بالغيغابايت' })}
            <div data-bars></div>
          </div>
          <div class="card">
            ${cardHead('ملخص الفترة', { iconName: 'info', sub: `${num(view.period)} يوم` })}
            <dl class="kv">
              <dt>إجمالي التنزيل</dt><dd class="num">${bytesText(totals.in || 0)}</dd>
              <dt>إجمالي الرفع</dt><dd class="num">${bytesText(totals.out || 0)}</dd>
              <dt>إجمالي البيانات</dt><dd class="num">${bytesText(totals.total || 0)}</dd>
              <dt>متوسط السرعة</dt><dd class="num">${num(stats.avgMbps || 0, 2)} Mbps</dd>
              <dt>الطلبات المحجوبة</dt><dd class="num">${num(totals.blocked || 0)}</dd>
              <dt>أيام النشاط</dt><dd class="num">${num(series.filter((row) => (row.in || 0) + (row.out || 0) > 0).length)}</dd>
            </dl>
            <div class="inline-note" style="margin-top:14px">${icon('info')}<span>تُحسب البيانات من عدّادات محوّلات الشبكة أثناء الاتصال ومن عدّادات الوكيل المحلي. قد تختلف قليلًا عن استهلاك مزوّد الخدمة.</span></div>
          </div>
        </div>
        `
            : `<div class="card" style="margin-bottom:16px">${emptyState({
                iconName: 'chart',
                title: 'لا توجد بيانات في هذه الفترة',
                text: 'ابدأ جلسة اتصال حقيقية، وعند انتهائها ستُضاف البيانات تلقائيًا إلى هنا.',
                action: '<button class="btn btn--primary btn--sm" data-action="connect">اتصال الآن</button>',
              })}</div>`
        }

        <div class="card">
          ${cardHead('سجل الجلسات', { iconName: 'list', sub: 'آخر 25 جلسة' })}
          ${
            recent.length
              ? `<div style="overflow-x:auto"><table class="table">
                  <thead><tr><th>الخادم</th><th>النوع</th><th>البداية</th><th>المدة</th><th>تنزيل</th><th>رفع</th><th>محجوب</th></tr></thead>
                  <tbody>
                    ${recent
                      .map(
                        (row) => `
                      <tr>
                        <td class="truncate" style="max-width:180px">${escapeHtml(row.serverName || '—')}</td>
                        <td>${protocolBadge(row.protocol)}</td>
                        <td class="nowrap">${escapeHtml(dateTime(row.startedAt))}</td>
                        <td class="num">${duration(row.seconds)}</td>
                        <td class="num">${bytesText(row.bytesIn || 0)}</td>
                        <td class="num">${bytesText(row.bytesOut || 0)}</td>
                        <td class="num">${num(row.blocked || 0)}</td>
                      </tr>`
                      )
                      .join('')}
                  </tbody>
                </table></div>`
              : emptyState({ iconName: 'list', title: 'لا توجد جلسات مسجّلة', text: 'كل جلسة تنتهي تُحفظ هنا محليًا مع بياناتها.' })
          }
        </div>
      `;

      if (hasData) {
        const dailyHost = body.querySelector('[data-daily-chart]');
        if (dailyHost) {
          ctx.trackChart(
            areaChart(dailyHost, {
              series: [
                { label: 'تنزيل', color: 'var(--accent)', data: inGb },
                { label: 'رفع', color: 'var(--violet)', data: outGb },
              ],
              labels,
              height: 218,
              formatValue: (value) => `${num(value, 2)} GB`,
              formatAxis: (value) => (value >= 1 ? `${num(value, 1)}G` : num(value, 1)),
            })
          );
        }
        const donutHost = body.querySelector('[data-donut]');
        if (donutHost) {
          donut(donutHost, {
            segments: byServer.map((row, index) => ({
              label: row.name,
              value: row.bytes || 0,
              color: COLORS[index % COLORS.length],
            })),
            centerValue: bytesText(totals.total || 0, 0).text,
            centerLabel: 'إجمالي',
          });
        }
        const barsHost = body.querySelector('[data-bars]');
        if (barsHost) {
          barsChart(barsHost, {
            rows: barsRows,
            height: 170,
            formatValue: (value) => bytesText(value),
          });
        }
        body.querySelector('[data-action="connect"]')?.addEventListener('click', () => ctx.toggleConnection());
      }
      body.querySelector('[data-action="connect"]')?.addEventListener('click', () => ctx.toggleConnection());
    };

    draw(data);
    if (!data) load(ctx, view.period);

    element.querySelectorAll('[data-period-value]').forEach((button) => {
      button.addEventListener('click', () => {
        const period = Number(button.dataset.periodValue);
        if (period === view.period) return;
        view.period = period;
        element.querySelectorAll('[data-period-value]').forEach((item) =>
          item.setAttribute('aria-pressed', String(Number(item.dataset.periodValue) === period))
        );
        if (view.cache[period]) draw(view.cache[period]);
        else {
          draw(null);
          load(ctx, period);
        }
      });
    });

    element.querySelector('[data-action="export"]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await ctx.api('stats.export');
        if (result.ok) toast({ title: 'تم التصدير', body: result.filePath, level: 'ok', timeout: 6000 });
      } catch (error) {
        toast({ title: 'تعذّر التصدير', body: error.message, level: 'error' });
      } finally {
        button.disabled = false;
      }
    });

    return element;
  },
};
