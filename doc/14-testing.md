# 14 — استراتيجية الاختبار

| المستوى | الأداة | بيغطي | يجري امتى |
|---|---|---|---|
| Unit | Vitest | permissions، و prefix logic، و webhook → DB mapping، و validators، و formatters (RTL والأرقام) | كل PR |
| Integration | Vitest + **Testcontainers** (Postgres، و LiveKit server `--dev`، و Keycloak بـ realm import) | الـ services ضد LiveKit و Keycloak حقيقيين | كل PR |
| **Permission matrix** | مولّد تلقائي | **كل endpoint × كل role**: لازم يرجّع النتيجة المتوقعة من جدول [02 §3](02-auth-keycloak.md) | كل PR |
| **Cross-project** | Integration | user في project A ميقدرش يشوف أو يغيّر أي حاجة في B (`404`) | كل PR |
| Contract | zod | الـ frontend والـ backend بيستخدموا نفس الـ schemas، و MCP tool = REST | كل PR |
| E2E | Playwright | السيناريوهات الأساسية (تحت) | كل PR (smoke)، و nightly (كامل) |
| Accessibility | `@axe-core/playwright` على كل route × 4 themes × 2 directions، + keyboard tests | WCAG | كل PR |
| Contrast | script على الـ tokens | كل زوج text/surface و status/surface ≥ الحد | كل PR |
| i18n | script | keys ناقصة، و hardcoded strings (lint) | كل PR |
| Visual regression | Playwright screenshots | كل صفحة × light/dark × ar/en | nightly |
| Load | k6 على الـ API (500 room، و 100 SSE client)، و `lk load-test` على LiveKit staging | الأداء | قبل كل release |
| Security | Trivy، و `pnpm audit`، و ZAP baseline | | nightly |
| Manual a11y | NVDA (Windows) + VoiceOver (macOS) + Chrome vision deficiency emulation | قبل نهاية كل phase | |

## السيناريوهات الـ E2E الأساسية
1. Login بـ Keycloak ← Overview ← Logout.
2. Viewer مبيشوفش أزرار الكتابة، و الـ API بيرجّع `403` لو حاول.
3. Operator: يفتح room (اتعملت بـ test bot) ← mute ← kick ← الحدث يظهر في الـ audit.
4. **Deprovision:** bot بـ identity = sub بتاع user ← disable في Keycloak ← الـ bot يتطرد خلال ≤ 2 دقيقة ← audit.
5. Webhook ← room جديدة تظهر في الـ UI خلال ≤ 3 ثواني من غير refresh.
6. Session history + timeline صح بعد ما الـ room تخلص.
7. (Phase 2) Start egress preset ← recording يظهر ← play ← download URL.
8. (Phase 2) SIP test call wizard (ضد SIP test server).
9. (Phase 3) MCP client بـ token viewer: read tools شغالة و write tools `403`.
10. تبديل اللغة والثيم: كل حاجة بتتعكس وبتتحفظ.

## بيانات الاختبار
- **Test bots:** script بيستخدم `livekit-client` أو `lk` CLI عشان يدخل participants وهميين وينشر tracks (من ملفات صوت وفيديو)، عشان الـ E2E متعتمدش على كاميرا.
- **Keycloak realm fixture:** `deploy/dev/keycloak-realm.json` فيه users لكل role و projects (`support`، و `sales`).
