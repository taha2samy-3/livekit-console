# 00 — النطاق والمبادئ الأساسية

> اقرا الملف ده **قبل أي ملف تاني**. أي حاجة في باقي الملفات تتعارض معاه، الملف ده هو اللي بيكسب.

## 1. إحنا بنبني إيه؟ (جملة واحدة)

**Console بواجهة رسومية بيتحكم في LiveKit self-hosted موجود ومتشغّل على Kubernetes**، وتسجيل الدخول فيه بـ Keycloak (OIDC).

## 2. إحنا مش بنبني إيه؟

| مش بنبني | ليه |
|---|---|
| LiveKit نفسه، أو أي media server | LiveKit موجود ومتشغّل. الـ Console **client** ليه وبس. |
| تعديل في كود LiveKit أو الـ config بتاعه من جوه الـ Console | الـ config بيتغيّر بـ GitOps/Helm، مش من الـ Console. |
| نظام users و passwords | Keycloak هو المسؤول الوحيد عن الهوية. |
| تطبيق اجتماعات للعملاء | الـ Console أداة إدارة. فيه Playground للاختبار بس. |
| AI agent | الـ Console **مش محتاج agent** عشان يشتغل. (الـ Flow Builder ملحق اختياري، شوف [15-optional-flow-builder.md](15-optional-flow-builder.md).) |
| Billing | ممكن نعرض usage بس، من غير فواتير. |

## 3. الـ Console بيتعامل مع LiveKit إزاي؟ (القاعدة الذهبية)

الـ Console بيستخدم **3 قنوات بس**، ومفيش أي طريقة تانية:

1. **LiveKit Server APIs** (Twirp/HTTP) بـ API key و secret: عشان يقرا ويتحكم (rooms، participants، egress، ingress، SIP، agent dispatch).
2. **LiveKit Webhooks**: LiveKit بيبعت أحداث للـ Console (room بدأت، participant دخل، ...).
3. **Prometheus metrics** من LiveKit: عشان أرقام الأداء والـ health.

```
          ┌──────────── Console ────────────┐
Browser ⇄ │ Frontend ⇄ Backend ⇄ Postgres    │
          └──────┬───────────▲───────▲──────┘
                 │ APIs      │Webhooks│Metrics
                 ▼           │       │
          ┌──────────── LiveKit (موجود) ─────┐
          │ server · egress · ingress · sip  │
          └──────────────────────────────────┘
```

## 4. المبادئ (Principles)

| # | المبدأ | معناه العملي |
|---|---|---|
| P1 | **الـ Console أداة جانبية** | لو الـ Console وقع، كل الـ rooms والمكالمات تكمّل عادي. مفيش أي مسار media بيعدي على الـ Console. |
| P2 | **LiveKit هو مصدر الحقيقة للحالة اللحظية** | الـ Console ميخزنش "الـ rooms الشغالة" كحقيقة، بيسأل LiveKit. |
| P3 | **الـ Console هو مصدر الحقيقة للـ history والـ audit** | LiveKit OSS مبيحفظش history، فالـ Console بيبنيه من الـ webhooks. |
| P4 | **Keycloak هو مصدر الحقيقة للهوية والصلاحيات** | الـ Console ميخزنش مين عنده أنهي role. |
| P5 | **مفيش secrets في المتصفح** | نمط BFF، وcookie `HttpOnly`. |
| P6 | **الصلاحيات بتتأكد في الـ backend** | إخفاء زرار من الـ UI مش حماية. |
| P7 | **كل فعل بيغيّر حاجة يتسجل في الـ audit** | مين، إيه، إمتى، النتيجة. |
| P8 | **Accessibility جزء من التعريف "خلص"** | صفحة مش WCAG 2.2 AA = صفحة مش خلصانة. |
| P9 | **عربي و إنجليزي (RTL/LTR) من أول يوم** | مفيش نص hardcoded. |
| P10 | **Multi-tenant جاهز في التصميم** | كل بيانات ليها `project_id` من أول يوم. شوف [03-multi-tenancy.md](03-multi-tenancy.md). |

## 5. تعريف "خلص" (Definition of Done) لأي feature

- [ ] الصلاحية بتتأكد في الـ backend، و فيه test بيأكد إن الـ role الغلط بياخد `403`.
- [ ] الفعل متسجل في `audit_log`.
- [ ] الشاشة شغالة في Light و Dark، و RTL و LTR.
- [ ] axe = 0 violations، وكل حاجة شغالة بالكيبورد.
- [ ] الحالات الأربعة متعملة: loading، و empty، و error، و success.
- [ ] كل النصوص في ملفات الترجمة (ar و en).
- [ ] فيه test (unit أو integration) للمنطق الجديد.
- [ ] الـ project isolation متحترم (مفيش تسريب بيانات بين projects).
