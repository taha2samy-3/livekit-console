# 01 — المعمارية (Architecture)

## 1. الصورة الكبيرة

```mermaid
flowchart TB
    subgraph Clients
      BR[Browser<br/>React SPA]
      AI[AI Assistant<br/>Claude / IDE / أي MCP client]
    end

    subgraph Console["LiveKit Console (اللي هنبنيه)"]
      direction TB
      WEB[Static Frontend<br/>nginx / CDN]
      subgraph SRV[Console Server - Node.js]
        HTTP[HTTP Layer<br/>REST /api/v1 · SSE · /mcp · /webhooks]
        AUTH[Auth Layer<br/>OIDC session · JWT verify · RBAC · project scope]
        SVC[Service Layer<br/>RoomService · EgressService · SipService ...]
        ADP[LiveKit Adapter<br/>per-connection SDK clients]
        EVT[Event Pipeline<br/>webhook → DB → SSE bus]
      end
      JOBS[Jobs Worker<br/>reconcile · retention · deprovision · alerts]
      PG[(Postgres)]
    end

    subgraph Existing["موجود عندك"]
      KC[Keycloak]
      LK[LiveKit server]
      EG[Egress]
      IN[Ingress]
      SIP[SIP]
      RD[(Redis)]
      S3[(S3 / MinIO)]
      PR[Prometheus]
    end

    BR --> WEB
    BR -- "cookie session" --> HTTP
    AI -- "Bearer token (Keycloak)" --> HTTP
    HTTP --> AUTH --> SVC --> ADP
    ADP -- "Twirp APIs" --> LK & EG & IN & SIP
    LK -- "webhooks" --> HTTP --> EVT --> PG
    SVC --> PG
    JOBS --> PG & ADP & KC
    AUTH <-- "OIDC" --> KC
    SVC -- "PromQL" --> PR
    SVC -- "presigned URLs" --> S3
    JOBS -- "OTLP (traces / logs / metrics)" --> OTC[OTel Collector<br/>→ SigNoz / Grafana / …]
    SRV -. "self-telemetry OTLP" .-> OTC
```

## 2. المكونات واحدة واحدة

### 2.1 Frontend (SPA)
- ملفات static (HTML و JS و CSS) بتتقدم من nginx أو أي static server.
- **مفيهوش أي secret** وكل الـ API calls بتروح لـ `/api/v1` على نفس الـ domain (فمفيش CORS).
- بيستقبل التحديثات اللحظية عن طريق **SSE** (`/api/v1/projects/{p}/events/stream`).
- الـ Playground بس هو اللي بيكلم LiveKit مباشرة (WebRTC) بـ token قصير صادر من الـ server.

### 2.2 Console Server
عملية Node.js واحدة فيها 5 طبقات. **كل طبقة بتكلم اللي تحتها بس**:

| الطبقة | المسؤولية | ممنوع |
|---|---|---|
| **HTTP Layer** | routing، و parsing، و validation للـ input (zod)، وتحويل الأخطاء لـ HTTP | منطق أعمال |
| **Auth Layer** | يطلع "مين ده" (من session cookie أو Bearer token)، ويحسب الـ permissions، ويحدد الـ project | يكلم LiveKit |
| **Service Layer** | **كل** منطق الأعمال: تأكيد الصلاحية، وتطبيق الـ project scope، ونداء الـ adapter، وكتابة الـ audit | يعرف هو جاي من REST ولا MCP |
| **LiveKit Adapter** | client لكل connection، وبيحوّل لـ SDK calls ويوحّد الأخطاء | منطق صلاحيات |
| **Event Pipeline** | يستقبل webhooks، ويتأكد من التوقيع، ويعمل dedupe، ويخزن، ويوزّع على SSE | |

> **أهم قرار معماري:** الـ REST API والـ MCP server **الاتنين بينادوا نفس الـ Service Layer**. يعني:
> - صلاحية واحدة، و audit واحد، و validation واحد.
> - مفيش طريقة الـ MCP يعمل حاجة الـ UI ميقدرش يعملها، والعكس.

### 2.3 Jobs Worker
نفس الكود، بس شغال بـ mode مختلف (`ROLE=jobs`). الـ jobs بتتجدول في Postgres (pg-boss)، **مفيش Redis إضافي**.

| Job | كل قد إيه | بيعمل إيه |
|---|---|---|
| `reconcile-rooms` | 60 ثانية | يقارن الـ rooms المفتوحة في الـ DB بـ `ListRooms`، ويقفل اللي خلصت ومجاش لها webhook (الـ webhooks مش مضمونة) |
| `reconcile-egress` | 60 ثانية | نفس الفكرة للـ egress |
| `deprovision` | حسب الحدث + كل 5 دقايق | يطرد الـ users اللي اتعملهم disable في Keycloak (شوف [02](02-auth-keycloak.md)) |
| `retention` | يومياً | يمسح التسجيلات والأحداث القديمة حسب السياسة |
| `wide-events` | 10 ثواني | يبني الـ wide events من الـ sessions اللي خلصت (Phase 2، شوف [12 §4](12-observability.md)) |
| `otel-export` | 5 ثواني | يبعت الأحداث والـ spans والـ wide events لـ OTel Collector (outbox) (Phase 2، شوف [12 §3](12-observability.md)) |
| `alerts` | دقيقة | يقيّم قواعد التنبيه (Phase 3) |
| `metrics-snapshot` | 5 دقايق | يخزن ملخص usage لكل project (دقايق، مشاركين) |

### 2.4 Postgres
- مصدر الحقيقة للـ history، و audit، و projects، و connections، و settings، و flows (لو اتعملت).
- التفاصيل في [08-data-model.md](08-data-model.md).

## 3. إزاي الـ request بيمشي (أمثلة)

### 3.1 Operator بيعمل mute لمشارك من الـ UI

```mermaid
sequenceDiagram
    participant B as Browser
    participant H as HTTP Layer
    participant A as Auth Layer
    participant S as ParticipantService
    participant L as LiveKit Adapter
    participant LK as LiveKit
    participant DB as Postgres

    B->>H: POST /api/v1/projects/support/rooms/ticket-1/participants/u-42/tracks/TR_x/mute
    H->>H: validate params (zod)
    H->>A: resolve actor from session cookie
    A->>A: actor = {sub, roles, projects}
    A->>S: muteTrack(actor, project="support", room="ticket-1", identity="u-42", track="TR_x")
    S->>S: check permission participants:write
    S->>S: apply scope → real room = "support--ticket-1"
    S->>L: MutePublishedTrack(...)
    L->>LK: Twirp call
    LK-->>L: ok
    S->>DB: audit_log insert (actor, action, target, result=success)
    S-->>B: 200 {track}
```

### 3.2 AI assistant بيعمل نفس الحاجة عن طريق MCP
نفس الخطوات بالظبط. الفرق الوحيد:
- الـ HTTP Layer بيستقبل على `/mcp`.
- الـ Auth Layer بيطلّع الـ actor من **Bearer token** صادر من Keycloak بدل الـ cookie.
- الـ audit بيتسجل فيه `via = "mcp"` واسم الـ MCP client.

### 3.3 Webhook من LiveKit

```mermaid
sequenceDiagram
    participant LK as LiveKit
    participant H as /webhooks/livekit/{connectionId}
    participant E as Event Pipeline
    participant DB as Postgres
    participant SSE as SSE Bus
    participant B as Browsers

    LK->>H: POST (Authorization: signed JWT)
    H->>E: verify signature with connection's key (WebhookReceiver)
    E->>DB: INSERT webhook_events ON CONFLICT (event_id) DO NOTHING
    alt جديد
      E->>DB: update room_sessions / participant_sessions / egress_jobs
      E->>SSE: publish to project (resolved by room prefix)
      SSE-->>B: event
    end
    H-->>LK: 200 (بسرعة، أقل من ثانية)
```

- **الرد على LiveKit بيبقى سريع:** أي معالجة تقيلة بتتعمل بعد ما نخزن الحدث.
- **SSE مع أكتر من replica:** كل replica لازم يوصله الحدث. بنستخدم **Postgres `LISTEN/NOTIFY`** عشان يوصّل الحدث لكل الـ replicas، وكل replica يبعته للمتصفحات المتصلة بيه.

## 4. Connections و Projects

```
Connection  = LiveKit cluster واحد (URL + API key + secret + webhook key + Prometheus URL)
Project     = مساحة عمل جوه الـ Console، مربوطة بـ Connection واحدة، ليها room_prefix و Keycloak group
```

- الـ LiveKit Adapter بيمسك **client لكل connection** (cache)، والـ secret بيتقري من env/secret file، **مش من الـ DB**.
- التفاصيل والسبب في [03-multi-tenancy.md](03-multi-tenancy.md).

## 5. هيكل الكود المقترح (Monorepo)

```
livekit-console/
├─ apps/
│  ├─ web/                  # React SPA
│  │  ├─ src/routes/        # صفحة لكل route (TanStack Router)
│  │  ├─ src/features/      # rooms/, egress/, sip/, ... (components + hooks)
│  │  ├─ src/components/ui/ # design system (Radix-based)
│  │  ├─ src/i18n/          # ar.json, en.json
│  │  └─ src/styles/tokens.css
│  └─ server/
│     ├─ src/http/          # routes REST + SSE + webhooks
│     ├─ src/mcp/           # MCP server (tools → services)
│     ├─ src/auth/          # OIDC, sessions, bearer verify, RBAC
│     ├─ src/services/      # منطق الأعمال (مشترك بين REST و MCP)
│     ├─ src/livekit/       # adapter لكل connection
│     ├─ src/events/        # webhook pipeline + SSE bus
│     ├─ src/jobs/          # reconcile, retention, deprovision
│     └─ src/db/            # schema + migrations (Drizzle)
├─ packages/
│  └─ shared/               # zod schemas, permission names, DTO types (frontend + backend)
├─ deploy/helm/livekit-console/
└─ doc/                     # الوثائق دي
```

## 6. التقنيات (القرار وسببه في [17-decisions.md](17-decisions.md))

| الطبقة | التقنية |
|---|---|
| Language | TypeScript في كل حتة |
| Runtime | Node.js 24 LTS |
| Server framework | Fastify 5 |
| LiveKit SDK | `livekit-server-sdk` (Node) |
| OIDC | `openid-client` (panva) و `jose` للـ JWT |
| DB / ORM | PostgreSQL 17 + Drizzle ORM + drizzle-kit migrations |
| Jobs | pg-boss |
| Validation | zod (مشترك في `packages/shared`) |
| MCP | `@modelcontextprotocol/sdk` (Streamable HTTP) |
| Frontend | React 19 + Vite + TanStack Router + TanStack Query |
| UI | Radix UI primitives (shadcn/ui style) + Tailwind CSS v4 + CSS variables |
| Charts | Recharts (ومعاه "View as table" لكل chart) |
| i18n | i18next + ICU |
| Playground | `livekit-client` + `@livekit/components-react` |
| Tests | Vitest، و Testcontainers، و Playwright، و `@axe-core/playwright` |

## 7. حدود الـ Console (عشان محدش يتوقع حاجة مش موجودة)

LiveKit الـ self-hosted **مبيدّيش** الحاجات دي. الـ Console **ميقدرش** يعرضها، أو يقدر يعرض بديل جزئي بس:

| مش متاح في الـ OSS | البديل في الـ Console |
|---|---|
| Session analytics و Agent insights (Cloud only) | history من الـ webhooks + Prometheus + OpenTelemetry من الـ agents (Phase 3) |
| Token revocation (Cloud only) | TTL قصير + `RemoveParticipant` (شوف [02](02-auth-keycloak.md)) |
| MoveParticipant و ForwardParticipant (الـ docs بتقول Cloud only) | مش هنعرضهم في Phase 1-2. نختبرهم على الـ OSS في Phase 3، ونعرضهم بـ feature flag لو اشتغلوا |
| `agent_job_*` webhooks (Cloud only) | نعرف الـ agents من `participant_joined` لما يكون `kind = AGENT` |
| List of agent workers | مفيش API. بنقرا health و metrics الـ workers من Prometheus أو من endpoint بتاع الـ worker (`:8081`) |
| Agent Builder و Agent hosting | ملحق اختياري: [15-optional-flow-builder.md](15-optional-flow-builder.md) |
