/* تنسيق الأرقام والتواريخ والوحدات — عربي مع أرقام لاتينية واضحة */

const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const oneFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const twoFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });

export const num = (value, digits = 0) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (digits === 0) return intFmt.format(Math.round(n));
  if (digits === 1) return oneFmt.format(n);
  return twoFmt.format(n);
};

const BYTE_UNITS = [
  { limit: 1024, unit: 'B', ar: 'بايت' },
  { limit: 1024 ** 2, unit: 'KB', ar: 'كيلوبايت' },
  { limit: 1024 ** 3, unit: 'MB', ar: 'ميجابايت' },
  { limit: 1024 ** 4, unit: 'GB', ar: 'جيجابايت' },
  { limit: Infinity, unit: 'TB', ar: 'تيرابايت' },
];

export function bytes(value, digits = 1) {
  const n = Math.max(0, Number(value) || 0);
  let index = 0;
  while (index < BYTE_UNITS.length - 1 && n >= BYTE_UNITS[index].limit) index += 1;
  const divisor = index === 0 ? 1 : BYTE_UNITS[index - 1].limit;
  return {
    value: n / divisor,
    text: `${num(n / divisor, digits)} ${BYTE_UNITS[index].unit}`,
    unit: BYTE_UNITS[index].unit,
    arabic: BYTE_UNITS[index].ar,
  };
}

export const bytesText = (value, digits = 1) => bytes(value, digits).text;

export function rate(bps) {
  const value = Math.max(0, Number(bps) || 0);
  if (value < 1000) return { text: `${num(value)} bps`, value: 0, unit: 'bps' };
  if (value < 1e6) return { text: `${num(value / 1e3, 1)} Kbps`, value: value / 1e3, unit: 'Kbps' };
  return { text: `${num(value / 1e6, 2)} Mbps`, value: value / 1e6, unit: 'Mbps' };
}

export function duration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function durationText(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total < 60) return `${num(total)} ثانية`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h === 0) return `${num(m)} دقيقة`;
  return m ? `${num(h)} س ${num(m)} د` : `${num(h)} ساعة`;
}

const dateLongFmt = new Intl.DateTimeFormat('ar', {
  calendar: 'gregory',
  numberingSystem: 'latn',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

const dateShortFmt = new Intl.DateTimeFormat('ar', {
  calendar: 'gregory',
  numberingSystem: 'latn',
  day: '2-digit',
  month: 'short',
});

const timeFmt = new Intl.DateTimeFormat('ar', {
  calendar: 'gregory',
  numberingSystem: 'latn',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const weekdayFmt = new Intl.DateTimeFormat('ar', { weekday: 'short' });

export const dateLong = (value) => (value ? dateLongFmt.format(new Date(value)) : '—');
export const dateShort = (value) => (value ? dateShortFmt.format(new Date(value)) : '—');
export const timeShort = (value) => (value ? timeFmt.format(new Date(value)) : '—');
export const weekday = (value) => (value ? weekdayFmt.format(new Date(value)) : '');
export const dateTime = (value) => `${dateShort(value)} • ${timeShort(value)}`;

export function relative(value) {
  if (!value) return '—';
  const diff = Date.now() - new Date(value).getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return 'الآن';
  if (minutes < 60) return `قبل ${num(minutes)} دقيقة`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `قبل ${num(hours)} ساعة`;
  const days = Math.round(hours / 24);
  if (days < 30) return `قبل ${num(days)} يوم`;
  return dateShort(value);
}

export const percent = (part, total) => (total > 0 ? Math.min(100, (part / total) * 100) : 0);

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function latencyLevel(ms) {
  if (ms === null || ms === undefined || ms < 0) return 'none';
  if (ms < 70) return 'fast';
  if (ms < 160) return 'medium';
  return 'slow';
}

export function latencyText(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 0) return 'غير متاح';
  return `${num(ms)} ms`;
}

export const protocolLabel = (protocol) =>
  ({ wireguard: 'WireGuard', openvpn: 'OpenVPN', proxy: 'وكيل' })[protocol] || protocol;

export const protocolIcon = (protocol) =>
  ({ wireguard: 'zap', openvpn: 'lock', proxy: 'route' })[protocol] || 'server';
