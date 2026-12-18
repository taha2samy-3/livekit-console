# Manual accessibility pass (P1-20)

> الـ axe في الـ CI بيمسك المشاكل اللي تتقاس آليًا (contrast، و labels، و ARIA، و landmarks). الـ checklist دي للحاجات اللي محتاجة إنسان وقارئ شاشة، حسب [14-testing.md](14-testing.md): **NVDA (Windows)** و **VoiceOver (macOS)** و **Chrome vision deficiency emulation**، قبل نهاية كل phase.
> كل بند يتعلّم بـ ✔ أو يتكتب جنبه المشكلة. أي مشكلة تتفتح لها issue بـ label `a11y`.

**التجهيز:** `pnpm dev` (أو staging). سجّل دخول بـ `operator`. كرّر كل جدول **بالعربي (RTL)** و **بالإنجليزي**، وفي ثيم `light` و `contrast`.

## 1. كل الشاشات (Overview، و Rooms، و Room، و Sessions، و Session، و Where is، و Audit، و Platform)

| # | الاختبار | النتيجة |
|---|---|---|
| 1 | Tab فقط (من غير ماوس): كل عنصر تفاعلي بيتوصل له بترتيب منطقي (بيتبع الترتيب البصري، وفي RTL من اليمين) | |
| 2 | الـ focus ظاهر دايمًا (outline واضح، حتى في `contrast`) | |
| 3 | أول Tab بيوصل لـ "Skip to content" وبيشتغل | |
| 4 | عنوان الصفحة (h1) بيتقرا أول ما الصفحة تتفتح، والـ `<title>` بيتغير | |
| 5 | الـ landmarks (banner، و navigation، و main) بتتقرا بأسماء مفهومة | |
| 6 | الجداول بتتقرا بـ headers صح (القارئ بيقول اسم العمود مع كل خلية) | |

## 2. التحديث الحي (Rooms و Room)

| # | الاختبار | النتيجة |
|---|---|---|
| 7 | لما room جديدة تظهر، القارئ **مبيقاطعش** اللي بيقراه (`aria-live=polite` مش `assertive`) | |
| 8 | مؤشر "Live / Reconnecting" بيتقرا كنص، مش لون بس | |
| 9 | بعد تحديث الجدول، الـ focus مبيتنقلش من مكانه | |

## 3. الـ Dialogs والـ drawer (New room، و End room، و Remove participant، و Participant drawer)

| # | الاختبار | النتيجة |
|---|---|---|
| 10 | عند الفتح: الـ focus بيروح جوا، واسم الـ dialog بيتقرا | |
| 11 | Tab بيلف جوا الـ dialog بس (focus trap)، و Esc بيقفل | |
| 12 | عند القفل: الـ focus بيرجع للزرار اللي فتحه | |
| 13 | رسالة الخطأ في الفورم بتتقرا لما تظهر (`role=alert`) والحقل متعلّم `aria-invalid` | |
| 14 | الـ drawer بيفتح من ناحية `end` (يسار في RTL) والـ Esc بيقفله | |

## 4. الأفعال (mute، و kick، و save)

| # | الاختبار | النتيجة |
|---|---|---|
| 15 | زرار الـ mute بيتقرا بحالته ("Mute Camera" / "Unmute Camera") | |
| 16 | نتيجة الفعل (toast) بتتقرا من غير ما الـ focus يتحرك | |
| 17 | زرار فيه spinner بيتقرا إنه مشغول (`aria-busy`) | |

## 5. Sessions (الـ presence bars و الـ timeline)

| # | الاختبار | النتيجة |
|---|---|---|
| 18 | المعلومة في الـ bars متقراش باللون بس: كل حالة ليها نمط (solid / striped / dotted) ونص بديل | |
| 19 | الـ timeline بتتقرا كقايمة مرتبة بالوقت | |

## 6. Chrome vision deficiency emulation

DevTools ← Rendering ← "Emulate vision deficiencies". جرّب: **Protanopia** و **Deuteranopia** و **Tritanopia** و **Achromatopsia** و **Blurred vision**.

| # | الاختبار | النتيجة |
|---|---|---|
| 20 | حالات الـ status (live، و recording، و ok، و warn، و error) لسه مفهومة من الأيقونة والنص | |
| 21 | الأنماط في الـ presence bars لسه متفرقة | |
| 22 | الـ charts في Overview (Okabe-Ito) لسه مقروءة | |
| 23 | Blurred vision: النص الأساسي لسه مقروء بحجم 200% zoom من غير ما الـ layout يتكسر | |

## 7. الثيمات واللغة

| # | الاختبار | النتيجة |
|---|---|---|
| 24 | `contrast`: كل الحدود واضحة، ومفيش خلفيات خفيفة بتخفي نص | |
| 25 | `prefers-reduced-motion`: مفيش animation مش ضروري | |
| 26 | تبديل اللغة بيغيّر `lang` و `dir`، والقارئ بيبدّل النطق (نص عربي بالصوت العربي) | |
| 27 | الـ IDs والأرقام (LTR) جوا جملة عربي بتتقرا بترتيب صح | |

---
**النتيجة:** التاريخ: ____ | القارئ والمتصفح: ____ | عدد المشاكل: ____ | issues: ____

## Phase 2: الشاشات الجديدة (Egress، و Recordings، و Ingress، و Storage، و Tokens، و Playground، و Webhooks، و Telephony، و Agents، و Event log، و Project settings، و Platform → Telemetry)

> بتتعمل في الـ manual pass قبل قفل Phase 2. الـ axe في الـ CI بيغطيها آليًا (`e2e/tests/a11y.spec.ts`).

| # | الاختبار | النتيجة |
|---|---|---|
| P2-1 | ⌘K / Ctrl+K بيفتح لوحة الأوامر، والقارئ بيقرا اسمها، والأسهم بتتنقل والاختيار الحالي بيتقرا (`aria-activedescendant`)، و Esc بيقفل والـ focus بيرجع | |
| P2-2 | التابات (Telephony و Agents) بتتنقل بالأسهم، والتاب الحالي بيتقرا "selected" | |
| P2-3 | خطوات الـ Test call بتتقرا لما تتغير (`aria-live=polite`) من غير ما تقاطع | |
| P2-4 | الـ secret اللي بيظهر مرة واحدة (stream key، و token) فيه تحذير بيتقرا، وزرار النسخ بيقول "Copied" | |
| P2-5 | فلاتر الـ Event log: كل select و input ليه اسم مسموع، وزرار "شيل الفلتر" بيقول هو بيشيل إيه | |
| P2-6 | الـ drawer بتاع تفاصيل الحدث بيفتح من `end` ورابط "Open trace" بيتقرا إنه بيفتح في تاب جديد | |
| P2-7 | الأرقام والـ IDs والروابط بتتقرا LTR صح جوه الصفحات العربي (`bdi`/`dir=ltr`) | |
| P2-8 | حالة الـ agent health وحالة الـ ingress بتتقرا كنص مش لون بس | |
