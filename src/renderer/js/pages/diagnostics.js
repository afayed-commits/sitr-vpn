/* صفحة التشخيص */

import { icon } from '../icons.js';
import { h, escapeHtml, toast, copyText } from '../ui.js';
import { pageHeader, cardHead, emptyState, kvList } from '../parts.js';
import { num, bytesText, dateTime } from '../format.js';

const STEP_LABELS = {
  network: 'واجهة الشبكة',
  ip: 'العنوان العام',
  trace: 'مسار الخروج',
  dns: 'تسريب DNS',
  latency: 'زمن الاستجابة',
  speed: 'سرعة التنزيل',
};

const STATUS_ICON = { pass: 'check', fail: 'x', warn: 'alert', running: 'refresh', pending: 'clock' };

function stepsOf(report) {
  if (!report?.steps?.length) {
    return Object.keys(STEP_LABELS).map((id) => ({ id, status: 'pending', detail: 'بانتظار البدء' }));
  }
  const map = new Map();
  for (const step of report.steps) map.set(step.id, step);
  return Object.keys(STEP_LABELS).map((id) => map.get(id) || { id, status: 'pending', detail: 'لم يُنفَّذ' });
}

export default {
  id: 'diagnostics',
  render(ctx) {
    const snapshot = ctx.state.snapshot;
    const report = ctx.state.diagnostics || snapshot.diagnostics || null;
    const running = Boolean(ctx.state.diagnosticsRunning);
    const steps = stepsOf(report);
    const dns = report?.dns;
    const trace = report?.trace;
    const ip = report?.ip;
    const speed = report?.speed;
    const latency = report?.latency;

    const element = h(`
      <div class="page stagger">
        ${pageHeader({
          eyebrow: 'التحقّق',
          title: 'التشخيص',
          subtitle: 'فحوص حقيقية: عنوان IP، مسار Cloudflare، مقارنة DNS، زمن استجابة، وسرعة تنزيل فعلية.',
          actions: `
            ${report ? `<button class="btn btn--sm" data-action="copy">${icon('copy')}نسخ التقرير</button>` : ''}
            <button class="btn btn--primary btn--sm" data-action="run" ${running ? 'disabled' : ''}>${icon('refresh')}${running ? 'جارٍ الفحص…' : 'بدء الفحص'}</button>
          `,
        })}

        <div class="diag-run" data-running="${running ? '1' : '0'}">
          <span class="diag-run__icon">${icon('activity')}</span>
          <div class="grow">
            <div class="bold">${running ? 'الفحص قيد التنفيذ…' : report ? 'آخر فحص مكتمل' : 'لم يُجرَ فحص بعد'}</div>
            <div class="tiny muted">${report ? `${dateTime(report.startedAt)}${report.finishedAt ? ` — ${dateTime(report.finishedAt)}` : ''}` : 'يستغرق الفحص الكامل نحو 10–20 ثانية حسب سرعة الشبكة.'}</div>
          </div>
          <span class="chip ${running ? 'chip--warn' : report ? 'chip--ok' : ''}">${running ? 'قيد التشغيل' : report ? 'مكتمل' : 'جاهز'}</span>
        </div>

        <div class="grid grid-2">
          <div class="card">
            ${cardHead('خطوات الفحص', { iconName: 'list', sub: 'تحديث مباشر أثناء التنفيذ' })}
            <div class="diag-steps" data-steps>
              ${steps
                .map(
                  (step) => `
                <div class="diag-step" data-status="${step.status}" data-diag-step="${step.id}">
                  <span class="diag-step__state">${icon(STATUS_ICON[step.status] || 'clock')}</span>
                  <span>${escapeHtml(STEP_LABELS[step.id] || step.id)}</span>
                  <span class="diag-step__detail">${escapeHtml(step.detail || '')}</span>
                </div>`
                )
                .join('')}
            </div>
          </div>

          <div class="card">
            ${cardHead('النتائج', { iconName: 'gauge', sub: 'ملخص آخر فحص' })}
            ${
              report
                ? `<div class="result-grid">
                    <div class="result-tile">
                      <div class="result-tile__label">${icon('globe')}العنوان العام</div>
                      <div class="result-tile__value ltr" style="font-size:1rem">${escapeHtml(ip?.ip || '—')}</div>
                      <div class="tiny muted">${escapeHtml([ip?.city, ip?.country].filter(Boolean).join('، ') || '—')}</div>
                    </div>
                    <div class="result-tile">
                      <div class="result-tile__label">${icon('network')}مسار الخروج</div>
                      <div class="result-tile__value">${escapeHtml(trace?.colo || '—')}</div>
                      <div class="tiny muted">WARP: ${escapeHtml(trace?.warp || 'off')} • ${escapeHtml(trace?.loc || '—')}</div>
                    </div>
                    <div class="result-tile">
                      <div class="result-tile__label">${icon('fingerprint')}DNS</div>
                      <div class="result-tile__value">${dns?.verdict === 'pass' ? 'متطابق' : dns?.verdict === 'warn' ? 'اختلاف' : 'غير محدد'}</div>
                      <div class="tiny muted">${dns?.systemServers?.length ? escapeHtml(dns.systemServers.join('، ')) : 'لا خوادم مقروءة'}</div>
                    </div>
                    <div class="result-tile">
                      <div class="result-tile__label">${icon('activity')}زمن الاستجابة</div>
                      <div class="result-tile__value num">${latency?.ok ? `${num(latency.median)} ms` : '—'}</div>
                      <div class="tiny muted">${latency?.ok ? `أدنى ${num(latency.min)} ms` : 'تعذّر القياس'}</div>
                    </div>
                    <div class="result-tile">
                      <div class="result-tile__label">${icon('download')}سرعة التنزيل</div>
                      <div class="result-tile__value num">${speed?.ok ? `${num(speed.mbps, 2)} Mbps` : '—'}</div>
                      <div class="tiny muted">${speed?.ok ? `${bytesText(speed.bytes)} في ${num(speed.seconds, 1)} ث` : speed?.error || '—'}</div>
                    </div>
                    <div class="result-tile">
                      <div class="result-tile__label">${icon('wifi')}الشبكة</div>
                      <div class="result-tile__value" style="font-size:1rem">${escapeHtml(report.wifi?.ssid || '—')}</div>
                      <div class="tiny muted">${report.wifi?.connected ? (report.wifi.secure ? 'Wi-Fi مشفّرة' : 'Wi-Fi غير آمنة') : 'لا اتصال لاسلكي'}</div>
                    </div>
                  </div>`
                : emptyState({
                    iconName: 'activity',
                    title: 'لا نتائج بعد',
                    text: 'اضغط «بدء الفحص» لتشغيل سلسلة الفحوص الحقيقية.',
                  })
            }
          </div>
        </div>

        ${
          dns
            ? `<div class="card">
                ${cardHead('تفاصيل DNS', { iconName: 'fingerprint', sub: `الاستعلام: ${dns.host || 'example.com'}` })}
                <div class="grid grid-2">
                  <div>
                    <div class="tiny muted" style="margin-bottom:6px">خوادم النظام</div>
                    <div class="tag-list">${(dns.systemServers || []).map((server) => `<span class="tag mono">${escapeHtml(server)}</span>`).join('') || '<span class="tiny faint">لا توجد</span>'}</div>
                    <div class="tiny muted" style="margin:12px 0 6px">نتيجة المحلّل المحلي</div>
                    <div class="mono small">${escapeHtml((dns.system?.addresses || []).join(', ') || dns.system?.error || '—')}</div>
                  </div>
                  <div>
                    <div class="tiny muted" style="margin-bottom:6px">المراجع المشفّرة</div>
                    <div class="mono small">Cloudflare: ${escapeHtml((dns.cloudflare?.addresses || []).join(', ') || dns.cloudflare?.error || '—')}</div>
                    <div class="mono small" style="margin-top:4px">Google: ${escapeHtml((dns.google?.addresses || []).join(', ') || dns.google?.error || '—')}</div>
                    <div class="inline-note" data-tone="${dns.verdict === 'warn' ? 'warn' : ''}" style="margin-top:10px">${icon('info')}<span>${
                      dns.verdict === 'pass'
                        ? 'نتائج المحلّل المحلي تطابق المرجع المشفّر — لا مؤشر على اعتراض DNS.'
                        : dns.verdict === 'warn'
                          ? 'هناك اختلاف بين المحلّل المحلي والمرجع. قد يكون سببه CDN أو تحسينات محلية، وليس بالضرورة تسريبًا.'
                          : 'تعذّر إكمال المقارنة بسبب فشل أحد الاستعلامات.'
                    }</span></div>
                  </div>
                </div>
              </div>`
            : ''
        }

        <div class="card">
          ${cardHead('محوّلات الشبكة', {
            iconName: 'network',
            sub: 'تُقرأ من Windows مباشرة',
            actions: `<button class="btn btn--sm btn--ghost" data-action="adapters">${icon('refresh')}تحديث</button>`,
          })}
          <div data-adapters><div class="tiny faint">جارٍ القراءة…</div></div>
        </div>

        <div class="inline-note">${icon('info')}<span>الفحص يرسل طلبات HTTPS إلى Cloudflare وGoogle وipwho.is. لا يُرفع أي شيء إلى سِتر أو أي خادم تابع له؛ التطبيق بلا خادم وسيط.</span></div>
      </div>
    `);

    const renderAdapters = (adapters) => {
      const host = element.querySelector('[data-adapters]');
      if (!host) return;
      if (!adapters?.length) {
        host.innerHTML = '<div class="tiny faint">لم تُقرأ أي محوّلات.</div>';
        return;
      }
      host.innerHTML = `<table class="table">
        <thead><tr><th>المحوّل</th><th>الوصف</th><th>الحالة</th><th>السرعة</th><th>MAC</th></tr></thead>
        <tbody>${adapters
          .map(
            (adapter) => `<tr>
              <td>${escapeHtml(adapter.name)}</td>
              <td class="truncate" style="max-width:280px">${escapeHtml(adapter.description || '—')}</td>
              <td><span class="chip ${adapter.status === 'Up' ? 'chip--ok' : ''}">${escapeHtml(adapter.status || '—')}</span></td>
              <td class="num">${escapeHtml(adapter.linkSpeed || '—')}</td>
              <td class="mono tiny">${escapeHtml(adapter.mac || '—')}</td>
            </tr>`
          )
          .join('')}</tbody>
      </table>`;
    };

    element.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      ctx.state.diagnosticsRunning = true;
      ctx.runDiagnostics().finally(() => {
        ctx.state.diagnosticsRunning = false;
      });
    });

    element.querySelector('[data-action="copy"]')?.addEventListener('click', () => {
      if (report) copyText(JSON.stringify(report, null, 2));
    });

    element.querySelector('[data-action="adapters"]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const adapters = await ctx.api('diagnostics.interfaces');
        renderAdapters(adapters);
      } catch (error) {
        toast({ title: 'تعذّر قراءة المحوّلات', body: error.message, level: 'error' });
      } finally {
        button.disabled = false;
      }
    });

    ctx
      .api('diagnostics.interfaces')
      .then(renderAdapters)
      .catch(() => {});

    return element;
  },
};
