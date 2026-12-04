# إشعارات مكوّنات الطرف الثالث — سِتر 1.0.0

يشمل مثبّت سِتر ملفات محرّكات VPN جاهزة للتشغيل حتى لا يضطر المستخدم إلى تثبيت
WireGuard أو OpenVPN يدويًا. تبقى هذه المكوّنات مملوكة لأصحابها وتخضع لتراخيصها
الخاصة، ولا يغيّر ترخيص سِتر (MIT) من تلك الحقوق.

## 1. WireGuard for Windows 1.1.1 (amd64)

- الملفات: `wireguard/wireguard.exe`، `wireguard/wg.exe`
- المصدر: https://git.zx2c4.com/wireguard-windows/
- الحزمة الثنائية: https://download.wireguard.com/windows-client/wireguard-amd64-1.1.1.msi
- الترخيص: MIT — النص الكامل في `wireguard/COPYING`
- ملاحظة: مشغّل WireGuardNT مضمّن داخل `wireguard.exe`، ويُثبَّت عند أول إنشاء نفق.

## 2. OpenVPN Community 2.6.19 (amd64)

- الملفات: `openvpn/openvpn.exe`، `openvpn/tapctl.exe`، وملفات DLL المرافقة
- المصدر: https://github.com/OpenVPN/openvpn/tree/v2.6.19
- الحزمة الثنائية: https://swupdate.openvpn.org/community/releases/OpenVPN-2.6.19-I001-amd64.msi
- الترخيص: GPL-2.0 مع استثناء ربط OpenSSL — النص الكامل في `openvpn/LICENSE-openvpn.txt`
  والنص العام في `GPL-2.0.txt`
- مكوّنات مرتبطة داخل الحزمة نفسها: OpenSSL وLZO وLZ4 وPKCS#11 Helper؛ تفاصيل
  تراخيصها مذكورة داخل `openvpn/LICENSE-openvpn.txt`.
- يُشغَّل المحرّك بالخيارين `--windows-driver tap-windows6 --disable-dco`.

## 3. tap-windows6 9.27.0 (amd64)

- الملفات: `openvpn/tap/OemVista.inf`، `openvpn/tap/tap0901.sys`، `openvpn/tap/tap0901.cat`
- المصدر: https://github.com/OpenVPN/tap-windows6
- الحزمة الثنائية: https://github.com/OpenVPN/tap-windows6/releases/download/9.27.0/dist.win10.zip
- الترخيص: GPL-2.0 — النص الكامل في `openvpn/LICENSE-tap-windows6.txt`.
  تتضمّن ملفات المشغّل شيفرة من Microsoft WDK وتخضع لاستثناء نظام المكتبات المذكور
  في الترخيص.
- يُثبَّت المشغّل تلقائيًا عبر `pnputil /add-driver` عند أول اتصال OpenVPN. المشغّل
  موقّع من Microsoft/OpenVPN، ولا يحتاج إعادة تشغيل على الأنظمة المدعومة.

## عرض المصدر (Source Offer)

تتوفّر الشيفرة المصدرية للمكوّنات المذكورة أعلاه من الروابط الرسمية المدرجة،
وهي روابط دائمة يتيحها أصحاب المشاريع. عند نشر نسخة معدّلة من أي مكوّن يجب
إتاحة المصدر المقابل وفق شروط ترخيصه. لا يحتوي سِتر على أي تعديل على ملفات
هذه المحرّكات؛ تُنسخ كما هي من الحزم الرسمية.

## التحقق من السلامة

توجد البصمات (SHA-256) للملفات الثنائية في `SHA256SUMS.txt` داخل مجلد
`vendor/engines` وفي تقرير التسليم. يمكن للمستخدم التحقق منها عبر:

```powershell
Get-FileHash .\resources\engines\wireguard\wireguard.exe -Algorithm SHA256
```
