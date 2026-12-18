# 12 — المراقبة و OpenTelemetry

الملف ده فيه 4 حاجات:
1. **الـ Console بيعرض** مراقبة LiveKit (Prometheus + webhooks). (§1)
2. **الـ Console بيراقب نفسه** بـ OpenTelemetry (traces، و metrics، و logs). (§2)
3. **الـ Console بيطلّع بيانات LiveKit كـ OpenTelemetry** (OTel Export) لأي backend عندك (SigNoz، أو Grafana Tempo/Loki/Mimir، أو Jaeger، أو Datadog، …). (§3)
4. **Wide Event Log:** event عريض لكل room و اتصال و مكالمة، و Explorer لمتابعتهم وتحليلهم. (§4)

---

## 1. مراقبة LiveKit جوه الـ Console
| المصدر | البيانات | في الـ Console |
|---|---|---|
| Prometheus (LiveKit `:6789`) | rooms، و participants، و tracks، و packets، و NACK، و packet loss، و bytes، و CPU/mem لكل node | Overview، و Health، و charts |
| Webhooks | الأحداث | History، و Timeline، و Live |
| Egress/Ingress/SIP metrics (لو متاحة) | jobs، و errors | Health |
| Agent workers health (`:8081`) | up/down، و load | Agents ← Health |

- **Named queries:** كل PromQL الـ Console بيستخدمه متعرّف في `server/src/metrics/queries.ts` بـ اسم، و parameters مسموحة، و unit. **ممنوع PromQL حر.**
- **أسماء الـ metrics الحقيقية** لازم تتاخد من `/metrics` الفعلي لـ LiveKit v1.14.x وقت التنفيذ. **متتخمنش.**

---

## 2. الـ Console بيراقب نفسه (Self-telemetry) — Phase 1

| الإشارة | التفاصيل |
|---|---|
| **SDK** | `@opentelemetry/sdk-node` + auto-instrumentation (http، و fastify، و pg، و undici) |
| **Traces** | HTTP request ← service method ← LiveKit API call ← DB query. Span لكل MCP tool call و لكل job run |
| **Metrics** | OTel metrics، و export **OTLP** + (اختياري) Prometheus exporter على `/metrics` للي عنده Prometheus بس |
| **Logs** | pino (JSON)، وبيتبعت OTLP عن طريق `pino-opentelemetry-transport` أو بيتجمع من stdout بالـ collector. وفي كل log `trace_id` و `span_id` |
| **Resource** | `service.name=livekit-console`، و `service.version`، و `deployment.environment.name`، و `service.instance.id`، و k8s attributes (من الـ collector `k8sattributes`) |
| **Config** | متغيرات OTel القياسية: `OTEL_EXPORTER_OTLP_ENDPOINT`، و `OTEL_EXPORTER_OTLP_PROTOCOL` (`http/protobuf` default)، و `OTEL_RESOURCE_ATTRIBUTES`، و `OTEL_TRACES_SAMPLER` (`parentbased_traceidratio`، و 0.1 في prod) |

**Metrics الـ Console (أسماء نهائية):**
`http.server.request.duration` (semconv)، و `livekit_console.livekit_api.calls`، و `livekit_console.livekit_api.duration`، و `livekit_console.webhooks.received`، و `livekit_console.webhooks.lag`، و `livekit_console.sse.connections`، و `livekit_console.jobs.runs`، و `livekit_console.jobs.duration`، و `livekit_console.mcp.tool_calls`، و `livekit_console.deprovision.removed_participants`، و `livekit_console.otel_export.records` و `.failures`.

---

## 3. OTel Export: تطليع بيانات LiveKit كـ OpenTelemetry — Phase 2

### 3.1 الفكرة
LiveKit الـ self-hosted مبيطلّعش traces ولا logs للـ sessions. الـ Console عنده البيانات دي من الـ webhooks، فبيحوّلها لـ **OTel signals** ويبعتها **OTLP**. النتيجة: تقدر تشوف كل room وكل participant وكل recording وكل مكالمة في الـ tracing و logging backend بتاعك، **جنب traces الـ agents وتطبيقاتك**.

```mermaid
flowchart LR
    LK[LiveKit] -- webhooks --> C[Console<br/>webhook_events in Postgres]
    C -- "otel-export job<br/>(outbox, batch, retry)" --> COL[OTel Collector<br/>في الـ cluster]
    LK -- "Prometheus :6789<br/>(prometheus receiver)" --> COL
    AG[Agents<br/>OTel SDK] --> COL
    APP[تطبيقاتكم] --> COL
    COL --> B1[SigNoz]
    COL --> B2[Grafana Tempo / Loki / Mimir]
    COL --> B3[أي OTLP backend]
```

**القرار:** الـ Console بيبعت لـ **OTel Collector واحد** (OTLP)، **والـ Collector هو اللي بيوزّع** على الـ backends ويعمل routing لكل project (routing connector على attribute `livekit.project`). كده الـ Console ميتعاملش مع vendors.

### 3.2 التحويل (Mapping)

#### Traces: كل room session = trace
```
trace: livekit.room ticket-4821 (support)                      12:00 ──────────── 12:46
├─ span: livekit.participant Sara Ali                          12:00 ──────────── 12:46
│    events: track_published(mic), track_published(camera)
├─ span: livekit.participant Support Bot (kind=agent)          12:00 ────────── 12:40
├─ span: livekit.participant +20…4567 (kind=sip)                   12:01 ── 12:15 ✕ (status=ERROR, aborted)
└─ span: livekit.egress EG_xxx (room_composite → s3)                12:05 ──── 12:30
```

| Span | Start / End | Kind | Status |
|---|---|---|---|
| `livekit.room` (root) | `room_started` ← `room_finished` | INTERNAL | OK، أو ERROR لو انتهت بـ reconcile |
| `livekit.participant` | `participant_joined` ← `participant_left`/`connection_aborted` | INTERNAL | ERROR لو aborted |
| `livekit.egress` | `egress_started` ← `egress_ended` | INTERNAL | ERROR لو failed (+ `error.type`) |
| `livekit.ingress` | `ingress_started` ← `ingress_ended` | INTERNAL | |
| `livekit.sip.call` | من `sip_calls` | INTERNAL | |
| Span events | `track_published`، و `track_unpublished`، و `egress_updated` | | |

- **الـ spans بتتبعت لما تخلص** (لما نعرف الـ end time)، بـ explicit start/end timestamps. الـ room اللي شغالة لسه **مبتظهرش** كـ trace غير لما تخلص (ده طبيعي في OTel).
- **Deterministic IDs** عشان الربط مع الـ agents والتطبيقات:
  - `trace_id = first 16 bytes of SHA-256("livekit-room:" + room_sid)`
  - `span_id (room) = first 8 bytes of SHA-256("room:" + room_sid)`
  - `span_id (participant) = first 8 bytes of SHA-256("participant:" + participant_sid)`
  - كده أي agent أو تطبيق يعرف الـ `room_sid` يقدر يحسب نفس الـ `trace_id` ويعمل **span link** أو يضيف spans جوه نفس الـ trace. (الطريقة دي هتتوثق لفريق الـ agents.)
  - **وكمان** الـ Console بيحط `traceparent` في الـ room metadata؟ **لأ**. الـ metadata ملك التطبيقات. الطريقة الـ deterministic كفاية.

#### Logs: كل webhook event = log record
| الحقل | القيمة |
|---|---|
| `event_name` | `livekit.participant_joined` (…) |
| `severity` | INFO، و WARN (`connection_aborted`، و egress failed) |
| `body` | ملخص قصير ("Sara Ali joined ticket-4821") |
| attributes | نفس attributes الـ spans (تحت) + `livekit.event.id` |
| `trace_id` / `span_id` | الـ deterministic IDs، فالـ log بيتربط بالـ trace |

**وكمان** الـ audit log بيتبعت كـ logs (`event_name = livekit_console.audit`) لو اتفعّل، ودي مفيدة للـ SIEM.

#### Metrics
| Metric | النوع | Attributes |
|---|---|---|
| `livekit.rooms.active` | Gauge (UpDownCounter) | `livekit.project` |
| `livekit.participants.active` | Gauge | `livekit.project`، و `livekit.participant.kind` |
| `livekit.room.sessions` | Counter | `livekit.project` |
| `livekit.room.duration` | Histogram (s) | `livekit.project` |
| `livekit.participant.duration` | Histogram (s) | `livekit.project`، و `livekit.participant.kind` |
| `livekit.participant.aborted` | Counter | `livekit.project`، و `livekit.participant.kind` |
| `livekit.egress.jobs` | Counter | `livekit.project`، و `livekit.egress.type`، و `livekit.egress.status` |
| `livekit.sip.calls` | Counter | `livekit.project`، و `livekit.sip.direction`، و `livekit.sip.status` |
| `livekit.sip.call.duration` | Histogram (s) | `livekit.project`، و `livekit.sip.direction` |

> ⚠️ **Cardinality:** ممنوع `room.name` أو `identity` كـ metric attributes (بيعملوا ملايين series). دول في الـ traces والـ logs بس.

### 3.3 الـ Attributes (Semantic conventions)
مفيش semconv رسمي لـ LiveKit، فبنستخدم namespace **`livekit.*`** + الـ semconv القياسية لما تنطبق:

| Attribute | مثال | ملاحظة |
|---|---|---|
| `livekit.project` | `support` | |
| `livekit.connection` | `prod-cluster` | |
| `livekit.room.name` | `ticket-4821` | **من غير prefix** |
| `livekit.room.sid` | `RM_…` | |
| `livekit.participant.identity` | `7f3e…` | **PII**: شوف 3.4 |
| `livekit.participant.sid` | `PA_…` | |
| `livekit.participant.kind` | `standard|agent|sip|ingress|egress` | |
| `livekit.participant.disconnect_reason` | `CLIENT_INITIATED` | |
| `livekit.track.source` / `livekit.track.type` | `microphone` / `audio` | |
| `livekit.egress.id` / `.type` / `.status` | | |
| `livekit.sip.call_id` / `.trunk_id` / `.direction` | | |
| `livekit.agent.name` | `support-agent` | |
| `error.type` | `aborted`، و `egress_failed` | semconv |
| `user.id` | Keycloak `sub` | semconv. **PII** |

**Resource:** `service.name=livekit` (للبيانات الجاية من LiveKit) أو `livekit-console` (للـ self-telemetry)، و `service.namespace=livekit`، و `deployment.environment.name`.

### 3.4 الخصوصية (PII)
إعداد لكل project: `otelExport.pii`:
| الوضع | identity و user.id | أرقام التليفونات | names |
|---|---|---|---|
| `full` | as-is | as-is | as-is |
| `hashed` (**default**) | HMAC-SHA256 (بـ key سري للـ project)، فثابت وقابل للربط بس مش قابل للعكس | آخر 4 أرقام بس | محذوف |
| `none` | محذوف | محذوف | محذوف |

### 3.5 التنفيذ (Reliability)
- **Outbox:** الـ webhook handler **مبيبعتش** OTel مباشرة. بيخزن الحدث بس.
- **Job `otel-export`** (كل 5 ثواني): بيقرا الأحداث الجديدة من `webhook_events` بعد `otel_export_cursor`، ويحوّلها، ويبعتها batch (≤ 512 record)، ويحدّث الـ cursor **بعد** النجاح بس.
- **Retry** بـ exponential backoff. لو الـ collector وقع ساعة، مفيش حاجة بتضيع (الـ events محفوظة 30 يوم).
- **Spans الـ rooms:** بتتبعت لما `room_sessions.ended_at` يتحط (بما فيها الـ reconcile).
- **Idempotency:** الـ IDs deterministic، فلو اتبعت مرتين الـ backend غالباً بيعمل dedupe (أو بيظهر مكرر، وده مقبول).
- **Backfill:** زرار للـ platform-admin: "Re-export from date X" (في حدود الـ retention).

### 3.6 الإعدادات (Platform ← Telemetry)
```yaml
otelExport:
  enabled: true
  endpoint: http://otel-collector.observability.svc:4318   # OTLP/HTTP
  protocol: http/protobuf          # أو grpc
  headers: { }                     # من secret لو محتاج auth
  signals: { traces: true, logs: true, metrics: true, audit: false }
  metricsInterval: 30s
  # per project (Project ← Settings):
  #   enabled, pii: hashed|full|none
```
- **Test export:** زرار بيبعت trace و log تجريبيين ويعرض النتيجة.
- **Status:** آخر export، و records/دقيقة، و failures، و الـ lag (الفرق بين آخر event وآخر export).
- **Trace link template:** `https://signoz.example.com/trace/{traceId}`. الـ Session detail فيه زرار **"Open trace"** بيفتح الـ trace في الـ backend بتاعك.

### 3.7 LiveKit server metrics عن طريق OTel
مش محتاج الـ Console: الـ OTel Collector يعمل scrape لـ `:6789` بـ `prometheus` receiver ويبعتها لنفس الـ backend. (مثال config في `deploy/otel/collector-example.yaml`، Phase 2.)

### 3.8 الـ Agents
- الـ LiveKit Agents framework بيدعم OTel traces. الـ workers يبعتوا لنفس الـ collector.
- **الربط:** الـ agent يحسب `trace_id` من `room_sid` (نفس الطريقة في 3.2)، أو يضيف `livekit.room.sid` كـ attribute. وكده الـ trace بتاع الـ room في الـ backend بيبان فيه الـ agent (STT، و LLM، و TTS) جنب الـ participants.
- ده **البديل الـ self-hosted لـ Agent Insights** بتاعة LiveKit Cloud (Phase 3).

---

## 4. Wide Event Log: متابعة الـ room والاتصال وكل حاجة — Phase 2

### 4.1 الفكرة
بدل أحداث صغيرة متفرقة ("joined"، "track published"، "left") محتاج تجمّعها بإيدك، الـ Console بيطلّع **event واحد عريض (wide event) لكل وحدة شغل** لما تخلص. الـ event ده فيه **كل** المعلومات عنها (30 لـ 60 attribute). كده تقدر تسأل أي سؤال بفلتر و group-by واحد، من غير joins:
- "كل الاتصالات اللي اتقطعت (aborted) النهاردة، متجمعة حسب الـ kind."
- "متوسط مدة مكالمات الـ SIP لكل trunk الأسبوع ده."
- "الـ rooms اللي فيها agent ومحدش فضل فيها أكتر من دقيقة."
- "المشارك X: كل اتصالاته، ومدتها، وسبب الخروج."

> **الـ Raw events** (`webhook_events`) بتفضل موجودة للـ timeline والـ debugging. **الـ Wide events** هي اللي بنحلل عليها.

### 4.2 أنواع الـ Wide events

| Type | بيتطلع امتى | الوحدة |
|---|---|---|
| `room.session` | الـ room تخلص (أو reconcile) | room session كاملة |
| `participant.session` | المشارك يخرج (left، أو aborted، أو removed، أو reconcile) | **اتصال واحد** لمشارك في room |
| `egress.job` | `egress_ended` | تسجيل أو بث |
| `ingress.session` | `ingress_ended` | بث داخل |
| `sip.call` | المكالمة تخلص | مكالمة |
| `agent.session` | الـ agent participant يخرج | جلسة agent في room |
| `console.request` | كل API/MCP request يخلص | طلب للـ Console (مين عمل إيه، والمدة، والنتيجة، والـ LiveKit calls) |
| `console.job` | كل job run | reconcile، و deprovision، و export… |
| `deprovision.run` | كل عملية طرد | مين اتشال، واتطرد من كام room |

### 4.3 الـ Attributes (أمثلة كاملة)

**`participant.session`** (أهم نوع لمتابعة **الاتصال**):
| المجموعة | Attributes |
|---|---|
| Identity | `project`، و `connection`، و `room.name`، و `room.sid`، و `participant.sid`، و `participant.identity` (حسب الـ PII mode)، و `participant.name`، و `participant.kind`، و `user.id` (kc_sub)، و `agent.name` |
| Time | `joined_at`، و `left_at`، و `duration_s`، و `joined_after_room_start_s` |
| Connection | `left_reason` (left، و aborted، و removed، و reconciled)، و `disconnect_reason` (من LiveKit)، و **`rejoin_index`** (رقم المحاولة لنفس الـ identity في نفس الـ room)، و **`is_rejoin`**، و `time_since_previous_leave_s` (لو قصير يبقى reconnect بسبب مشكلة شبكة)، و `node`/`region` (لو متاح)، و `client.sdk`/`client.os`/`client.browser` (**لو LiveKit بيبعته في الـ webhook**، ويتأكد وقت التنفيذ) |
| Media | `tracks.published`، و `has_audio`، و `has_video`، و `has_screenshare`، و `mute_events`، و `first_publish_after_join_s` |
| Permissions | `can_publish`، و `can_subscribe`، و `hidden`، و `token.issued_by_console` |
| SIP | `sip.call_id`، و `sip.trunk_id`، و `sip.direction`، و `sip.from` و `sip.to` (masked) |
| Correlation | `trace_id`، و `span_id` (نفس الـ deterministic IDs)، و `removed_by` (لو kick)، و `deprovision` (bool) |

**`room.session`:**
`project`، و `room.name`، و `room.sid`، و `started_at`، و `ended_at`، و `duration_s`، و `ended_reason`، و `participants.unique`، و `participants.peak`، و `participants.by_kind.{standard,agent,sip,ingress,egress}`، و **`connections.total`**، و **`connections.aborted`**، و **`connections.rejoins`**، و `abort_rate`، و `time_to_first_participant_s`، و `empty_duration_s`، و `recording.count`، و `recording.minutes`، و `egress.failed`، و `sip.calls`، و `agent.names[]`، و `agent.present`، و `config.max_participants`، و `config.empty_timeout`، و `metadata.keys[]`، و `created_by` (Console/API)، و `trace_id`.

**`sip.call`:** `direction`، و `trunk_id`، و `dispatch_rule_id`، و `from`/`to` (masked)، و `status`، و `end_reason`، و `ring_duration_s`، و `talk_duration_s`، و `transferred`، و `transfer_to` (masked)، و `agent.name`، و `room.name`، و `trace_id`.

**`console.request`:** `route`، و `method`، و `status`، و `duration_ms`، و `actor.sub`، و `actor.via` (web، و mcp، و service)، و `mcp.tool`، و `project`، و `livekit.calls`، و `livekit.duration_ms`، و `db.queries`، و `error.type`، و `request_id`، و `trace_id`.

> القوائم دي هي **الحد الأدنى**. أي attribute جديد بيتضاف من غير migration (JSONB).

### 4.4 البناء (من فين بتيجي البيانات؟)
- **مصدرها الوحيد:** الـ raw webhooks + جداول الـ history + الـ audit. **مفيش مصدر جديد.**
- **Job `wide-events`:** لما `participant_sessions.left_at` أو `room_sessions.ended_at` أو غيرهم يتحط، الـ job بيجمّع كل البيانات المرتبطة ويحسب الـ derived fields (rejoin_index، و abort_rate، …) ويكتب event واحد في `wide_events`.
- **`console.request`:** بيتكتب من middleware في آخر كل request (async، ميبطّأش الرد).
- **حدود معروفة:** LiveKit OSS مبيبعتش connection quality ولا ICE details في الـ webhooks. فـ **فشل الاتصال قبل الـ join** (ICE failed، أو firewall) **مش هيظهر** من السيرفر. **الحل (Phase 3، اختياري):** تطبيقاتكم تبعت client-side events (OTel من المتصفح أو الموبايل) لنفس الـ collector، ومعاها `livekit.room.sid` و `livekit.participant.identity`. والـ Console يقدر يعرض رابط ليها من الـ timeline.

### 4.5 التخزين
```sql
wide_events (
  id uuid PK, project_id uuid,               -- NULL للـ platform-level
  type text NOT NULL,                        -- participant.session …
  ts_start timestamptz NOT NULL, ts_end timestamptz NOT NULL, duration_ms bigint,
  -- أعمدة مرفوعة (promoted) للفلاتر الشائعة:
  room_name text, identity text, kind text, status text,
  trace_id text,
  attrs jsonb NOT NULL                       -- كل الباقي
) PARTITION BY RANGE (ts_end)
INDEX (project_id, type, ts_end DESC), INDEX (project_id, room_name), INDEX (project_id, identity),
GIN (attrs jsonb_path_ops)
```
- Retention: **13 شهر** (default)، و drop partition.
- **لو الحجم كبر جداً** (ملايين الأحداث في اليوم): الـ Explorer يقدر يتحول يقرا من ClickHouse (اللي ممكن يكون موجود في الـ OTel backend، زي SigNoz). **ده قرار مستقبلي**، والـ Postgres كفاية للبداية.

### 4.6 الـ Explorer (شاشة في الـ Console)
```
Event Log › Explore                                     [Last 24h ▾]  [Save view]
Type: [participant.session ▾]
Where: [left_reason = aborted] [kind = sip] [+ filter]
Group by: [sip.trunk_id ▾]    Show: [count ▾] [p95(duration_s)] [+]
┌ chart (count over time, per group) ─────────────────── [View as table] ┐
└────────────────────────────────────────────────────────────────────────┘
TRUNK            COUNT   P95 DURATION   ABORT RATE
telnyx-main        42        31s           18%      ▸
pbx-office          5        12s            4%      ▸
── events (click → event detail: كل الـ attributes + Open timeline + Open trace) ──
```
- **Filters على أي attribute** (autocomplete من الـ keys الموجودة فعلاً)، و operators: `=`، و `!=`، و `in`، و `contains`، و `>`، و `<`، و `exists`.
- **Group by** لحد 2 attributes، و **Aggregations:** count، و count_distinct، و avg، و p50، و p95، و max، و sum.
- **Event detail:** كل الـ attributes (JSON + جدول)، و روابط: Room timeline، و Participant (Where is)، و **Open trace** (في الـ OTel backend).
- **Saved views** و URL state (كل حاجة في الـ URL).
- **"Follow"** لـ room أو participant: الـ live raw events + الـ wide events بتاعته في صفحة واحدة، وده الـ **متابعة** اللي إنت عايزها.
- **Export:** CSV أو JSON.
- **Permissions:** `events:read` (operator وطالع). و `console.request` و `console.job` لـ `audit:read` بس.

### 4.7 الـ Wide events في OTel
- كل wide event بيتبعت كـ **OTel log record** واحد: `event_name = livekit.wide.<type>`، وكل الـ attributes كـ log attributes (بعد الـ PII mode)، ومعاه `trace_id`.
- يعني نفس الـ Explorer تقدر تعمله في SigNoz أو Grafana/Loki أو أي backend، والـ Console **مش** المكان الوحيد.

### 4.8 MCP
- Tool `query_events` (`events:read`): type، و filters، و group_by، و aggregation، و time range ← نتيجة كجدول. **query builder structured بس، مش SQL.**
- Tool `follow_room` / `participant_history`: الـ wide events لـ room أو شخص.

---

## 5. Alerts مقترحة
| Alert | الشرط |
|---|---|
| `ConsoleWebhooksStalled` | مفيش webhooks 10 دقايق، وفيه rooms شغالة |
| `ConsoleWebhookVerifyFailures` | > 0 خلال 5 دقايق |
| `ConsoleLiveKitApiErrors` | error rate > 5% لمدة 5 دقايق |
| `ConsoleHighLatency` | p95 > 1s لمدة 10 دقايق |
| `ConsoleJobsFailing` | reconcile أو deprovision أو otel-export فشل 3 مرات ورا بعض |
| `ConsoleOtelExportLag` | lag > 5 دقايق |
| `ConsoleDeprovisionLag` | user disabled ولسه في room بعد 5 دقايق |
| `LiveKitNodeCpuHigh` | > 80% لمدة 5 دقايق |
| `EgressFailures` | > 3 في 10 دقايق |
| `SipCallFailureRate` | > 10% في 15 دقيقة |

الـ alerts دي بتتعرّف في الـ backend بتاعك (Prometheus Alertmanager أو SigNoz أو Grafana) على الـ metrics اللي فوق. والـ Console مبيعيدش بناء نظام alerts (الـ Alerts جوه الـ Console في Phase 3 بس للحاجات اللي ملهاش metric).

## 6. Grafana / Backend dashboards
- Dashboard للـ Console (self-telemetry).
- Dashboard لـ LiveKit (Prometheus metrics).
- Dashboard للـ sessions (OTel Export metrics لكل project).
- **الـ Console بيعرض روابط** ليهم من صفحة Health. **مش بيعيد بنائهم.**
