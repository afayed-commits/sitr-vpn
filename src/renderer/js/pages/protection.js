/* صفحة الحماية */

import { icon } from '../icons.js';
import { h, escapeHtml, toast } from '../ui.js';
import { pageHeader, cardHead, switchRow, emptyState, stateChip } from '../parts.js';
import { num, dateTime } from '../format.js';

function setTrusted(ctx, ssid, trusted) {
  return ctx
    .api('wifi.trust', { ssid, trusted })
    .then((result) => {
      ctx.state.snapshot.settings.trustedNetworks = result.trustedNetworks;
      if (ctx.state.snapshot.wifi?.ssid === ssid) {
        ctx.state.snapshot.wifi.trusted = trusted;
      }
      toast({
        title: trusted ? 'تم توثيق الشبكة' : 'أُزيلت الثقة',
        body: ssid,
        level: trusted ? 'ok' : 'info',
      });
      ctx.rerender();
    })
    .catch((error) => toast({ title: 'تعذّر التحديث', body: error.message, level: 'error' }));
}

export default {
  id: 'protection',
  render(ctx) {
    const snapshot = ctx.state.snapshot;
    const settings = snapshot.settings || {};
    const wifi = snapshot.wifi || {};
    const killswitch = snapshot.killswitch || {};
    const trusted = settings.trustedNetworks || [];
    const blockedDomains = settings.blockedDomains || [];
    const status = snapshot.status || {};

    const element = h(`
      <div class="page stagger">
        ${pageHeader({
          eyebrow: 'الأمان',
          title: 'الحماية',
          subtitle: 'تحكّم في منع التسريب، الشبكات الموثوقة، والحجب — مع توضيح صريح لما يعمل فعلًا على Windows.',
          actions: `<button class="btn btn--sm" data-action="diag">${icon('activity')}فحص التسريب</button>`,
        })}

        <div class="protect-grid">
          <div class="card protect-card">
            <div class="protect-card__head">
              <span class="protect-card__icon">${icon('shieldCheck')}</span>
              <div class="grow">
                <h3>حماية تسريب DNS</h3>
                <p>تمنع استعلامات DNS من مغادرة محوّلاتك الفعلية أثناء الاتصال، عبر قواعد جدار حماية مخصّصة لسِتر.</p>
              </div>
              ${stateChip(killswitch.active ? 'connected' : 'disconnected')}
            </div>
            <div>
              ${switchRow({
                key: 'killSwitch',
                title: 'تفعيل الحماية',
                desc: 'تحتاج صلاحيات مسؤول لإنشاء قواعد جدار الحماية.',
                checked: Boolean(settings.killSwitch),
                disabled: false,
              })}
            </div>
            ${
              !killswitch.elevated
                ? `<div class="inline-note" data-tone="warn">${icon('alert')}<span>سِتر يعمل حاليًا بدون صلاحيات مدير. يمكنك إعادة تشغيله كمسؤول لتفعيل قواعد جدار الحماية، أو الاعتماد على وضع الوكيل المغلقة (fail-closed) أثناء الاتصال.</span></div>
                   <button class="btn btn--sm btn--soft" data-action="elevate">${icon('shieldPlus')}إعادة التشغيل كمسؤول</button>`
                : ''
            }
            ${
              killswitch.rules?.length
                ? `<div class="tag-list">${killswitch.rules
                    .map((rule) => `<span class="tag mono">${escapeHtml(rule)}</span>`)
                    .join('')}</div>`
                : ''
            }
            <div class="inline-note">${icon('info')}<span>حدّ معروف: الحجب الكامل لكل حركة المرور خارج النفق (Kill Switch بمعناه المطلق) يحتاج برنامج تشغيل WFP خاصًا، وهو ما لا يوفّره netsh. سِتر يطبّق حماية تسريب DNS + إغلاق الوكيل عند الفشل، ويذكر ذلك بصراحة.</span></div>
          </div>

          <div class="card protect-card">
            <div class="protect-card__head">
              <span class="protect-card__icon">${icon('wifi')}</span>
              <div class="grow">
                <h3>الشبكة الحالية</h3>
                <p>${wifi.connected ? 'سِتر يقرأ حالة Wi-Fi من netsh ويتصل تلقائيًا عند مغادرة الشبكات الموثوقة.' : 'لا يوجد اتصال Wi-Fi فعّال الآن.'}</p>
              </div>
              ${wifi.connected ? `<span class="chip ${wifi.secure ? 'chip--ok' : 'chip--warn'}">${wifi.secure ? 'مشفّرة' : 'غير آمنة'}</span>` : ''}
            </div>
            ${
              wifi.connected
                ? `<dl class="kv">
                    <dt>SSID</dt><dd>${escapeHtml(wifi.ssid || '—')}</dd>
                    <dt>المصادقة</dt><dd>${escapeHtml(wifi.auth || '—')}</dd>
                    <dt>التشفير</dt><dd>${escapeHtml(wifi.cipher || '—')}</dd>
                    <dt>الإشارة</dt><dd class="num">${wifi.signal ? `${num(wifi.signal)}%` : '—'}</dd>
                    <dt>الموثوقية</dt><dd>${wifi.trusted ? 'موثوقة' : 'غير موثوقة'}</dd>
                  </dl>
                  <div class="row" style="gap:8px">
                    <button class="btn btn--sm ${wifi.trusted ? '' : 'btn--soft'}" data-trust="${escapeHtml(wifi.ssid || '')}" data-value="${wifi.trusted ? '0' : '1'}">
                      ${icon(wifi.trusted ? 'x' : 'check')}${wifi.trusted ? 'إزالة الثقة' : 'توثيق هذه الشبكة'}
                    </button>
                    <button class="btn btn--sm btn--ghost" data-action="refresh-wifi">${icon('refresh')}تحديث</button>
                  </div>`
                : emptyState({ iconName: 'wifiOff', title: 'لا يوجد Wi-Fi', text: 'اتصل بشبكة لاسلكية ليظهر تفاصيلها هنا.' })
            }
            <div>
              ${switchRow({
                key: 'autoConnectUntrustedWifi',
                title: 'تأمين تلقائي للشبكات غير الموثوقة',
                desc: 'عند الاتصال بشبكة غير موثوقة، يبدأ سِتر النفق تلقائيًا.',
                checked: Boolean(settings.autoConnectUntrustedWifi),
              })}
            </div>
          </div>

          <div class="card protect-card">
            <div class="protect-card__head">
              <span class="protect-card__icon">${icon('ban')}</span>
              <div class="grow">
                <h3>حجب الإعلانات والمتتبعات</h3>
                <p>يعمل على مستوى الوكيل المحلي: تُرفض الطلبات المطابقة قبل مغادرتها جهازك.</p>
              </div>
              <span class="chip">${icon('ban')}${num(snapshot.counters?.blocked || 0)} محجوب</span>
            </div>
            <div>
              ${switchRow({
                key: 'blockAds',
                title: 'حجب شبكات الإعلانات',
                desc: 'قائمة نطاقات إعلانية شائعة تُطبَّق على طلبات الوكيل.',
                checked: Boolean(settings.blockAds),
              })}
              ${switchRow({
                key: 'blockTrackers',
                title: 'حجب المتتبعات',
                desc: 'يمنع نطاقات التتبع والتحليلات من العمل عبر النفق.',
                checked: Boolean(settings.blockTrackers),
              })}
            </div>
            <div class="field">
              <label>نطاقات محجوبة إضافية</label>
              <div class="inline-form">
                <input class="input ltr" data-domain-input placeholder="ads.example.com" />
                <button class="btn btn--sm" data-action="add-domain">${icon('plus')}إضافة</button>
              </div>
            </div>
            ${
              blockedDomains.length
                ? `<div class="tag-list">${blockedDomains
                    .map(
                      (domain) =>
                        `<span class="tag mono">${escapeHtml(domain)}<button data-remove-domain="${escapeHtml(domain)}" aria-label="حذف">${icon('x')}</button></span>`
                    )
                    .join('')}</div>`
                : '<div class="tiny faint">لا نطاقات إضافية. القوائم المدمجة تعمل تلقائيًا عند تفعيل الحجب.</div>'
            }
          </div>

          <div class="card protect-card">
            <div class="protect-card__head">
              <span class="protect-card__icon">${icon('fingerprint')}</span>
              <div class="grow">
                <h3>DNS والخصوصية</h3>
                <p>فحص دوري لمحلّل DNS المحلي ومقارنته بمحلّلات مشفّرة مستقلة.</p>
              </div>
            </div>
            <div>
              ${switchRow({
                key: 'dnsProtection',
                title: 'فحص DNS بعد الاتصال',
                desc: 'يقارن نتائج المحلّل المحلي مع Cloudflare وGoogle ويكشف الاعتراض المحتمل.',
                checked: Boolean(settings.dnsProtection),
              })}
              ${switchRow({
                key: 'notifications',
                title: 'إشعارات النظام',
                desc: 'إشعار عند الاتصال والقطع وفشل الحماية.',
                checked: Boolean(settings.notifications),
              })}
              ${switchRow({
                key: 'autoReconnect',
                title: 'إعادة الاتصال التلقائية',
                desc: 'محاولة استعادة النفق عند انقطاعه.',
                checked: Boolean(settings.autoReconnect),
              })}
            </div>
            <div class="inline-note">${icon('info')}<span>سِتر لا يوجّه DNS إلى خادم خارجي بنفسه؛ يعتمد على نفقك (WireGuard/OpenVPN) أو وكيلك. الفحص أداة تحقّق، وليس اتصالًا بخدمة DNS خارجية.</span></div>
          </div>
        </div>

        <div class="card">
          ${cardHead('الشبكات الموثوقة', {
            iconName: 'list',
            sub: `${num(trusted.length)} شبكة`,
            actions: `<button class="btn btn--sm btn--ghost" data-action="refresh-wifi">${icon('refresh')}تحديث</button>`,
          })}
          ${
            trusted.length
              ? `<div class="tag-list">${trusted
                  .map(
                    (ssid) =>
                      `<span class="tag">${icon('wifi')}${escapeHtml(ssid)}<button data-remove-trusted="${escapeHtml(ssid)}" aria-label="حذف">${icon('x')}</button></span>`
                  )
                  .join('')}</div>`
              : emptyState({
                  iconName: 'wifi',
                  title: 'لا شبكات موثوقة بعد',
                  text: 'وثّق شبكة المنزل أو المكتب حتى لا يتصل سِتر تلقائيًا عليها.',
                })
          }
          <div class="inline-note" style="margin-top:12px">${icon('info')}<span>قائمة الشبكات تُدار محليًا فقط. عند تغيير SSID يتلقى سِتر التحديث خلال ثوانٍ ويطبّق القاعدة المناسبة.</span></div>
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
        else if (key === 'killSwitch') {
          try {
            const status = await ctx.api('killswitch.status');
            ctx.state.snapshot.killswitch = status;
          } catch {
            /* ignore */
          }
          ctx.rerender();
        }
        input.disabled = false;
      });
    });

    element.querySelectorAll('[data-trust]').forEach((button) => {
      button.addEventListener('click', () => {
        const ssid = button.dataset.trust;
        if (!ssid) return;
        setTrusted(ctx, ssid, button.dataset.value === '1');
      });
    });

    element.querySelectorAll('[data-remove-trusted]').forEach((button) => {
      button.addEventListener('click', () => setTrusted(ctx, button.dataset.removeTrusted, false));
    });

    element.querySelectorAll('[data-action="refresh-wifi"]').forEach((button) =>
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const info = await ctx.api('wifi.get');
          ctx.state.snapshot.wifi = info;
          ctx.rerender();
        } catch (error) {
          toast({ title: 'تعذّر قراءة Wi-Fi', body: error.message, level: 'error' });
        } finally {
          button.disabled = false;
        }
      })
    );

    element.querySelector('[data-action="elevate"]')?.addEventListener('click', async () => {
      try {
        await ctx.api('app.relaunchElevated');
        toast({ title: 'جارٍ إعادة التشغيل', body: 'وافق على طلب صلاحيات المسؤول في نافذة Windows.', level: 'info' });
      } catch (error) {
        toast({ title: 'تعذّر إعادة التشغيل', body: error.message, level: 'error' });
      }
    });

    element.querySelector('[data-action="diag"]')?.addEventListener('click', () => ctx.runDiagnostics());

    element.querySelector('[data-action="add-domain"]')?.addEventListener('click', async () => {
      const input = element.querySelector('[data-domain-input]');
      const domain = input.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!domain) return;
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
        toast({ title: 'نطاق غير صالح', body: 'أدخل نطاقًا مثل ads.example.com', level: 'warn' });
        return;
      }
      if (blockedDomains.includes(domain)) {
        toast({ title: 'النطاق مضاف مسبقًا', level: 'info' });
        return;
      }
      const next = [...blockedDomains, domain];
      await ctx.updateSetting('blockedDomains', next);
      ctx.state.snapshot.settings.blockedDomains = next;
      ctx.rerender();
    });

    element.querySelectorAll('[data-remove-domain]').forEach((button) => {
      button.addEventListener('click', async () => {
        const next = blockedDomains.filter((domain) => domain !== button.dataset.removeDomain);
        await ctx.updateSetting('blockedDomains', next);
        ctx.state.snapshot.settings.blockedDomains = next;
        ctx.rerender();
      });
    });

    return element;
  },
};
