/* صفحة الخوادم: استيراد، إضافة، تعديل، حذف، قياس */

import { icon } from '../icons.js';
import { h, escapeHtml, toast } from '../ui.js';
import { pageHeader, cardHead, monogram, latencyBadge, protocolBadge, emptyState } from '../parts.js';
import { num, latencyText } from '../format.js';

const view = { query: '', protocol: 'all', favorites: false, sort: 'default' };
let refreshingFree = false;

function proxyForm(server = null) {
  const value = server || {};
  return `
    <div class="form-grid">
      <div class="field span-2">
        <label>اسم الخادم</label>
        <input class="input" name="name" value="${escapeHtml(value.name || '')}" placeholder="مثال: وكيل المكتب" maxlength="80" autofocus />
      </div>
      <div class="field">
        <label>المضيف أو IP</label>
        <input class="input ltr" name="host" value="${escapeHtml(value.host || '')}" placeholder="proxy.example.com" />
      </div>
      <div class="field">
        <label>المنفذ</label>
        <input class="input ltr" name="port" type="number" min="1" max="65535" value="${value.port || 8080}" />
      </div>
      <div class="field">
        <label>اسم المستخدم (اختياري)</label>
        <input class="input ltr" name="username" value="${escapeHtml(value.username || '')}" autocomplete="off" />
      </div>
      <div class="field">
        <label>كلمة المرور (اختياري)</label>
        <input class="input ltr" name="password" type="password" value="${escapeHtml(value.password || '')}" autocomplete="new-password" />
      </div>
      <div class="field">
        <label>الدولة</label>
        <input class="input" name="country" value="${escapeHtml(value.country || '')}" placeholder="مثال: ألمانيا" />
      </div>
      <div class="field">
        <label>المدينة</label>
        <input class="input" name="city" value="${escapeHtml(value.city || '')}" placeholder="مثال: فرانكفورت" />
      </div>
      <div class="field">
        <label>رمز الدولة (حرفان)</label>
        <input class="input ltr" name="countryCode" maxlength="2" value="${escapeHtml(value.countryCode || '')}" placeholder="DE" />
      </div>
      <div class="field span-2">
        <label>ملاحظة (اختياري)</label>
        <input class="input" name="note" value="${escapeHtml(value.note || '')}" maxlength="240" />
      </div>
    </div>
    <div class="inline-note">${icon('info')}<span>الوكيل يدعم HTTP وCONNECT، ويمكن ربطه لاحقًا بخادم SOCKS5 أعلى. بيانات الدخول تُخزَّن محليًا في ملف إعدادات التطبيق.</span></div>
  `;
}

function configForm(kind, server = null) {
  const value = server || {};
  return `
    <div class="stack">
      <div class="field">
        <label>اسم الخادم</label>
        <input class="input" name="name" value="${escapeHtml(value.name || '')}" placeholder="اسم يظهر في القائمة" maxlength="80" autofocus />
      </div>
      ${
        server
          ? `<div class="file-drop">${icon('file')}<div class="grow"><div class="file-drop__name ltr">${escapeHtml(value.configPath || 'ملف محفوظ')}</div><div class="tiny">لاستبدال الملف، احذف الخادم وأعد استيراده.</div></div></div>`
          : `<div class="file-drop" data-drop>${icon('file')}<div class="grow"><div class="file-drop__name" data-file-name>لم يتم اختيار ملف بعد</div><div class="tiny">ملفات ${kind === 'wireguard' ? '‎.conf' : '‎.ovpn'} فقط</div></div><button class="btn btn--sm" data-pick>اختيار ملف</button></div>`
      }
      <div class="form-grid">
        <div class="field">
          <label>المضيف (اختياري)</label>
          <input class="input ltr" name="host" value="${escapeHtml(value.host || '')}" placeholder="يُقرأ من الملف" />
        </div>
        <div class="field">
          <label>المنفذ (اختياري)</label>
          <input class="input ltr" name="port" type="number" min="1" max="65535" value="${value.port || ''}" placeholder="يُقرأ من الملف" />
        </div>
        <div class="field">
          <label>الدولة</label>
          <input class="input" name="country" value="${escapeHtml(value.country || '')}" />
        </div>
        <div class="field">
          <label>رمز الدولة</label>
          <input class="input ltr" name="countryCode" maxlength="2" value="${escapeHtml(value.countryCode || '')}" />
        </div>
      </div>
      <div class="inline-note" data-tone="warn">${icon('alert')}<span>${
        kind === 'wireguard'
          ? 'تشغيل WireGuard على Windows يحتاج تثبيت خدمة WireGuard وصلاحيات مدير. سِتر يتحقق من ذلك قبل المحاولة ويعرض السبب بوضوح.'
          : 'تشغيل OpenVPN يحتاج وجود openvpn.exe. حدّد مساره من الإعدادات إن لم يكن في PATH.'
      }</span></div>
    </div>
  `;
}

function openServerModal(ctx, { server = null } = {}) {
  const editing = Boolean(server);
  let protocol = server?.protocol || 'proxy';
  let pickedFile = '';

  const body = h('<div class="stack"></div>');
  const footer = h(`
    <div class="row" style="width:100%;justify-content:flex-end;gap:8px">
      <button class="btn" data-cancel>إلغاء</button>
      <button class="btn btn--primary" data-save>${editing ? 'حفظ التعديلات' : 'إضافة الخادم'}</button>
    </div>
  `);

  const modal = ctx.openModal({
    title: editing ? 'تعديل الخادم' : 'إضافة خادم',
    subtitle: editing ? 'حدّث بيانات الخادم المحفوظة محليًا' : 'وكيل HTTP أو ملف WireGuard أو OpenVPN',
    body,
    footer,
    size: 'modal--wide',
  });

  const draw = () => {
    body.innerHTML = `
      ${
        editing
          ? ''
          : `<div class="import-tabs" role="tablist">
              <button data-protocol="proxy" role="tab" aria-selected="${protocol === 'proxy'}">${icon('route')}وكيل HTTP</button>
              <button data-protocol="wireguard" role="tab" aria-selected="${protocol === 'wireguard'}">${icon('zap')}WireGuard</button>
              <button data-protocol="openvpn" role="tab" aria-selected="${protocol === 'openvpn'}">${icon('lock')}OpenVPN</button>
            </div>`
      }
      <div data-form>${protocol === 'proxy' ? proxyForm(server) : configForm(protocol, server)}</div>
    `;
    body.querySelectorAll('[data-protocol]').forEach((button) => {
      button.addEventListener('click', () => {
        protocol = button.dataset.protocol;
        draw();
      });
    });
    body.querySelector('[data-pick]')?.addEventListener('click', async () => {
      try {
        const picked = await ctx.api('servers.pickConfig', { kind: protocol });
        if (picked.ok && picked.filePath) {
          pickedFile = picked.filePath;
          body.querySelector('[data-file-name]').textContent = picked.filePath;
        }
      } catch (error) {
        toast({ title: 'تعذّر فتح الملف', body: error.message, level: 'error' });
      }
    });
  };
  draw();

  footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
  footer.querySelector('[data-save]').addEventListener('click', async () => {
    const saveButton = footer.querySelector('[data-save]');
    const form = body.querySelector('[data-form]');
    const data = Object.fromEntries(
      [...form.querySelectorAll('input, select, textarea')]
        .filter((input) => input.name)
        .map((input) => [input.name, input.value.trim()])
    );
    if (!data.name && !editing) data.name = protocol === 'proxy' ? 'خادم وكيل' : 'خادم مستورد';
    saveButton.disabled = true;
    try {
      if (editing) {
        const patch = {
          name: data.name || server.name,
          country: data.country || '',
          countryCode: data.countryCode || server.countryCode,
          city: data.city || '',
          host: data.host || server.host,
          port: Number(data.port) || server.port,
          note: data.note || '',
        };
        if (server.protocol === 'proxy') {
          patch.username = data.username || '';
          patch.password = data.password || '';
        }
        const result = await ctx.api('servers.update', { id: server.id, patch });
        if (!result.ok) throw new Error(result.error || 'تعذّر الحفظ');
        toast({ title: 'تم التحديث', body: result.server.name, level: 'ok' });
      } else if (protocol === 'proxy') {
        if (!data.host) throw new Error('أدخل مضيف الخادم');
        const port = Number(data.port);
        if (!port || port < 1 || port > 65535) throw new Error('المنفذ غير صالح');
        const added = await ctx.api('servers.add', {
          name: data.name,
          host: data.host,
          port,
          protocol: 'proxy',
          username: data.username,
          password: data.password,
          country: data.country,
          countryCode: data.countryCode,
          city: data.city,
          note: data.note,
        });
        if (!added?.ok) throw new Error(added?.error || 'تعذّت الإضافة');
        toast({ title: 'تمت الإضافة', body: data.name, level: 'ok' });
      } else {
        if (!pickedFile) throw new Error('اختر ملف الإعداد أولًا');
        const imported = await ctx.api('servers.import', { kind: protocol, filePath: pickedFile, name: data.name });
        if (!imported?.ok) throw new Error(imported?.error || 'تعذّ استيراد الإعداد');
        toast({ title: 'تم استيراد الإعداد', body: data.name, level: 'ok' });
      }
      modal.close();
      ctx.rerender();
    } catch (error) {
      toast({ title: 'تعذّر الحفظ', body: error.message, level: 'error', timeout: 7000 });
    } finally {
      saveButton.disabled = false;
    }
  });
}

export default {
  id: 'servers',
  render(ctx) {
    const snapshot = ctx.state.snapshot;
    const servers = snapshot.servers || [];
    const element = h(`
      <div class="page stagger">
        ${pageHeader({
          eyebrow: 'النفق',
          title: 'الخوادم',
          subtitle: 'أضف خادمك أو استورد إعداد WireGuard/OpenVPN، ويمكنك اختياريًا سحب قائمة VPNGate المجانية بضغطة زر.',
          actions: `
            <button class="btn btn--sm" data-action="refresh-free" ${refreshingFree ? 'disabled' : ''}>
              ${icon('refresh')}${refreshingFree ? 'جارٍ التحديث…' : 'تحديث السيرفرات المجانية'}
            </button>
            <button class="btn btn--sm" data-action="ping-all">${icon('activity')}قياس الكل</button>
            <button class="btn btn--primary btn--sm" data-action="add">${icon('plus')}إضافة خادم</button>
          `,
        })}

        <div class="card card--flat">
          <div class="filter-bar">
            <div class="search">
              ${icon('search')}
              <input class="input" data-search placeholder="ابحث بالاسم أو الدولة أو المضيف…" value="${escapeHtml(view.query)}" />
            </div>
            <div class="segmented" data-protocol-filter>
              ${[
                ['all', 'الكل'],
                ['proxy', 'وكيل'],
                ['wireguard', 'WireGuard'],
                ['openvpn', 'OpenVPN'],
              ]
                .map(
                  ([value, label]) =>
                    `<button data-protocol-value="${value}" aria-pressed="${view.protocol === value}">${label}</button>`
                )
                .join('')}
            </div>
            <button class="btn btn--sm" data-favorites aria-pressed="${view.favorites}">
              ${icon('star')}${view.favorites ? 'المفضلة فقط' : 'المفضلة'}
            </button>
            <select class="select" data-sort style="width:auto;min-width:130px">
              <option value="default" ${view.sort === 'default' ? 'selected' : ''}>الترتيب الافتراضي</option>
              <option value="latency" ${view.sort === 'latency' ? 'selected' : ''}>الأسرع استجابة</option>
              <option value="name" ${view.sort === 'name' ? 'selected' : ''}>الاسم</option>
            </select>
          </div>
        </div>

        <div class="servers-grid" data-grid></div>

        <div class="inline-note">${icon('info')}<span>الخوادم تُحفظ في <span class="mono">sitr-state.json</span> داخل مجلد بيانات التطبيق. لا يُرسل أي شيء إلى أي جهة خارجية إلا عند ضغط «تحديث السيرفرات المجانية»، حيث يتصل سِتر بـ <span class="mono">vpngate.net</span> لمرة واحدة؛ تلك الخوادم مقدّمة من طرف ثالث ولم يتحقّق سِتر من أمانها.</span></div>
      </div>
    `);

    const grid = element.querySelector('[data-grid]');
    const draw = () => {
      const query = view.query.trim().toLowerCase();
      let list = servers.filter((server) => {
        if (view.protocol !== 'all' && server.protocol !== view.protocol) return false;
        if (view.favorites && !server.favorite) return false;
        if (!query) return true;
        return [server.name, server.country, server.city, server.host, server.note]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(query));
      });
      if (view.sort === 'latency') {
        list = [...list].sort((a, b) => {
          const av = typeof a.latency === 'number' && a.latency > 0 ? a.latency : 1e9;
          const bv = typeof b.latency === 'number' && b.latency > 0 ? b.latency : 1e9;
          return av - bv;
        });
      } else if (view.sort === 'name') {
        list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      }

      if (!list.length) {
        grid.innerHTML = `<div class="server-empty">${emptyState({
          iconName: 'search',
          title: query || view.favorites || view.protocol !== 'all' ? 'لا نتائج مطابقة' : 'لا توجد خوادم بعد',
          text:
            query || view.favorites || view.protocol !== 'all'
              ? 'جرّب تغيير كلمات البحث أو الفلاتر.'
              : 'أضف وكيل HTTP أو استورد ملف إعداد. يبدأ سِتر بنفق اختبار محلي فقط.',
          action: '<button class="btn btn--primary btn--sm" data-action="add">إضافة خادم</button>',
        })}</div>`;
        grid.querySelector('[data-action="add"]')?.addEventListener('click', () => openServerModal(ctx));
        return;
      }

      grid.innerHTML = list
        .map(
          (server) => `
        <div class="server-card" data-selected="${server.id === snapshot.selectedServerId ? '1' : '0'}" data-card="${escapeHtml(server.id)}">
          <div class="server-card__top">
            ${monogram(server.countryCode, { large: true, label: server.country })}
            <div class="grow">
              <div class="server-card__name truncate">${escapeHtml(server.name)}</div>
              <div class="server-card__meta truncate">${escapeHtml([server.city, server.country].filter(Boolean).join('، ') || 'موقع غير محدد')}${server.builtin ? ' • مدمج' : ''}</div>
            </div>
            <button class="btn btn--ghost btn--icon btn--sm" data-favorite="${escapeHtml(server.id)}" title="${server.favorite ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}" aria-pressed="${Boolean(server.favorite)}" style="${server.favorite ? 'color:var(--warn)' : ''}">
              ${icon('star')}
            </button>
          </div>
          <div class="row wrap" style="gap:6px">
            ${protocolBadge(server.protocol)}
            ${latencyBadge(server.latency)}
            ${server.username ? `<span class="chip">${icon('key')}مصادقة</span>` : ''}
            ${server.id === snapshot.selectedServerId ? '<span class="chip chip--accent">المحدد</span>' : ''}
          </div>
          ${server.note ? `<div class="tiny muted" style="line-height:1.6">${escapeHtml(server.note)}</div>` : ''}
          <div class="server-card__foot">
            <button class="btn btn--primary btn--sm" data-connect="${escapeHtml(server.id)}">${icon('power')}اتصال</button>
            <div class="server-card__actions">
              <button class="btn btn--ghost btn--icon btn--sm" data-select="${escapeHtml(server.id)}" title="تحديد بدون اتصال">${icon('check')}</button>
              ${
                server.builtin
                  ? ''
                  : `<button class="btn btn--ghost btn--icon btn--sm" data-edit="${escapeHtml(server.id)}" title="تعديل">${icon('edit')}</button>
                     <button class="btn btn--ghost btn--icon btn--sm" data-delete="${escapeHtml(server.id)}" title="حذف">${icon('trash')}</button>`
              }
            </div>
          </div>
        </div>`
        )
        .join('');
    };

    draw();

    const search = element.querySelector('[data-search]');
    search.addEventListener('input', () => {
      view.query = search.value;
      draw();
    });
    element.querySelectorAll('[data-protocol-value]').forEach((button) => {
      button.addEventListener('click', () => {
        view.protocol = button.dataset.protocolValue;
        element.querySelectorAll('[data-protocol-value]').forEach((item) =>
          item.setAttribute('aria-pressed', String(item.dataset.protocolValue === view.protocol))
        );
        draw();
      });
    });
    element.querySelector('[data-favorites]').addEventListener('click', (event) => {
      view.favorites = !view.favorites;
      event.currentTarget.setAttribute('aria-pressed', String(view.favorites));
      event.currentTarget.innerHTML = `${icon('star')}${view.favorites ? 'المفضلة فقط' : 'المفضلة'}`;
      draw();
    });
    element.querySelector('[data-sort]').addEventListener('change', (event) => {
      view.sort = event.target.value;
      draw();
    });
    element.querySelectorAll('[data-action="add"]').forEach((button) =>
      button.addEventListener('click', () => openServerModal(ctx))
    );
    element.querySelector('[data-action="ping-all"]')?.addEventListener('click', () => ctx.pingAll());
    element.querySelector('[data-action="refresh-free"]')?.addEventListener('click', async () => {
      if (refreshingFree) return;
      const confirmed = await ctx.confirm({
        title: 'تحديث السيرفرات المجانية',
        message:
          'سيتصل سِتر بـ vpngate.net لجلب قائمة عامة، ويحفظ إعدادات OpenVPN محليًا. الخوادم مقدّمة من طرف ثالث ولم يتحقّق سِتر من أمانها. هل تريد المتابعة؟',
        confirmText: 'تحديث',
      });
      if (!confirmed) return;
      refreshingFree = true;
      ctx.rerender();
      try {
        const result = await ctx.api('servers.refreshFree', {});
        if (!result?.ok) throw new Error(result?.error || 'تعذّر التحديث');
        toast({
          title: 'تم التحديث',
          body: `أُضيف ${num(result.added)} خادمًا من أصل ${num(result.fetched)}${result.skipped ? `، وتجاوز ${num(result.skipped)}` : ''}.`,
          level: 'ok',
        });
        ctx.rerender();
      } catch (error) {
        toast({ title: 'تعذّر التحديث', body: error.message, level: 'error', timeout: 8000 });
      } finally {
        refreshingFree = false;
        ctx.rerender();
      }
    });

    grid.addEventListener('click', async (event) => {
      const target = event.target.closest('button');
      if (!target) return;
      const id = target.dataset.connect || target.dataset.select || target.dataset.edit || target.dataset.delete || target.dataset.favorite;
      if (!id) return;
      const server = servers.find((item) => item.id === id);
      if (!server) return;

      if (target.dataset.connect) {
        await ctx.connectTo(id);
      } else if (target.dataset.select) {
        try {
          await ctx.api('servers.select', { id });
          ctx.state.snapshot.selectedServerId = id;
          toast({ title: 'تم التحديد', body: server.name, level: 'ok' });
          ctx.rerender();
        } catch (error) {
          toast({ title: 'تعذّر التحديد', body: error.message, level: 'error' });
        }
      } else if (target.dataset.favorite) {
        try {
          const result = await ctx.api('servers.favorite', { id });
          server.favorite = result.favorite;
          draw();
        } catch (error) {
          toast({ title: 'تعذّر التحديث', body: error.message, level: 'error' });
        }
      } else if (target.dataset.edit) {
        openServerModal(ctx, { server });
      } else if (target.dataset.delete) {
        const confirmed = await ctx.confirm({
          title: 'حذف الخادم',
          message: `سيتم حذف «${server.name}» من قائمتك المحلية. لا يمكن التراجع.`,
          confirmText: 'حذف',
          danger: true,
        });
        if (!confirmed) return;
        try {
          const result = await ctx.api('servers.remove', { id });
          if (!result.ok) throw new Error(result.error || 'تعذّر الحذف');
          toast({ title: 'تم الحذف', body: server.name, level: 'ok' });
          ctx.rerender();
        } catch (error) {
          toast({ title: 'تعذّر الحذف', body: error.message, level: 'error' });
        }
      }
    });

    return element;
  },
};
