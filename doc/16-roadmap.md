# 16 — الخطة: 3 Phases

> كل Phase بتطلّع حاجة **شغالة في production ومفيدة لوحدها**.
> كل مهمة ليها **ID** (`P1-05`) عشان الـ AI model يشير ليها في الـ commits والـ PRs.
> **Definition of Done** لكل مهمة: [00 §5](00-scope-and-principles.md).

```mermaid
gantt
    dateFormat X
    axisFormat %s
    section Phase 1 — Foundation & Operate
    Setup, Auth, Design system, Rooms, History, Audit, Deprovision :p1, 0, 1
    section Phase 2 — Media, Telephony, Agents, Telemetry
    Egress, Recordings, Ingress, SIP, Agents, Playground, OTel export, Wide events :p2, 1, 2
    section Phase 3 — MCP, Automation, Advanced
    MCP server, Automations, Alerts, Agent OTel, (Optional) Flow builder :p3, 2, 3
```

---

## Phase 1 — الأساس والتشغيل اليومي (Foundation & Operate)

**الهدف:** Operator يدير الـ rooms من غير CLI، بدخول Keycloak وصلاحيات وaudit، وموظف اتشال بيتطرد تلقائي.

| ID | المهمة | المرجع |
|---|---|---|
| P1-01 | Monorepo (pnpm و Turborepo)، و TypeScript strict، و ESLint (+ قاعدة logical CSS + منع hardcoded strings)، و Prettier، و Vitest، و CI | [01 §5](01-architecture.md) |
| P1-02 | **Dev environment:** docker compose (LiveKit `--dev`، و Keycloak + realm import، و Postgres، و MinIO، و OTel collector + Jaeger للتطوير)، و `pnpm dev` بأمر واحد | [11 §7](11-kubernetes.md) |
| P1-03 | DB: Drizzle، و migrations، و الجداول الأساسية (connections، و projects، و auth_sessions، و users_seen، و webhook_events، و room/participant/track history، و audit_log، و project_settings)، و partitions، و RLS، و 3 DB roles | [08](08-data-model.md) |
| P1-04 | **Auth:** OIDC login/callback/logout، و sessions متشفرة، و refresh، و CSRF، و back-channel logout، و `/api/v1/me` | [02 §4](02-auth-keycloak.md) |
| P1-05 | **RBAC:** `permissions.ts` مشترك، و Actor، و project scope middleware، و `404` للـ cross-project، و **permission matrix test** مولّد | [02 §3، §7](02-auth-keycloak.md) |
| P1-06 | **Connections و Projects:** bootstrap من YAML، و room prefix logic، و LiveKit adapter لكل connection، و Platform screens (connections و projects) | [03](03-multi-tenancy.md) |
| P1-07 | **Design system:** tokens (4 themes)، و contrast script في الـ CI، و fonts، و RTL، و i18n (ar و en)، و components الأساسية، و Storybook، و axe في الـ CI | [07](07-design-system.md) |
| P1-08 | **App shell:** top bar، و sidebar بالـ permissions، و project switcher، و connection badge، و theme و language switch، وصفحات النظام (401، و 403، و connection down، و session expiring) | [06 §1، §2.14](06-gui.md) |
| P1-09 | **Webhook pipeline:** verify، و dedupe، و store، و map to project، و history tables، و SSE bus (LISTEN/NOTIFY) | [01 §3.3](01-architecture.md) |
| P1-10 | **Jobs:** pg-boss، و `reconcile-rooms`، و `retention` (partitions) | [01 §2.3](01-architecture.md) |
| P1-11 | **Rooms:** list، و create، و end، و metadata، و live updates | [06 §2.2](06-gui.md) |
| P1-12 | **Room detail و Participants:** participants، و tracks، و mute، و kick، و permissions، و metadata، و drawer | [06 §2.3](06-gui.md) |
| P1-13 | **Sessions (History) و Timeline** الموحّد + export | [06 §2.5](06-gui.md) |
| P1-14 | **Where is…** | [06 §2.4](06-gui.md) |
| P1-15 | **Overview** (KPIs، و recent events، و webhook health)، و Prometheus named queries (Health بسيط) | [06 §2.1](06-gui.md) |
| P1-16 | **Audit log** (كتابة في كل mutation + شاشة + export) | [06 §2.12](06-gui.md) |
| P1-17 | **Deprovisioning:** polling admin events + reconcile job + RemoveParticipant + audit + E2E test | [02 §5](02-auth-keycloak.md) |
| P1-18 | **Self-telemetry OTel** (traces، و metrics، و logs) | [12 §2](12-observability.md) |
| P1-19 | **Helm chart** للـ Console + NetworkPolicies + migrations job + security headers + image hardening | [11 §4](11-kubernetes.md) |
| P1-20 | E2E (السيناريوهات 1–6، و 10)، و manual a11y pass، و load test أساسي | [14](14-testing.md) |

**معايير القبول (Phase 1):**
- [ ] Login و logout بـ Keycloak. مفيش أي token في المتصفح (`HttpOnly` بس).
- [ ] الـ permission matrix test بيعدّي لكل endpoint × role.
- [ ] Operator يقدر: يشوف الـ rooms live، ويعمل mute و kick، ويشوف الـ history والـ timeline، ويدوّر على شخص.
- [ ] الـ room الجديدة بتظهر في أقل من 3 ثواني من غير refresh.
- [ ] user اتعمله disable في Keycloak بيتطرد من أي room في أقل من 2 دقيقة، وده متسجل في الـ audit.
- [ ] 2 projects على نفس الـ connection: مفيش أي تسريب بينهم (tests).
- [ ] axe = 0 violations على كل الصفحات × 4 themes × ar/en.
- [ ] الـ Console اتعمله deploy بالـ Helm على staging، والـ webhooks بتوصل.

---

## Phase 2 — الميديا والتليفونات والـ Agents والـ Telemetry

**الهدف:** كل قدرات LiveKit الـ OSS متاحة من الـ Console، والبيانات بتطلع OTel، وفيه متابعة كاملة بالـ wide events.

| ID | المهمة | المرجع |
|---|---|---|
| P2-01 | **Storage targets** + presigned URLs | [08 §2.4](08-data-model.md) |
| P2-02 | **Egress:** wizard (5 أنواع)، و presets، و active و history، و stop، و layout، و stream URLs، و `reconcile-egress` | [06 §2.6](06-gui.md) |
| P2-03 | **Recordings:** library، و player، و download (audit)، و retention، و legal hold | [06 §2.7](06-gui.md) |
| P2-04 | **Ingress:** create (RTMP و WHIP و URL)، و key مرة واحدة، و rotate، و status | [06 §2.8](06-gui.md) |
| P2-05 | **SIP:** trunks (credentials write-only)، و dispatch rules (prefix مفروض)، و `sip_ownership`، و calls live و history، و outbound، و transfer، و masking | [06 §2.9](06-gui.md) |
| P2-06 | **SIP test call wizard** (SSE steps) | [06 §2.9](06-gui.md) |
| P2-07 | **Agents:** active agents، و dispatches (create، و list، و delete)، و definitions، و health endpoints | [06 §2.10](06-gui.md) |
| P2-08 | **Tokens** (Token Service + generator UI) | [06 §2.11](06-gui.md) |
| P2-09 | **Playground** (join + observe/hidden) + events panel | [06 §2.11](06-gui.md) |
| P2-10 | **Webhooks viewer** + status + test event | [06 §2.11](06-gui.md) |
| P2-11 | **Wide events:** job البناء، و جدول partitioned، و `console.request` middleware | [12 §4](12-observability.md) |
| P2-12 | **Event Log Explorer** (query builder، و group by، و aggregations، و follow، و saved views) | [12 §4.6](12-observability.md) |
| P2-13 | **OTel Export:** outbox job، و traces (deterministic IDs)، و logs، و metrics، و wide events كـ logs، و PII modes، و test و re-export، و settings، و "Open trace" | [12 §3](12-observability.md) |
| P2-14 | مثال OTel Collector config (prometheus receiver لـ LiveKit + routing لكل project) في `deploy/otel/` | [12 §3.7](12-observability.md) |
| P2-15 | **Command palette (⌘K)** | [06 §1.1](06-gui.md) |
| P2-16 | Project Settings (presets، و retention، و TTL limits، و telemetry) | [06 §2.12](06-gui.md) |
| P2-17 | E2E (7، و 8)، و load test، و manual a11y pass | [14](14-testing.md) |

**معايير القبول (Phase 2):**
- [ ] تسجيل اجتماع بـ preset، وتشغيله وتحميله من الـ Console، ويتمسح تلقائي بعد الـ retention.
- [ ] بث RTMP من OBS يدخل room.
- [ ] مكالمة داخلة توصل لـ room + agent، ومكالمة خارجة من الـ Console، والـ test call wizard بيبيّن الخطوة اللي فشلت.
- [ ] كل room session بتظهر كـ trace في الـ OTel backend (مثلاً SigNoz) و "Open trace" بيفتحها.
- [ ] الـ Explorer يجاوب: "الاتصالات اللي اتقطعت النهاردة حسب الـ kind" في أقل من 2 ثانية على بيانات شهر.
- [ ] الـ PII mode `hashed` مبيطلّعش أي identity أو رقم كامل (test).

---

## Phase 3 — MCP والأتمتة والمتقدم

**الهدف:** الـ AI assistants يتحكموا في LiveKit بأمان، وأتمتة، وإضافات متقدمة.

| ID | المهمة | المرجع |
|---|---|---|
| P3-01 | **MCP server:** Streamable HTTP، و Protected Resource Metadata، و Bearer verify (Keycloak)، و read tools | [10](10-mcp.md) |
| P3-02 | **MCP write tools** + annotations + rate limits + kill switches + audit `via=mcp` | [10 §4، §5](10-mcp.md) |
| P3-03 | MCP integration و contract tests + MCP Inspector + توثيق "إزاي توصّل Claude أو الـ IDE" | [10 §6](10-mcp.md) |
| P3-04 | **Automations** (trigger، و condition، و action، من غير agent) | [15 §2](15-optional-flow-builder.md) |
| P3-05 | **In-console alerts** (للحاجات اللي ملهاش metric) + notifications (webhook، و email، و Slack) | [12 §5](12-observability.md) |
| P3-06 | **Agent observability:** توثيق و SDK snippet للـ agents (OTel + deterministic trace id)، و ربط في الـ timeline | [12 §3.8](12-observability.md) |
| P3-07 | **Keycloak Event Listener SPI** (اختياري، لو تأخير الـ polling مش مقبول) | [02 §5.3](02-auth-keycloak.md) |
| P3-08 | اختبار `MoveParticipant`، و `ForwardParticipant`، و `PerformRpc` على الـ OSS، وتفعيلهم بـ feature flag لو اشتغلوا | [04 §1](04-livekit-capabilities.md) |
| P3-09 | High contrast theme polish، و saved views في كل الجداول، و keyboard shortcuts sheet | [06 §5](06-gui.md) |
| P3-10 | Client-side connection telemetry (توثيق للتطبيقات + ربط) | [12 §4.4](12-observability.md) |
| P3-11 | **(اختياري، محتاج موافقة)** AI Flow Builder + Generic Flow Agent | [15 §3](15-optional-flow-builder.md) |

**معايير القبول (Phase 3):**
- [ ] Claude (أو أي MCP client) يعمل login بـ Keycloak ويسأل "مين في room X" ويعمل mute، والـ audit بيقول `via=mcp`.
- [ ] Viewer عن طريق MCP ميقدرش يستخدم أي write tool.
- [ ] Automation: "لو room support بدأت ← سجّل" شغالة ومتسجلة في الـ audit.
- [ ] trace الـ room في الـ backend فيه spans الـ agent (STT، و LLM، و TTS).
