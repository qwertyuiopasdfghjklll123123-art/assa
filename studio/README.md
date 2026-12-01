# استوديو الفيديو بالذكاء الاصطناعي (Video Studio)

موقع يصنع فيديوهات موشن جرافيك ترويجية:
1. **اكتب فكرتك** ← Claude يكتب السيناريو (المشاهد، العناوين، المميزات، الأسعار، الختام، ونص التعليق الصوتي).
2. **اختر الستايل والمقاس**: زجاجي، أبيض أنيق، نيون داكن، حبر وورق · ريلز 9:16 / مربع / 16:9 · ألوانك.
3. **عدّل المشاهد** وارفع اللوغو وصور المنتجات.
4. **ارفع الصوت** (تعليق صوتي أو موسيقى): نكتشف الوقفات بين الجمل ونوزّع المشاهد عليها تلقائياً.
5. **معاينة مباشرة** ثم **إنشاء MP4** (يُرسم على السيرفر إطاراً بإطار ويُدمج مع الصوت).

## التشغيل
```bash
npm install
npx playwright install --with-deps chromium   # متصفح الرسم
sudo apt-get install -y ffmpeg
export ANTHROPIC_API_KEY=...                  # لكتابة السيناريو بالذكاء الاصطناعي (بدونه يُستخدم قالب جاهز)
node server.mjs                               # http://localhost:8787
```
متغيرات اختيارية: `PORT` (افتراضي 8787)، `CHROMIUM_PATH` (مسار متصفح Chromium موجود مسبقاً).

## النشر
يحتاج سيرفر VPS (وليس استضافة مشتركة) فيه Node.js 20+ و ffmpeg و Chromium. مدة الرسم تقريباً 3–6 دقائق لفيديو 20 ثانية بـ 30 إطار.

## الملفات
- `server.mjs`: الـ API (كتابة السيناريو، رفع الملفات وتحليل الصوت، طابور الرسم)
- `ai.mjs`: كتابة السيناريو بـ Claude (`claude-opus-5-5`) بمخرجات JSON منظّمة، مع تحويل تلقائي لنموذج بديل إذا رُفض الطلب، وقالب احتياطي بدون مفتاح
- `public/index.html`: واجهة الاستوديو
- `public/engine.js` + `public/player.html`: محرك الأنميشن (كل إطار دالة للزمن `seek(t)`) يُستخدم للمعاينة وللرسم

## كتابة السيناريو بـ PHP (DeepSeek أو NVIDIA)
ملف `php/script.php` بديل لـ `/api/script` يشتغل على أي استضافة PHP (مثل Hostinger) ويرجّع JSON بنفس شكل السيناريو.

1. ارفع مجلد `php/` لاستضافتك (مثلاً `https://your-domain.com/studio/`).
2. ضع المفتاح كمتغير بيئة على السيرفر (أفضل) أو داخل `config.php` على السيرفر فقط — لا ترفعه لـ git:
   - DeepSeek: `AI_PROVIDER=deepseek` و `DEEPSEEK_API_KEY=...` (النموذج الافتراضي `deepseek-chat`)
   - NVIDIA: `AI_PROVIDER=nvidia` و `NVIDIA_API_KEY=...` (النموذج الافتراضي `meta/llama-3.3-70b-instruct`، غيّره بـ `NVIDIA_MODEL`)
3. في `public/config.js` غيّر `scriptApi` إلى رابط الملف: `https://your-domain.com/studio/script.php`
4. (اختياري) `STUDIO_ALLOW_ORIGIN=https://رابط-الاستوديو` حتى لا يستخدم الملف موقع غيرك.

الطلب: `POST {"description": "...", "seconds": 20, "language": "ar", "provider": "deepseek|nvidia"}`
الرد: `{"source": "ai"|"template", "provider": "...", "note"?: "...", "script": {"brand", "style", "colors", "scenes": [...]}}`

يتحقق من الـ JSON ويصلّحه (يحذف المشاهد غير الصالحة، يصحّح الألوان، يقص النصوص الطويلة)، وإذا ما في مفتاح أو فشل الاتصال يرجّع قالباً جاهزاً بدل الخطأ. فيه حد 20 طلب بالساعة لكل IP لحماية مفتاحك.
