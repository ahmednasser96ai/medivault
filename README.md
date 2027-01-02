# Doctor House

تطبيق طبي عائلي كامل (ثنائي اللغة **عربي RTL ↔ إنجليزي LTR**) لإدارة وأرشفة الروشتات والتحاليل والأشعة ومنبّهات الأدوية الصوتية وتقارير **PDF** المباشرة — يعمل على **كل التليفونات** (Android، iPhone/iOS، والكمبيوتر) و**أوفلاين بالكامل**.

---

## 📦 الملفات الرئيسية
- **تطبيق Android النهائي (`v3.0.0`، `238 KB`):** [`download/Doctor-House.apk`](./download/Doctor-House.apk)
  - يحتوي على **كل ملفات التطبيق مدمجة داخله** (`assets/www/`) مع ثيم `NoActionBar` صريح → **يفتح فوراً أوفلاين وبدون أي شريط متصفح أو URL أو HTML فوق** على جميع هواتف أندرويد (Android 7.0 – Android 15)!
  - يتضمّن منبّهات **`AlarmManager.setAlarmClock()`** الحقيقية (يرنّ الجرس ويهتز الموبايل حتى والتطبيق مغلق أو الشاشة مقفولة أو بعد إعادة التشغيل)، كاميرا مباشرة، مشاركة وحفظ ملفات `.pdf` و`.ics` و`.json`، وخيار **حماية الشاشة (`FLAG_SECURE`)**.
- **النسخة المباشرة (Web / PWA):** https://ahmednasser96ai.github.io/medivault/
  - على **iPhone / iPad**: افتح الرابط من **Safari ← Share ← Add to Home Screen** (تظهر الشاشة كاملة بدون شريط Safari!) ثم اضغط **«تصدير كل مواعيد الأدوية للتقويم (.ics)»** ليرنّ المنبه يومياً على iOS.

## 📄 تقارير PDF مباشرة (بدون Excel فقط!)
- تم بناء محرّك PDF 1.4 أوفلاين بالكامل في [`pdf.js`](./pdf.js) يرسم **خط عربي RTL وإنجليزي LTR متناسق 100%** بدون أي مكتبات خارجية أو حروف مقطّعة:
  - **بطاقة الطبيب / الطوارئ:** زر **«حفظ PDF»** يولّد ملف `.pdf` مباشر.
  - **فرد معيّن أو سجل فردي:** زر **«PDF»** على بطاقة الفرد وعلى كل سجل (يدمج **صورة الروشتة/التحليل** داخل ملف الـ PDF!).
  - **السجل الموحّد:** زر **«PDF»** بجانب **«CSV»** (لتصدير الفلتر الحالي).
  - **الإعدادات:** زر **«تصدير تقرير العيلة كملف PDF مباشر»** (ملف PDF متعدد الصفحات لكل أفراد العيلة!).

## 🔒 التشديد الأمني (Zero-Vulnerability Architecture)
- **تأمين قاعدة البيانات ([`firestore.rules`](./firestore.rules)):** عزل تام لكل عائلة عبر `/families/{familyId}` و`memberUids` + رموز دعوة سرية عشوائية غير قابلة للاستعراض في `/invites/{code}` + ثبات `ownerId` و`familyId`.
- **تشفير رمز PIN بـ PBKDF2-SHA256** مع `salt` عشوائي لكل جهاز (`10,000` دورة) + حظر 30 ثانية بعد 5 محاولات خاطئة + إعادة قفل تلقائي بعد دقيقة في الخلفية.
- **حماية CSV من Formula Injection (CWE-1236)** + فحص صارم لملفات الاستيراد (`isSafeDataUrl` + منع Prototype Pollution).
- **CSP صارمة** (بدون inline scripts) + `referrer: no-referrer` + إزالة كل `alert`/`confirm`/`prompt` الأصلية.
- **حماية Android APK:** `allowBackup="false"`، `usesCleartextTraffic="false"`، `allowFileAccess=false`، قائمة بيضاء صارمة في `shouldInterceptRequest()`، تحقق `isTrustedOrigin()` على كل دوال الـ JS Bridge، التحقق من Broadcast Actions في `BootReceiver`، حذف تلقائي لملفات الكاش المؤقتة الأقدم من 24 ساعة، ومفتاح **حماية الشاشة من التصوير (`FLAG_SECURE`)**.

## 🛠️ إعادة بناء تطبيق Android APK
```bash
cd android && chmod +x build.sh && ./build.sh
```
