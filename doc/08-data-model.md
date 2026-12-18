# 08 — نموذج البيانات (Postgres)

## 1. قواعد عامة
- **IDs:** `uuid` (v7، عشان الترتيب الزمني) لكل الجداول بتاعتنا. والـ IDs بتاعة LiveKit (`RM_…`، و `PA_…`، و `EG_…`) بتتخزن كـ `text` في أعمدة منفصلة.
- **الوقت:** `timestamptz` دايماً، والتخزين UTC.
- **Multi-tenancy:** أي جدول بيانات فيه `project_id uuid NOT NULL REFERENCES projects(id)` + index. **وفيه Row-Level Security** (شوف القسم 4).
- **Migrations:** Drizzle (drizzle-kit)، وكل migration متراجعة، و **مفيش تعديل لـ migration اتنشرت**.
- **الجداول الكبيرة** (`webhook_events`، و `participant_sessions`، و `track_events`، و `audit_log`) بتتعمل **partition بالشهر** (range على `created_at`/`at`). كده الـ retention = `DROP PARTITION`.

## 2. الجداول

### 2.1 المنصة
```sql
connections (
  id uuid PK,
  name text UNIQUE NOT NULL,
  url text NOT NULL,                    -- https://livekit.example.com
  api_key text NOT NULL,
  api_secret_ref text NOT NULL,         -- اسم الـ env/secret file، مش القيمة
  mode text NOT NULL CHECK (mode IN ('shared','dedicated')),
  prometheus_url text,
  status text NOT NULL DEFAULT 'unknown',
  last_webhook_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
)

projects (
  id uuid PK,
  slug text UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'),
  name text NOT NULL,
  connection_id uuid NOT NULL REFERENCES connections(id),
  room_prefix text NOT NULL,            -- 'support--' أو '' (dedicated/default)
  keycloak_group text NOT NULL,         -- '/projects/support'
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, room_prefix)   -- مفيش prefixين زي بعض على نفس الـ cluster
)
-- قاعدة: على connection من نوع shared، مفيش project يبقى room_prefix = '' إلا project واحد بس (default)
```

### 2.2 الهوية والـ Sessions
```sql
users_seen (sub text PK, display_name text, email text, last_seen_at timestamptz, disabled_at timestamptz)
-- cache للعرض بس. Keycloak هو الأصل.

auth_sessions (
  id text PK,                           -- random 32 bytes base64url
  sub text NOT NULL, kc_sid text,       -- kc_sid للـ back-channel logout
  tokens_enc bytea NOT NULL,            -- AES-256-GCM
  csrf_token text NOT NULL,
  created_at, last_used_at, expires_at timestamptz NOT NULL,
  ip inet, user_agent text
)
INDEX (sub), INDEX (kc_sid)
```

### 2.3 History (من الـ webhooks)
```sql
webhook_events (
  id uuid PK, connection_id uuid NOT NULL,
  event_id text NOT NULL,               -- id من LiveKit
  event text NOT NULL, room_name text,
  project_id uuid,                      -- NULL = unassigned
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL, processed_at timestamptz, error text,
  UNIQUE (connection_id, event_id, received_at)  -- dedupe (مع الـ partition key)
)

room_sessions (
  id uuid PK, project_id uuid NOT NULL,
  room_sid text NOT NULL, room_name text NOT NULL,   -- الاسم الكامل بالـ prefix
  started_at timestamptz NOT NULL, ended_at timestamptz,
  ended_reason text,                    -- 'finished' | 'reconciled'
  peak_participants int DEFAULT 0,
  has_recording bool DEFAULT false, has_sip bool DEFAULT false, has_agent bool DEFAULT false,
  metadata jsonb,
  UNIQUE (room_sid)
)

participant_sessions (
  id uuid PK, project_id uuid NOT NULL, room_session_id uuid NOT NULL,
  participant_sid text NOT NULL, identity text NOT NULL, name text,
  kind text NOT NULL,                   -- standard | ingress | egress | sip | agent
  kc_sub text,                          -- = identity لو موظف، أو من attributes
  joined_at timestamptz NOT NULL, left_at timestamptz,
  left_reason text,                     -- left | aborted | removed | reconciled
  attributes jsonb,
  sip_from text, sip_to text            -- لو kind=sip
)
INDEX (project_id, identity), INDEX (project_id, kc_sub), INDEX (room_session_id)

track_events (id, project_id, participant_session_id, track_sid, kind, source, event, at)
```

### 2.4 الميديا والتليفونات
```sql
egress_jobs (
  egress_id text PK, project_id uuid NOT NULL, room_name text,
  type text NOT NULL, status text NOT NULL,
  request jsonb NOT NULL,               -- الطلب الأصلي (من غير secrets)
  started_by_sub text,                  -- NULL لو اتعمل من برّه الـ console
  started_at, ended_at timestamptz, error text
)

recordings (
  id uuid PK, project_id uuid NOT NULL, egress_id text REFERENCES egress_jobs,
  storage_target_id uuid NOT NULL, object_key text NOT NULL,
  content_type text, duration_ms bigint, size_bytes bigint,
  created_at timestamptz, expires_at timestamptz,
  legal_hold bool DEFAULT false, deleted_at timestamptz
)

storage_targets (id, project_id, name, kind 's3', bucket, region, endpoint, path_prefix, credentials_ref)
egress_presets (id, project_id, name, type, options jsonb, created_by)

ingress_items (ingress_id text PK, project_id, name, type, room_name, created_by_sub, created_at)

sip_ownership (resource_id text PK, resource_type text, project_id uuid NOT NULL, created_by_sub, created_at)
-- resource_type: inbound_trunk | outbound_trunk | dispatch_rule

sip_calls (id uuid PK, project_id, sip_call_id text, direction, trunk_id, from_number, to_number,
           room_name, participant_identity, status, started_at, ended_at, end_reason)
```

### 2.5 Agents
```sql
agent_definitions (id, project_id, agent_name text, description, health_url text)
-- قائمة الـ agents المعروفة (للـ dropdown والـ health)
```

### 2.6 الإدارة
```sql
audit_log (
  id uuid PK, at timestamptz NOT NULL DEFAULT now(),
  project_id uuid,                      -- NULL = platform-level
  actor_sub text NOT NULL, actor_name text, via text NOT NULL,   -- web | mcp | service | system
  client_id text, ip inet, request_id text,
  action text NOT NULL,                 -- 'participant.remove', 'egress.start' …
  target_type text, target_id text,
  result text NOT NULL,                 -- success | denied | error
  details jsonb                         -- params + diff (من غير secrets أو tokens)
)
-- append-only: الـ DB role بتاع التطبيق معهوش UPDATE ولا DELETE على الجدول ده

project_settings (project_id uuid PK, settings jsonb NOT NULL)
-- retention، و token TTL limits، و default theme/lang …

usage_snapshots (project_id, bucket_start timestamptz, participant_minutes bigint, rooms int, peak_participants int, egress_minutes bigint, sip_minutes bigint)
```

### 2.7 Wide events و OTel export
```sql
wide_events ( … )            -- التعريف الكامل في 12-observability.md §4.5 (partitioned بالشهر)

otel_export_state (
  stream text PK,            -- 'webhook_events' | 'wide_events' | 'room_spans' | 'audit'
  cursor_ts timestamptz, cursor_id uuid,
  last_success_at timestamptz, last_error text, failures int DEFAULT 0
)

telemetry_settings (scope text PK,   -- 'platform' أو project_id
  settings jsonb NOT NULL)            -- endpoint، و signals، و pii mode، و trace link template
```

### 2.8 Flows (Phase 3، اختياري)
شوف [15-optional-flow-builder.md](15-optional-flow-builder.md).

## 3. ربط الـ webhook بالـ project
```
webhook يوصل على /webhooks/livekit/{connectionId}
  → room_name = event.room.name
  → projects على الـ connection دي مرتبة بطول الـ prefix (الأطول الأول)
  → أول project الـ room_name يبدأ بالـ prefix بتاعه  ← ده الـ project
  → لو مفيش: project_id = NULL (unassigned) — بيظهر للـ platform-admin بس
```

## 4. Row-Level Security (طبقة حماية تانية)
- كل transaction بتبدأ بـ `SET LOCAL app.project_ids = '{...}'` و `app.is_platform_admin = 'true|false'`.
- Policy على كل جدول بيانات: `project_id = ANY(current_setting('app.project_ids')::uuid[]) OR current_setting('app.is_platform_admin')::bool`.
- **الـ jobs** (system) ليهم DB role منفصل بـ `BYPASSRLS`.

## 5. Retention الافتراضي
| البيانات | المدة | الطريقة |
|---|---|---|
| `webhook_events` | 30 يوم | drop partition |
| `wide_events` | 13 شهر | drop partition |
| `room_sessions` و `participant_sessions` و `track_events` | 13 شهر | drop partition |
| `recordings` | 90 يوم (حسب الـ project) | job يمسح من S3 وبعدين يعلّم `deleted_at`، ومبيمسحش اللي عليه legal hold |
| `auth_sessions` | لما تخلص + يوم | job |
| `audit_log` | 24 شهر على الأقل | drop partition (بعد export اختياري) |
| `usage_snapshots` | 24 شهر | |
