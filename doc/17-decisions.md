# 17 — القرارات (ADRs)

> كل قرار ليه: السياق، والقرار، والسبب، والبدائل، والحالة.
> **Accepted (default)** = القرار ده هيتنفذ إلا لو صاحب المشروع غيّره. **Open** = محتاج رد قبل المرحلة المذكورة.

| ADR | القرار | الحالة |
|---|---|---|
| 001 | الـ Console **client** لـ LiveKit (APIs، و webhooks، و metrics)، ومفيش تعديل في LiveKit | Accepted |
| 002 | نبني بتاعنا، و `unpod-ai/livekit-console` (MIT) مرجع للمذاكرة بس | Accepted (default) |
| 003 | TypeScript في كل الطبقات | Accepted (default) |
| 004 | نمط BFF، و sessions على السيرفر | Accepted |
| 005 | Multi-tenancy: Projects + Connections، و Shared بالـ prefix كـ default | Accepted (default) |
| 006 | Postgres + pg-boss، ومن غير Redis إضافي للـ Console | Accepted (default) |
| 007 | Deprovisioning: polling + reconcile في Phase 1، و SPI اختياري في Phase 3 | Accepted (default) |
| 008 | MCP = نفس الـ Service Layer، و Keycloak authorization server | Accepted |
| 009 | AI Flow Builder (P3-11): **approved** with mandatory **crash-recovery checkpointing** (`flow_runs` + `flow_checkpoints`) so restarted workers resume at the exact node without repeating completed tool calls | Accepted |
| 010 | OTel: الـ Console بيبعت لـ Collector واحد، والـ Collector بيوزّع | Accepted (default) |
| 011 | Wide events في Postgres أولاً، و ClickHouse لو الحجم كبر | Accepted (default) |
| 012 | Identity = Keycloak `sub` | Accepted |
| 013 | أرقام لاتينية في العربي، والزمن LTR في الـ charts والـ timeline | Accepted (default) |
| 014 | الـ Console مبيعدّلش K8s resources (GitOps بس) | Accepted |
| 015 | Storage التسجيلات (S3 خارجي ولا MinIO) | **Open** (قبل Phase 2) |
| 016 | Postgres managed ولا CloudNativePG | **Open** (قبل production Phase 1) |
| 017 | الـ OTel backend المستهدف (SigNoz؟ Grafana؟) | **Open** (قبل Phase 2، والتصميم مستقل عنه) |
| 018 | **AI Flow Builder diagram & recovery (P3-11):** Hybrid model (`Single Prompt` + `AgentTask`/`TaskGroup` + `Tools`/`Handoff`), **Top-to-Bottom** layout, **dual view** over one JSON definition: keyboard-editable List/Tree editor (WCAG 2.5.7 / RTL) + lazy-loaded `@xyflow/react` canvas with `@dagrejs/dagre` layered TB auto-layout (`--xy-*` bound to semantic tokens). Every run persists pinned `flow_version`, `current_node_id`, `seq`, `state_json`, `completed_tools` (idempotency keys), and leases in `flow_runs` + append-only `flow_checkpoints` for crash recovery. | Accepted |

---

### ADR-002: نبني ولا ناخد `unpod-ai/livekit-console`؟
- **السياق:** فيه مشروع MIT بيغطي rooms، و SIP، و egress، و ingress، و history. لكن: auth محلي (Admin و Viewer)، و SQLite، ومفيش multi-tenancy، ومفيش MCP، و accessibility و RTL مش موثّقين.
- **القرار:** نبني من الأول، **وقبل P1-09 (webhooks) و P2-05 (SIP) الـ AI model يذاكر الكود بتاعهم** كمرجع للحالات الغريبة.
- **السبب:** الـ auth والـ tenancy والـ DB والـ a11y **أساسات**. تعديلها على كود حد تاني أصعب وأخطر من البناء من جديد.
- **البديل:** fork. هيوفّر وقت في الأول، وبعدين هيكلّف أكتر.

### ADR-003: TypeScript في كل حتة
- **السياق:** الخيار كان Go أو TypeScript للـ backend.
- **القرار:** TypeScript (Node 24 LTS).
- **السبب:** لغة واحدة، و **zod schemas مشتركة** بين الـ frontend والـ backend والـ MCP، و `livekit-server-sdk` بيدعم كل الـ services، و MCP SDK الرسمي TypeScript، وأسهل للـ AI model يحافظ على الاتساق.
- **البديل:** Go (أداء أعلى، ونفس لغة LiveKit). الأداء مش عنق زجاجة هنا (I/O-bound).

### ADR-005: Multi-tenancy
- شوف [03-multi-tenancy.md](03-multi-tenancy.md). الـ data model فيه `project_id` من أول يوم، حتى لو project واحد.

### ADR-006: Postgres بس
- **السبب:** أقل infra. pg-boss للـ jobs، و LISTEN/NOTIFY للـ SSE fan-out، و partitions للـ retention.
- **امتى نغيّر:** لو الـ webhooks تعدّت ~500 حدث في الثانية بشكل مستمر.

### ADR-007: Deprovisioning
- **السبب:** الـ polling مش محتاج تعديل في Keycloak، والتأخير (≤ 2 دقيقة) مقبول مبدئياً. الـ SPI بيقلّله لثواني، بس محتاج Java و deploy في Keycloak.

### ADR-009: AI Flow Builder
- **السياق:** الطلب الأصلي ذكر "flow بالـ blocks". **لو المقصود AI agents** محتاجين agent worker (LiveKit OSS مبيشغّلش prompts). **لو المقصود أتمتة** يبقى Automations من غير agent.
- **القرار المؤقت:** Automations في Phase 3، و AI Flow Builder **مش هيتنفذ** من غير موافقة صريحة.
- **السؤال لصاحب المشروع:** محتاجين AI agents تتبني من الـ Console؟

### ADR-010: OTel عن طريق Collector
- **السبب:** الـ Console ميعرفش vendors. والـ routing والـ sampling والـ PII processing الإضافي بيتعملوا في الـ Collector (معيار OTel).

### ADR-011: Wide events
- **السبب:** سؤال واحد = query واحدة من غير joins. Postgres + JSONB + GIN كفاية لحد عشرات الملايين من الصفوف في الشهر. ولو أكتر، الـ Explorer يقرا من ClickHouse (الـ wide events بتطلع OTel logs أصلاً).

### ADR-012: Identity = `sub`
- **السبب:** ثابت ومش بيتكرر ومش بيتغير لو الإيميل اتغير. **شرط لازم** عشان الـ deprovisioning يشتغل.
