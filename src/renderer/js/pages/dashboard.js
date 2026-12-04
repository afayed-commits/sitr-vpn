/* لوحة التحكم */

import { icon } from '../icons.js';
import { areaChart } from '../charts.js';
import { h, escapeHtml, statusMeta } from '../ui.js';
import { pageHeader, cardHead, monogram, stateChip, latencyBadge, emptyState } from '../parts.js';
import { num, bytesText, rate, duration, dateTime, latencyText } from '../format.js';

function securityRows(snapshot) {
  const settings = snapshot.settings || {};
  const wifi = snapshot.wifi || {};
  const killswitch = snapshot.killswitch || {};
  const status = snapshot.status || {};
  const connected = status.state === 'connected';
  return [
    {
      ok: connected,
      label: 'نفق مشفّر نشط',
      value: connected ? 'متصل' : 'غير متصل',
    },
    {
      ok: Boolean(killswitch.active),
      label: 'حماية تسريب DNS',
      value: killswitch.active ? 'مفعّلة' : killswitch.elevated ? 'غير مفعّلة' : 'تحتاج مسؤول',
    },
    {
      ok: Boolean(settings.dnsProtection),
      label: 'فحص DNS عند الاتصال',
      value: settings.dnsProtection ? 'مفعّل' : 'متوقف',
    },
    {
      ok: wifi.connected ? Boolean(wifi.secure) : true,
      label: 'شبكة Wi-Fi',
      value: wifi.connected ? `${wifi.ssid || '—'}${wifi.secure ? ' • مشفّرة' : ' • غير آمنة'}` : 'لا يوجد Wi-Fi',
    },
    {
      ok: Boolean(settings.blockAds || settings.blockTrackers),
      label: 'حجب الإعلانات والمتتبعات',
      value: settings.blockAds || settings.blockTrackers ? 'مفعّل' : 'متوقف',
    },
  ];
}

export default {
  id: 'dashboard',
  render(ctx) {
    const { state } = ctx;
    const snapshot = state.snapshot;
    const status = snapshot.status || { state: 'disconnected' };
    const session = ctx.session;
    const meta = statusMeta(status.state);
    const server = status.server || ctx.server;
    const connected = status.state === 'connected';
    const ip = snapshot.lastIp;
    const totalSession = session ? (session.bytesIn || 0) + (session.bytesOut || 0) : 0;
    const inRate = rate(state.net.inBps);
    const outRate = rate(state.net.outBps);
    const security = securityRows(snapshot);
    const recent = (snapshot.sessions || []).slice(0, 6);
    const quickServers = (snapshot.servers || []).slice(0, 6);

    const element = h(`
      <div class="page stagger">
        ${pageHeader({
          eyebrow: 'سِتر • الحماية الآن',
          title: 'لوحة التحكم',
          subtitle: 'حالة النفق، حركة البيانات، وجاهزية الحماية في مكان واحد.',
          actions: `
            <button class="btn btn--sm" data-action="ping">${icon('activity')}قياس الخوادم</button>
            <button class="btn btn--sm" data-action="palette">${icon('terminal2')}الأوامر <kbd>Ctrl K</kbd></button>
          `,
        })}

        <section class="hero" data-state="${escapeHtml(status.state)}">
          <div class="orb-wrap">
            <button class="orb" data-action="toggle" data-state="${escapeHtml(status.state)}" aria-label="${escapeHtml(meta.label)}">
              <span class="orb__ring"></span>
              <span class="orb__disc">
                ${icon(connected ? 'shieldCheck' : 'power', `orb__icon ${connected ? '' : 'orb__icon--off'}`)}
                <span class="orb__hint">${connected ? 'اضغط للقطع' : 'اضغط للاتصال'}</span>
              </span>
              <span class="orb__pulse"></span>
              <span class="orb__pulse"></span>
              <span class="orb__pulse"></span>
            </button>
            <div class="orb-label">
              <div class="orb-label__state" data-tone="${meta.tone}">${escapeHtml(meta.label)}</div>
              <div class="orb-label__server">${icon(connected ? 'lock' : 'unlock')}<span>${escapeHtml(server?.name || 'لم يتم اختيار خادم')}</span></div>
              <div class="orb-timer num" data-live="timer">${session ? duration(session.seconds) : '00:00'}</div>
            </div>
          </div>

          <div class="hero__side">
            <div class="hero__status-line">
              ${stateChip(status.state)}
              ${server ? `<span class="chip">${icon('pin')}${escapeHtml([server.city, server.country].filter(Boolean).join('، ') || 'موقع غير محدد')}</span>` : ''}
              ${server?.protocol ? `<span class="chip">${escapeHtml(server.protocol === 'proxy' ? 'وكيل محلي' : server.protocol === 'wireguard' ? 'WireGuard' : 'OpenVPN')}</span>` : ''}
            </div>

            <div class="hero__stats">
              <div class="stat">
                <span class="stat__label">${icon('arrowDown')}التنزيل الآن</span>
                <span class="stat__value"><span class="num" data-live="rate-in-value">${num(inRate.value, 2)}</span><small>${inRate.unit}</small></span>
                <span class="stat__hint">مقروء من محوّلات النظام</span>
              </div>
              <div class="stat">
                <span class="stat__label">${icon('arrowUp')}الرفع الآن</span>
                <span class="stat__value"><span class="num" data-live="rate-out-value">${num(outRate.value, 2)}</span><small>${outRate.unit}</small></span>
                <span class="stat__hint">تحديث كل ثانية</span>
              </div>
              <div class="stat">
                <span class="stat__label">${icon('database')}بيانات الجلسة</span>
                <span class="stat__value"><span data-live="session-total">${bytesText(totalSession)}</span></span>
                <span class="stat__hint">${session ? `تنزيل ${bytesText(session.bytesIn)} • رفع ${bytesText(session.bytesOut)}` : 'لا توجد جلسة نشطة'}</span>
              </div>
              <div class="stat">
                <span class="stat__label">${icon('globe')}عنوان IP العام</span>
                <span class="stat__value ltr" style="font-size:1.02rem">${escapeHtml(ip?.ip || '—')}</span>
                <span class="stat__hint">${ip ? escapeHtml([ip.city, ip.country].filter(Boolean).join('، ') || 'غير معروف') : 'لم يتم الفحص بعد'}</span>
              </div>
            </div>

            <div class="hero__cta">
              <button class="btn btn--primary btn--lg" data-action="toggle">
                ${icon(connected ? 'power' : 'shieldCheck')}
                ${connected || status.state === 'connecting' ? 'قطع الاتصال' : 'اتصال آمن'}
              </button>
              <button class="btn btn--lg" data-action="servers">${icon('server')}اختيار خادم</button>
              <button class="btn btn--ghost btn--lg" data-action="check-ip">${icon('globe')}فحص IP</button>
            </div>

            ${
              server?.builtin
                ? `<div class="hero__note">${icon('info')}<span>النفق المحدد هو نفق اختبار محلي حقيقي داخل التطبيق: يمرّر الترافيك ويقيسه، لكنه <b>لا يغيّر عنوان IP</b>. أضف خادمك من صفحة الخوادم للحماية الفعلية.</span></div>`
                : ''
            }
          </div>
        </section>

        <div class="grid grid-2">
          <div class="card">
            ${cardHead('حركة البيانات الحيّة', {
              iconName: 'activity',
              sub: 'آخر 60 ثانية • ميغابت/ثانية',
              actions: `<span class="chip chip--accent"><span class="dot dot--pulse"></span>مباشر</span>`,
            })}
            <div class="live-head">
              <div class="live-rate"><span class="num" data-live="rate-in-value">${num(inRate.value, 2)}</span><small>${inRate.unit} تنزيل</small></div>
              <div class="row" style="gap:14px">
                <div class="legend"><span><i></i>تنزيل</span><span><i class="up"></i>رفع</span></div>
              </div>
            </div>
            <div data-live-chart style="margin-top:8px"></div>
          </div>

          <div class="card">
            ${cardHead('خوادمك', {
              iconName: 'server',
              sub: `${num((snapshot.servers || []).length)} خادم متاح`,
              actions: `<button class="btn btn--sm btn--ghost" data-action="servers">إدارة ${icon('chevronLeft')}</button>`,
            })}
            <div class="list">
              ${
                quickServers.length
                  ? quickServers
                      .map(
                        (item) => `
                <button class="server-mini" data-server="${escapeHtml(item.id)}" data-selected="${item.id === snapshot.selectedServerId ? '1' : '0'}">
                  ${monogram(item.countryCode, { label: item.country })}
                  <span class="server-mini__body">
                    <span class="server-mini__name">${escapeHtml(item.name)}</span>
                    <span class="server-mini__meta">${escapeHtml([item.city, item.country].filter(Boolean).join('، ') || 'محلي')} • ${escapeHtml(item.protocol === 'proxy' ? 'وكيل' : item.protocol === 'wireguard' ? 'WireGuard' : 'OpenVPN')}</span>
                  </span>
                  ${item.id === snapshot.selectedServerId ? `<span class="chip chip--accent">محدد</span>` : latencyBadge(item.latency)}
                </button>`
                      )
                      .join('')
                  : emptyState({ iconName: 'server', title: 'لا توجد خوادم', text: 'أضف خادمك الأول من صفحة الخوادم.' })
              }
            </div>
          </div>
        </div>

        <div class="grid grid-2">
          <div class="card">
            ${cardHead('جاهزية الحماية', { iconName: 'shieldCheck', sub: 'فحص سريع للإعدادات الحالية' })}
            <div>
              ${security
                .map(
                  (row) => `
                <div class="security-item" data-ok="${row.ok ? '1' : '0'}">
                  <span class="security-item__icon">${icon(row.ok ? 'check' : 'x')}</span>
                  <span>${escapeHtml(row.label)}</span>
                  <span class="security-item__value">${escapeHtml(row.value)}</span>
                </div>`
                )
                .join('')}
            </div>
            <div class="row" style="margin-top:14px; gap:8px">
              <button class="btn btn--sm btn--soft" data-action="protection">${icon('shield')}إعدادات الحماية</button>
              <button class="btn btn--sm btn--ghost" data-action="diagnostics">${icon('activity')}فحص شامل</button>
            </div>
          </div>

          <div class="card">
            ${cardHead('آخر الجلسات', {
              iconName: 'clock',
              sub: 'تُحفظ محليًا فقط',
              actions: `<button class="btn btn--sm btn--ghost" data-action="stats">كل الإحصاءات ${icon('chevronLeft')}</button>`,
            })}
            ${
              recent.length
                ? `<table class="table">
                    <thead><tr><th>الخادم</th><th>الوقت</th><th>المدة</th><th>البيانات</th></tr></thead>
                    <tbody>
                      ${recent
                        .map(
                          (sessionRow) => `
                        <tr>
                          <td class="truncate" style="max-width:150px">${escapeHtml(sessionRow.serverName || '—')}</td>
                          <td class="nowrap">${escapeHtml(dateTime(sessionRow.startedAt))}</td>
                          <td class="num">${duration(sessionRow.seconds)}</td>
                          <td class="num">${bytesText((sessionRow.bytesIn || 0) + (sessionRow.bytesOut || 0))}</td>
                        </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>`
                : emptyState({
                    iconName: 'clock',
                    title: 'لا توجد جلسات بعد',
                    text: 'ستظهر هنا كل جلسة اتصال تنتهي، مع مدتها وحجم بياناتها.',
                  })
            }
          </div>
        </div>
      </div>
    `);

    return element;
  },

  mount(element, ctx) {
    element.querySelector('[data-action="toggle"]')?.addEventListener('click', () => ctx.toggleConnection());
    element.querySelectorAll('[data-action="servers"]').forEach((button) =>
      button.addEventListener('click', () => ctx.setPage('servers'))
    );
    element.querySelector('[data-action="protection"]')?.addEventListener('click', () => ctx.setPage('protection'));
    element.querySelector('[data-action="diagnostics"]')?.addEventListener('click', () => ctx.runDiagnostics());
    element.querySelector('[data-action="stats"]')?.addEventListener('click', () => ctx.setPage('stats'));
    element.querySelector('[data-action="ping"]')?.addEventListener('click', () => ctx.pingAll());
    element.querySelector('[data-action="palette"]')?.addEventListener('click', () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    element.querySelector('[data-action="check-ip"]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const geo = await ctx.api('diagnostics.ip');
        if (geo.ok) {
          ctx.state.snapshot.lastIp = geo.value;
          ctx.toast({
            title: 'عنوانك العام',
            body: `${geo.value.ip} • ${[geo.value.city, geo.value.country].filter(Boolean).join('، ') || 'غير معروف'}`,
            level: 'ok',
          });
          ctx.rerender();
        } else {
          ctx.toast({ title: 'تعذّر الفحص', body: geo.error, level: 'error' });
        }
      } catch (error) {
        ctx.toast({ title: 'تعذّر الفحص', body: error.message, level: 'error' });
      } finally {
        button.disabled = false;
      }
    });

    element.querySelectorAll('[data-server]').forEach((button) => {
      button.addEventListener('click', () => ctx.connectTo(button.dataset.server));
    });

    const chartHost = element.querySelector('[data-live-chart]');
    if (chartHost) {
      const series = () => [
        { label: 'تنزيل', color: 'var(--accent)', data: [...ctx.state.net.seriesIn] },
        { label: 'رفع', color: 'var(--violet)', data: [...ctx.state.net.seriesOut] },
      ];
      const chart = ctx.trackChart(
        areaChart(chartHost, {
          series: series(),
          labels: [...ctx.state.net.labels],
          height: 178,
          formatValue: (value) => `${num(value, 2)} Mbps`,
        })
      );
      let last = 0;
      ctx.addLiveHook(() => {
        const now = Date.now();
        if (now - last < 1100) return;
        last = now;
        chart.update({ series: series(), labels: [...ctx.state.net.labels] });
      });
    }
  },
};
