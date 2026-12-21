# زيارات (Ziyarat) — Jeddah Tech Companies Job Search PWA

تطبيق ويب تقدمي (PWA) شخصي بواجهة عربية RTL (متجاوب للجوال أولاً ثم اللابتوب، مع الوضعين الفاتح والداكن) لاكتشاف شركات التقنية في جدة، الاتصال بها، زيارتها، الاستفسار عن وظائف هندسة البرمجيات، والمتابعة المستمرة — بتكلفة **صفر** على Cloudflare Workers + D1.

---

## المعمارية والتقنيات
- **Frontend:** React 19 + Vite + TypeScript + Tailwind CSS v4 (PWA مع Service Worker وحفظ المسودات محلياً عند انقطاع الإنترنت).
- **Backend:** Hono على Cloudflare Workers مع Static Assets (`@cloudflare/vite-plugin`).
- **Database:** Cloudflare D1 (SQLite) مع Migrations وفهارس للأداء والالتزام بحدود الباقة المجانية (10ms CPU، دفعات استيراد 25 صفاً، استعلامات مفهرسة ومُرقّمة).
- **Security:** Cloudflare Access (Zero Trust) مع تحقق JWT (`RS256` عبر Web Crypto) لإيميلك فقط. المسار الوحيد المستثنى هو `/cv/:token` (رابط عشوائي طويل قابل للإلغاء).

---

## 1. تشغيل الجامع المحلي (Local Collector)
يجمع الجامع بيانات جدة من **Overture Maps** (ويدمج اختيارياً الشركات التقنية من `collector/source_t.csv`)، مع تطبيع العربية، تصنيف أرقام الهاتف السعودية (`+966` + نوع الرقم: `mobile` / `landline` / `unified` / `toll_free`)، إزالة التكرار، وإسقاط المواقع خارج جدة:

```bash
# تحميل بيانات Overture Maps لأول مرة (أو استخدام الملف المحمّل مسبقاً)
uvx overturemaps download --bbox=39.05,21.30,39.40,21.85 -f geojson --type=place -o collector/jeddah_places.geojson

# توليد ملف companies.csv النظيف والموحّد
python3 collector/collect_jeddah.py
```

### مصادر بيانات مفتوحة وحلول البحث بدون Scraping لـ Google/LinkedIn
- **Overture Maps** (CDLA-Permissive / ODbL): المصدر الأساسي في `collect_jeddah.py`.
- **OpenStreetMap Overpass API** (ODbL 1.0): استعلام `office=it` و`office=company` في جدة مجاناً.
- **Wikidata SPARQL** (CC0 1.0): الشركات التقنية الكبرى في جدة (`Q374365`).
- **محركات البحث بشكل قانوني (مجاني):**
  - داخل صفحة كل شركة توجد أزرار بحث سريعة بضغطة واحدة (Google Search / LinkedIn) مع أداة **«لصق نص»** لاستخراج الرقم والإيميل والسجل التجاري فوراً.
  - للاكتشاف الآلي عبر محركات البحث بدون Scraping: يمكن استخدام **Brave Search API** (خطة مجانية 2,000 استعلام/شهر) أو **Tavily API** (1,000 استعلام/شهر مجاناً) أو **SearXNG** ذاتي الاستضافة.

---

## 2. التشغيل المحلي (Local Development)
```bash
npm install
npm run db:migrate:local
npm run dev
```
- يعمل التطبيق محلياً على `http://localhost:5173` مع محاكاة كاملة لـ Worker وD1.
- في بيئة التطوير المحلية (`localhost`) يتم تجاوز التحقق من Cloudflare Access تلقائياً ما لم يتم ضبط `CF_ACCESS_TEAM_DOMAIN`.

---

## 3. النشر على Cloudflare Workers + D1 (النسخة المجانية)

### أ) تسجيل الدخول وإنشاء قاعدة D1
```bash
npx wrangler login
npx wrangler d1 create ziyarat-db
```
انسخ `database_id` الناتج وضعه في [wrangler.jsonc](wrangler.jsonc) مكان `REPLACE_WITH_D1_DATABASE_ID`.

### ب) تطبيق Migrations على الإنتاج
```bash
npm run db:migrate:remote
```

### ج) إعداد Cloudflare Access (حماية لإيميلك فقط)
1. من لوحة **Cloudflare Zero Trust → Access → Applications → Add an application → Self-hosted**:
   - **Application domain:** نطاق التطبيق (مثل `ziyarat.yourdomain.com` أو `ziyarat.<subdomain>.workers.dev`).
   - **Policy (Allow):** `Emails` = إيميلك فقط.
2. أضف تطبيقاً/مساراً ثانياً للاستثناء الوحيد:
   - **Path:** `/cv/*`
   - **Policy (Bypass):** `Everyone` (حتى يتمكن مسؤولو التوظيف من فتح رابط سيرتك العشوائي بدون تسجيل دخول).
3. انسخ **Application Audience (AUD) Tag** و**Team Domain** (`<team>.cloudflareaccess.com`) واضبطها كمتغيرات/أسرار في Worker:
```bash
npx wrangler secret put CF_ACCESS_TEAM_DOMAIN
npx wrangler secret put CF_ACCESS_AUD
npx wrangler secret put ALLOWED_EMAIL
```

### د) النشر
```bash
npm run deploy
```

---

## 4. إعداد حصص Google Cloud Console وتنبيه الميزانية (للمرحلة 3)
التطبيق يحمي نفسه داخلياً عبر جدول `api_usage` (بتوقيت US Pacific)، ويجب ضبط نفس الحدود في Google Cloud Console لضمان **تكلفة صفر**:
1. أنشئ **مفتاحين منفصلين**:
   - **Browser Key:** مقيد بـ HTTP Referrer (دومين تطبيقك فقط) ومقيّد بـ **Maps JavaScript API** فقط.
   - **Server Key:** مقيّد بـ **Places API (New)** فقط، ويُحفظ عبر `npx wrangler secret put GOOGLE_PLACES_API_KEY`.
2. من **APIs & Services → Quotas & System Limits**:
   - **Maps JavaScript API — Map loads:** `100 / day`
   - **Places API (New) — Text Search:** `30 / day`
   - **Places API (New) — Place Details:** `30 / day` (وحد شهري 900 في التطبيق)
   - **جميع طرق Places الأخرى (Autocomplete, Nearby Search, Photos, إلخ):** `0 / day`
3. من **Billing → Budgets & alerts**:
   - أنشئ تنبيه ميزانية بمبلغ **$1** مع إشعارات عند 50% و90% و100%.

---

## 5. النسخ الاحتياطي قبل أي Migration
**دائماً** خذ نسخة احتياطية قبل تشغيل أي Migration جديد على الإنتاج:
```bash
# نسخة SQL كاملة من Cloudflare D1
npx wrangler d1 export ziyarat-db --remote --output=backup-$(date +%Y%m%d).sql
```
ويمكنك أيضاً تنزيل نسخة JSON كاملة أو استعادتها في أي وقت من شاشة **الإعدادات ← النسخ الاحتياطي الكامل**.

---

## الإسناد (Attribution)
© Overture Maps Foundation, [overturemaps.org](https://overturemaps.org)
