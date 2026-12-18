# 18 — دليل التنفيذ للـ AI Model

> الملف ده موجّه للـ AI model (أو أي مطوّر) اللي هينفّذ الخطة. **اقراه بالكامل قبل أول سطر كود.**

## 1. ترتيب القراءة الإلزامي
1. [00-scope-and-principles.md](00-scope-and-principles.md): **الحدود**. أي تعارض، الملف ده هو اللي بيكسب.
2. [17-decisions.md](17-decisions.md): القرارات. **متغيّرش قرار Accepted** من غير ما تسأل.
3. [16-roadmap.md](16-roadmap.md): المهام بالترتيب.
4. باقي الملفات حسب المهمة (كل مهمة فيها رابط المرجع).

## 2. قواعد لا تُكسر (Hard rules)
| # | القاعدة |
|---|---|
| R1 | **متعدّلش LiveKit** (لا كود ولا config) من جوه الـ Console. أي تعديل config مطلوب يتوثّق كتعليمات GitOps. |
| R2 | **كل منطق الأعمال في `server/src/services/`.** الـ REST والـ MCP والـ jobs بينادوا الـ services، ومفيش منطق في الـ routes. |
| R3 | **كل service method بياخد `actor` و `project`** وأول حاجة بيعملها `assertPermission`. |
| R4 | **كل mutation بيكتب audit** (نجاح أو فشل أو رفض). |
| R5 | **مفيش secret في المتصفح ولا في الـ logs ولا في الـ audit ولا في الـ DB** (الـ DB فيها references بس، إلا الـ session tokens المتشفرة). |
| R6 | **أسماء الـ rooms في الـ API والـ UI والـ MCP من غير prefix.** الـ prefix بيتضاف ويتشال في helper واحد (`roomScope.ts`) بس. |
| R7 | **مفيش لون hex أو `left`/`right` في الـ components.** tokens و logical properties بس. |
| R8 | **مفيش نص hardcoded في الـ UI.** كله في `ar.json` و `en.json`. |
| R9 | **متخمّنش أسماء metrics، أو حقول webhooks، أو methods في LiveKit.** ارجع لـ protobufs (`github.com/livekit/protocol`) أو `/metrics` الفعلي أو types الـ SDK، ولو مش متأكد اكتب TODO وسؤال في الـ PR. |
| R10 | **Cloud-only features** ([04](04-livekit-capabilities.md)) **متتعملش** إلا بـ feature flag بعد اختبار على الـ OSS. |
| R11 | **AI Flow Builder ([15](15-optional-flow-builder.md)) متتنفذش** من غير موافقة صريحة (ADR-009). |
| R12 | **متغيّرش migration اتعملها merge.** اعمل migration جديدة. |
| R13 | **ممنوع PromQL حر أو SQL حر من المستخدم أو الـ MCP.** named queries و structured query builder بس. |

## 3. طريقة الشغل
- **مهمة واحدة = PR واحد** (أو أقل). عنوان الـ PR فيه الـ ID: `P1-12: participant mute/kick`.
- **Thin vertical slices:** DB و service و API و UI و tests لنفس الـ feature مع بعض، مش كل الـ backend الأول.
- **Tests قبل أو مع الكود:** الـ permission matrix و cross-project tests بيتحدّثوا تلقائي مع كل endpoint جديد.
- **كل PR فيه:** screenshots للـ UI (light و dark و ar و en)، و نتيجة axe، و تحديث الـ docs لو حاجة اتغيرت.
- **لو لقيت تعارض بين الوثائق والواقع** (API في LiveKit مختلف، أو حقل مش موجود): **وقّف، ووثّق الاختلاف في `doc/CHANGELOG.md`، واسأل**. متكملش بتخمين.

## 4. Checklists سريعة

### Endpoint جديد
- [ ] zod schema في `packages/shared`
- [ ] service method (actor، و project، و permission، و audit)
- [ ] route (REST) + لو مناسب MCP tool بنفس الـ service
- [ ] الـ permission اتضاف لجدول `permissions.ts` و للـ matrix test
- [ ] cross-project test
- [ ] OpenAPI اتحدّث تلقائي

### شاشة جديدة
- [ ] route بـ URL state
- [ ] loading و empty و error و success
- [ ] permissions (إخفاء)
- [ ] 4 themes × RTL/LTR screenshots
- [ ] axe + keyboard test
- [ ] الترجمة (ar و en)

## 5. Glossary سريع
| المصطلح | المعنى |
|---|---|
| Connection | LiveKit cluster (URL و keys) |
| Project | مساحة عمل (tenant)، و room prefix، و Keycloak group |
| Actor | مين بيعمل الطلب (من cookie أو Bearer) |
| Service Layer | منطق الأعمال المشترك بين REST و MCP و jobs |
| Raw event | webhook زي ما جه |
| Wide event | event عريض لكل وحدة شغل (room session، و participant session، و call…) |
| Deprovision | طرد شخص اتشال من Keycloak من الـ Console ومن الـ rooms |
| BFF | Backend-for-Frontend |
| OSS | LiveKit self-hosted (open source) |
