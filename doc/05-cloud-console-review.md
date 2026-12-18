# 05 — مراجعة LiveKit Cloud Console والبدائل، وهنحسّن في إيه

> المصدر: docs.livekit.io (2026-12)، و صفحة الأسعار، و community.livekit.io، و GitHub. ملاحظة: **متشافتش screenshots**. وصف الشكل مبني على كلام الـ docs.

## 1. LiveKit Cloud Console — فيه إيه؟

### 1.1 الأقسام
| القسم | المحتوى | ملاحظة لينا |
|---|---|---|
| **Projects** (جوه Workspaces) | كل project ليه members بأدوار `read` و `write` و `admin` | **نفس فكرة الـ Projects عندنا** |
| **Agents** | charts للـ traffic، و latency (p50 و p95)، وتفصيل مراحل الـ pipeline، و uptime، و load، و model usage. Compare بين 2 لـ 25 agent. "Zoom to selection" على الـ chart. **الـ view كله في الـ URL** | فكرة الـ URL-state والـ zoom ممتازة، **هناخدها** |
| **Sessions** | قائمة sessions، وكل session فيها 3 tabs: Analytics، و Events، و Agent insights (timeline واحد فيه transcript و traces و logs و audio) | **الـ timeline الموحد** هو أقوى حاجة عندهم |
| **Agent Console** | debugger في المتصفح: summary، و waveforms، و turn detection، و events stream بفلتر، و participants، و RPC و DTMF، و metrics | فكرة ممتازة للـ Playground بتاعنا |
| **Observe in Console** | تدخل session شغالة كـ **hidden participant** | **ممكن في الـ OSS** (`hidden: true` في الـ grant)، **هنعملها** |
| **Telephony** | Trunks، و Dispatch rules، و Calls، و Phone numbers | Phone numbers مش هتنفع (Cloud only) |
| **Settings** | API keys، و Webhooks (مع **"Send a test event"**)، و Members، و Secrets، و observability (PII redaction)، و log drains، و regions، و quotas، و billing | "Send test event" هناخدها |
| **Agent Builder** | forms (مش blocks): prompt واحد، و greeting، و STT/LLM/TTS أو realtime model، و HTTP tools، و MCP servers، و data collection | **مش متاح في الـ self-hosted** |
| **Evals / Simulations** | موجودين في الـ API | خارج نطاقنا دلوقتي |

### 1.2 حدود LiveKit Cloud Console (فرصتنا)
| الحد | المصدر |
|---|---|
| **مفيش نسخة self-hosted**، وLiveKit قالت (مايو 2026) إنها مش ناوية تعمل واحدة | community thread |
| SSO في **Enterprise بس**، و RBAC في **Scale و Enterprise بس**، ومفيش ذكر لـ audit log | pricing page |
| الأدوار 3 بس (read و write و admin)، **مش دقيقة** (مثلاً مفيش "يعمل mute بس ميعملش recording") | members API |
| Agent insights للـ **admins بس**، و retention 30 يوم | insights docs |
| **مفيش MCP server رسمي** للتحكم في LiveKit وهو شغال (فيه docs MCP بس) | community thread |
| Agent Builder: مفيش workflows، ولا handoffs، ولا tasks، ولا tests | builder docs |
| مفيش أي حاجة موثّقة عن accessibility أو color-blind themes أو RTL | – |

## 2. البدائل المجتمعية (Self-hosted)

| المشروع | بيغطي | ناقصه |
|---|---|---|
| **unpod-ai/livekit-console** (MIT، و React و Vite و Express و SQLite، v0.2.0، نشط نوفمبر 2026) | rooms، و participants، و dispatch، و tokens، و SIP، و egress، و ingress، و history من الـ webhooks، و usage، و worker status، و transcripts، و alerts، و audit | **حسابات محلية بس (Admin و Viewer)، مفيش OIDC**، و SQLite (مش HA)، ومفيش multi-tenancy، ومفيش MCP، وثيمات و accessibility مش موثّقين |
| thinhdanggroup/livekit-dashboard | dashboard إداري | "vibe coded"، ومفيش auth قوي |
| jossephus/livekit-monitor | monitoring بس | مفيش license، ومتوقف |
| ehsanghaffar/liveKit-dashboard (Next.js) | operator console | صغير |
| livekitdashboard.com | فيه MCP و API | **closed source** |
| LiveKit-Grafana-Dashboard | Grafana على Prometheus | metrics بس |

> **ملاحظة مهمة:** `unpod-ai/livekit-console` هو **أقرب حاجة** للي عايزينه، ورخصته MIT. القرار (شوف [17-decisions.md](17-decisions.md) ADR-002): **نبني بتاعنا**، لكن **نذاكر الكود بتاعهم كمرجع** (خصوصاً جزء الـ webhooks والـ SIP) قبل ما نبدأ Phase 1. السبب: الـ auth (OIDC) والـ multi-tenancy والـ MCP و Postgres والـ accessibility تغييرات في الأساس، فتعديلهم على مشروع تاني أصعب من البناء من الأول.

## 3. هنحسّن في إيه؟ (Differentiators)

| # | التحسين | ليه مهم | Phase |
|---|---|---|---|
| D1 | **دخول بـ Keycloak/OIDC + roles من الـ groups** | محدش من البدائل عنده | 1 |
| D2 | **Permissions دقيقة** (مش read و write و admin بس) | Operator يعمل mute من غير ما يقدر يمسح trunks | 1 |
| D3 | **Deprovisioning فعلي** (الطرد من الـ rooms) | Cloud بيحلها بـ token revocation، والـ OSS معندوش | 1 |
| D4 | **Audit log كامل** (UI و MCP) | مش موجود في Cloud | 1 |
| D5 | **Multi-tenant Projects** على cluster واحد أو أكتر | Cloud عنده، والبدائل لأ | 1 |
| D6 | **Accessibility حقيقية:** WCAG 2.2 AA، و color-blind safe، و high contrast | محدش موثّقها | 1 |
| D7 | **عربي و RTL كامل** | محدش عنده | 1 |
| D8 | **"Where is X?"**: تدوّر على شخص (اسم أو email أو identity) وتعرف هو في أنهي room دلوقتي، ودخل إيه النهاردة | الـ support بيحتاجها كل يوم | 1 |
| D9 | **Session timeline موحّد** (زي Cloud): مين دخل وخرج، و tracks، و recording، و SIP، و agent على خط زمني واحد | أقوى feature في Cloud، بنعملها من الـ webhooks | 1 |
| D10 | **Observe mode** (دخول مخفي) | موجود في Cloud بس | 2 |
| D11 | **Test call / Test webhook / Test egress** wizards بتعرض كل خطوة | debugging الـ SIP صعب جداً من غير كده | 2 |
| D12 | **Egress presets** | Operator ميحتاجش يفهم encoding | 2 |
| D13 | **MCP server بصلاحيات Keycloak** | **مفيش MCP رسمي**، والوحيد closed source | 3 |
| D14 | **URL-state لكل حاجة** (filters و time range و zoom) | زي Cloud، الروابط بتتشارك | 1 |
| D15 | **"View as table" لكل chart** | accessibility، و screen readers | 1 |
| D16 | **Command palette (⌘K)** | سرعة للـ power users | 2 |
| D17 | **Flow builder بالـ blocks (اختياري)** | Agent Builder بتاع Cloud forms بس، ومش self-hosted | 3 (اختياري) |

## 4. اللي **مش** هنحاول نعمله (عشان منضيعش وقت)
- **Agent insights بنفس عمق Cloud:** بيحتاج Cloud media servers. البديل بتاعنا OpenTelemetry من الـ agents لو اتطلب في Phase 3.
- **Phone numbers و Inference و Krisp:** Cloud only.
- **Billing.**
- **Evals و Simulations:** ممكن مستقبلاً.
