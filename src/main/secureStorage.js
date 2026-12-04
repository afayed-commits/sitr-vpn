'use strict';

/**
 * تشفير أسرار التطبيق (كلمات سر الخوادم/الوكيل) قبل حفظها على القرص.
 *
 * في بيئة Electron يستخدم `safeStorage` (DPAPI على Windows): المفتاح مربوط
 * بالجهاز وحساب المستخدم، فلا يمكن فك التشفير إلا على نفس الجهاز ونفس الحساب.
 * خارج Electron (اختبارات node العادية) لا يوجد safeStorage، فيُمرَّر النص
 * كما هو مع تحذير واضح في السجل — هذا مسار احتياطي للاختبار فقط، وليس وضع
 * تشغيل حقيقيًا (التطبيق يعمل على Windows داخل Electron فقط).
 *
 * الصيغة المخزنة: `enc:v1:<base64>`، والقيمة الفارغة تبقى فارغة.
 * القيم القديمة بلا بادئة تُعامَل كنص عادي (مسار الترحيل) وتُشفَّر عند التحميل.
 */

const ENCRYPTED_PREFIX = 'enc:v1:';

// القناع الذي يظهر للواجهة بدل كلمة السر الحقيقية. إذا عاد هذا القناع نفسه
// في طلب تحديث، يُعامَل كـ «لم تتغير» ولا يُستبدل بكلمة السر المخزنة.
const PASSWORD_MASK = '••••••••';

let injectedSafeStorage = null;
let injectedLogger = null;
let fallbackWarned = false;

/**
 * حقن safeStorage مزيّف و/أو مسجّل في الاختبارات. في التطبيق الحقيقي تُستدعى
 * مرة واحدة من main.js قبل تحميل المتجر.
 */
function configureSecureStorage({ safeStorage, logger } = {}) {
  if (safeStorage !== undefined) injectedSafeStorage = safeStorage;
  if (logger !== undefined) injectedLogger = logger;
}

function resolveSafeStorage() {
  if (injectedSafeStorage) return injectedSafeStorage;
  try {
    // في عملية node العادية تُرجع حزمة electron مسارًا نصيًا لا كائن API،
    // لذلك نتحقق من النوع قبل استخدام safeStorage.
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.safeStorage) return electron.safeStorage;
  } catch {
    /* خارج Electron */
  }
  return null;
}

function warnOnce(message) {
  if (fallbackWarned) return;
  fallbackWarned = true;
  if (injectedLogger && typeof injectedLogger.warn === 'function') {
    injectedLogger.warn('security', message);
  } else if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn(`[sitr] ${message}`);
  }
}

function isEncryptionAvailable() {
  const storage = resolveSafeStorage();
  if (!storage) return false;
  try {
    return typeof storage.isEncryptionAvailable === 'function'
      ? storage.isEncryptionAvailable()
      : true;
  } catch {
    return false;
  }
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX);
}

function encryptSecret(plain) {
  if (plain === undefined || plain === null || plain === '') return '';
  const text = String(plain);
  const storage = resolveSafeStorage();
  if (!storage) {
    warnOnce('safeStorage غير متاح — كلمات السر ستُحفظ بنص عادي (اختبارات node أو خارج Electron)');
    return text;
  }
  try {
    const encrypted = storage.encryptString(text);
    if (!encrypted || !encrypted.length) return '';
    return `${ENCRYPTED_PREFIX}${Buffer.from(encrypted).toString('base64')}`;
  } catch (error) {
    warnOnce(`فشل تشفير كلمة السر — ستُحفظ بنص عادي: ${error?.message || error}`);
    return text;
  }
}

function decryptSecret(stored) {
  if (stored === undefined || stored === null || stored === '') return '';
  const text = String(stored);
  if (!isEncrypted(text)) return text; // قيمة قديمة بلا تشفير — مسار الترحيل
  const storage = resolveSafeStorage();
  if (!storage) {
    warnOnce('safeStorage غير متاح — تعذّر فك تشفير كلمة سر مخزنة');
    return '';
  }
  try {
    return storage.decryptString(Buffer.from(text.slice(ENCRYPTED_PREFIX.length), 'base64'));
  } catch {
    return '';
  }
}

module.exports = {
  ENCRYPTED_PREFIX,
  PASSWORD_MASK,
  configureSecureStorage,
  isEncryptionAvailable,
  isEncrypted,
  encryptSecret,
  decryptSecret,
};
