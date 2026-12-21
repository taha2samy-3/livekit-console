# LiveKit Console — وثائق التخطيط

Console بواجهة رسومية **بيتحكم** في LiveKit self-hosted على Kubernetes، وتسجيل الدخول بـ Keycloak (OIDC)، ومعاه **MCP server** عشان أي AI assistant يقدر يتحكم في LiveKit بنفس الصلاحيات.

> **الحالة:** Draft — اتراجع ضد docs الرسمية بتاعة LiveKit بتاريخ 2026-12-18 (LiveKit server v1.14.1).
> **الجمهور:** الفريق + **AI model هينفّذ الخطة**. لو إنت AI model، ابدأ بـ [18-ai-implementation-guide.md](18-ai-implementation-guide.md).

## ترتيب القراءة

| # | الملف | فيه إيه |
|---|---|---|
| 00 | [scope-and-principles](00-scope-and-principles.md) | بنبني إيه ومش بنبني إيه، والمبادئ. **اقراه الأول.** |
| 01 | [architecture](01-architecture.md) | المعمارية بالتفصيل: المكونات، والطبقات، وإزاي الـ request بيمشي |
| 02 | [auth-keycloak](02-auth-keycloak.md) | OIDC، والأدوار، و"لو حد مشي" (deprovisioning) |
| 03 | [multi-tenancy](03-multi-tenancy.md) | ينفع multi-tenant مع self-hosted؟ إزاي؟ |
| 04 | [livekit-capabilities](04-livekit-capabilities.md) | كل APIs بتاعة LiveKit: إيه المتاح في الـ self-hosted وإيه الـ Cloud-only |
| 05 | [cloud-console-review](05-cloud-console-review.md) | مراجعة LiveKit Cloud Console والبدائل المجتمعية، وهنحسّن عليهم في إيه |
| 06 | [gui](06-gui.md) | كل الشاشات: الـ layout، والمحتوى، والأفعال، و wireframes |
| 07 | [design-system](07-design-system.md) | Light/Dark، وعمى الألوان، و WCAG 2.2، و RTL |
| 08 | [data-model](08-data-model.md) | جداول Postgres |
| 09 | [backend-api](09-backend-api.md) | الـ REST API بتاع الـ Console نفسه |
| 10 | [mcp](10-mcp.md) | الـ MCP server: الـ tools، والصلاحيات، والأمان |
| 11 | [kubernetes](11-kubernetes.md) | النشر على K8s مع LiveKit |
| 12 | [observability](12-observability.md) | **OpenTelemetry** (self-telemetry + تطليع بيانات LiveKit كـ traces و logs و metrics)، و **Wide Event Log** (متابعة الـ rooms والاتصالات)، و alerts |
| 13 | [security](13-security.md) | التهديدات والحماية |
| 14 | [testing](14-testing.md) | استراتيجية الاختبار |
| 15 | [optional-flow-builder](15-optional-flow-builder.md) | **اختياري:** بناء AI agents بالـ blocks، وليه محتاج agent worker |
| 16 | [roadmap](16-roadmap.md) | **الخطة على 3 Phases** بالمهام ومعايير القبول |
| 17 | [decisions](17-decisions.md) | كل القرارات (ADRs) وأسبابها |
| 18 | [ai-implementation-guide](18-ai-implementation-guide.md) | قواعد للـ AI model اللي هينفّذ |
| 19 | [phase1-gaps](19-phase1-gaps.md) | الناقص من Phase 1 وحالته |
| 20 | [phase2-plan](20-phase2-plan.md) | **خطة تنفيذ Phase 2** (M0 لـ M6) وحالتها |
| 21 | [phase2-gaps](21-phase2-gaps.md) | الناقص بعد PR A، ومحتوى PR B، والثغرات المقبولة |
| 22 | [mcp-connect](22-mcp-connect.md) | Connecting Claude, IDEs, and MCP Inspector to `/mcp` |
| 23 | [agent-and-client-telemetry](23-agent-and-client-telemetry.md) | Agent observability (P3-06) & client-side connection telemetry (P3-10) |
| — | [CHANGELOG](CHANGELOG.md) | **قرارات التنفيذ** والفروق عن الوثائق (مرجع) |

## ملخص في 7 نقط

1. **الـ Console client لـ LiveKit:** بيستخدم الـ APIs والـ webhooks والـ metrics بس. LiveKit مبيتعدلش.
2. **Keycloak هو كل حاجة في الهوية:** login، و roles، و groups، ولو حد مشي بيتطرد من الـ Console ومن أي room هو فيها.
3. **Multi-tenant:** عن طريق Projects جوه الـ Console (room prefix)، أو LiveKit منفصل لكل tenant لو محتاج عزل حقيقي.
4. **واجهة:** Light و Dark و System، وآمنة لعمى الألوان، و WCAG 2.2 AA، وعربي و إنجليزي.
5. **MCP server:** نفس الـ APIs ونفس الصلاحيات ونفس الـ audit، بس للـ AI assistants.
6. **OpenTelemetry + Wide events:**
   - كل room و اتصال و مكالمة بيطلعوا traces و logs و metrics لأي backend (SigNoz، أو Grafana، …).
   - **Event Log Explorer** بيتابع ويحلل كل اتصال.
7. **3 Phases:**
   - (1) الأساس والتشغيل اليومي.
   - (2) الميديا والتليفونات والـ Agents والـ Telemetry.
   - (3) MCP والأتمتة والإضافات المتقدمة.
