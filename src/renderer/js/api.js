/* جسر الاتصال مع العملية الرئيسية */

export async function call(method, args = {}) {
  if (!window.sitr) throw new Error('جسر التطبيق غير متاح');
  const response = await window.sitr.invoke(method, args);
  if (!response || response.ok !== true) {
    throw new Error(response?.error || 'فشل تنفيذ الطلب');
  }
  return response.value;
}

export function on(type, callback) {
  if (!window.sitr) return () => {};
  return window.sitr.on(type, callback);
}

export const platform = window.sitr?.platform || 'win32';
export const versions = window.sitr?.versions || {};
