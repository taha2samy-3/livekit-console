# 15 — (اختياري) Flow Builder بالـ Blocks و Agent Worker

> ⚠️ **الملف ده اختياري ومش جزء من الـ Console الأساسي.** الـ Console بيشتغل 100% من غيره.
> **الحالة:** مؤجّل. **مش هيتنفذ** غير لو صاحب المشروع وافق صراحةً (ADR-009 في [17-decisions.md](17-decisions.md)).

## 1. ليه ده محتاج "agent"؟ (السؤال اللي اتسأل)
- **الـ Console نفسه مش محتاج agent.** هو واجهة + backend بيكلموا LiveKit APIs.
- لكن لو عايز **تبني AI بيتكلم مع الناس** (يرد على مكالمات، ويساعد في اجتماع) بالـ blocks والـ prompts من الشاشة، فإنت كده رسمت **وصفة**. والوصفة محتاجة **حد ينفّذها**:
  - LiveKit server بيوصّل صوت وصورة. **ميعرفش يشغّل prompt** ولا يكلم LLM.
  - في LiveKit Cloud: الـ Agent Builder بيولّد كود Python، و **LiveKit بتستضيفه** ليك (Cloud only).
  - في الـ self-hosted: **مفيش حد بيستضيفه**. فلازم برنامج (agent worker) شغال في الـ cluster، يقرا الوصفة ويدخل الـ room وينفّذ.
- **لو مش محتاج AI agents، الملف ده كله ملوش لازمة.**

## 2. البديل الأبسط: Automations (من غير agent)
لو المقصود بـ "flow بالـ blocks" هو **أتمتة لأفعال الـ Console** (مش AI)، فده **مش محتاج agent خالص**:
```
WHEN  room started  AND  room name matches "support--*"
THEN  start egress (preset "Meeting 720p")
AND   dispatch agent "support-agent"
```
- **Triggers:** أحداث الـ webhooks (room started، و participant joined، و egress failed، …) أو جدول زمني.
- **Conditions:** على الـ attributes.
- **Actions:** أي action موجود في الـ Service Layer (start egress، و dispatch، و send data، و webhook خارجي، و notify).
- بيتنفذ في الـ Jobs Worker بتاع الـ Console، **مفيش برنامج جديد**.
- **ده مرشح لـ Phase 3** لو اتطلب.

## 3. لو اتقرر نعمل AI Flow Builder

### 3.1 المكونات
```mermaid
flowchart LR
    E[Flow Editor<br/>في الـ Console] -- save --> DB[(flow_versions)]
    DB -- publish --> P[published pointer]
    D[Dispatch<br/>metadata: flow=support, version=7] --> W[Generic Flow Agent<br/>Python · LiveKit Agents]
    W -- "GET /api/v1/agent-runtime/flows/support/7<br/>(service token)" --> DB
    W -- joins --> R[Room]
```
- **Generic Flow Agent:** worker **واحد** بـ `agent_name = "flow-agent"`، مكتوب بـ Python (LiveKit Agents)، بيقرا `flow` و `version` من الـ dispatch metadata، ويجيب التعريف من الـ Console (service account)، ويعمل له cache، وينفّذ.
- **ليه مش code generation؟** النشر بياخد ثواني (مجرد pointer)، والـ rollback سهل، والـ builder ميقدرش ينفّذ كود عشوائي.

### 3.2 الـ Blocks (أقل نسخة)
| Block | الوظيفة |
|---|---|
| Start / End | |
| Pipeline | STT و LLM و TTS (أو realtime model)، و VAD، و turn detection |
| Instructions | prompt version لمرحلة |
| Say | جملة ثابتة (فيها variables) |
| Collect | يجمع قيمة (string، و number، و date، و phone) مع validation |
| Branch | if/else على variable |
| Intent router | LLM يصنّف، و edges لكل intent |
| HTTP tool | function tool (URL من allowlist بس) |
| MCP tool | tools من MCP server (من allowlist) |
| Handoff | flow تاني |
| SIP transfer | تحويل المكالمة |
| Escalate | إشعار operator |

### 3.3 قواعد إلزامية
- **Immutable versions:** الـ version اللي اتنشرت متتعدلش.
- **Validation** قبل الـ publish: مفيش nodes مفصولة، وكل variable متعرّف، وكل prompt و credential موجود.
- **Accessibility:** الـ canvas (React Flow) **لازم** يبقى ليه **List view** بديل (شجرة تتعدّل بالكيبورد) عشان WCAG 2.5.7، واتجاه الـ flow من فوق لتحت (يتجنب مشكلة RTL).
- **Decided diagram, layout & crash-recovery architecture (ADR-009 / ADR-018, 2026-12-21 — approved):**
  - **Model:** Hybrid (`Single Prompt` + LiveKit `AgentTask` / `TaskGroup` + `Tools` / `Handoff`), not a rigid freeform node-edge state machine.
  - **Layout:** Top-to-Bottom (`TB`) so RTL/LTR does not invert edge direction.
  - **UI library:** Dual view over one JSON source of truth — keyboard-editable List/Tree editor (default accessible path, WCAG 2.5.7) + lazy-loaded **`@xyflow/react`** canvas with **`@dagrejs/dagre`** (~60KB synchronous TB layout, replacing ~1.5MB `ELKjs`). Canvas `--xy-*` tokens bind to semantic design tokens so Light, Dark, and High Contrast all pass WCAG AA.
  - **Crash recovery & resumability (critical):** Every execution creates a `flow_runs` row pinned to an immutable `flow_version`, tracking `current_node_id`, monotonic `seq` (optimistic locking), `attempt`, `lease_owner`/`lease_expires_at`, collected variables (`state_json`), and `completed_tools` (idempotency keys so side-effecting HTTP/MCP tools are never re-run twice after a crash). Every step appends to `flow_checkpoints`. On restart, the worker calls `resume` to reclaim expired leases and continue from the exact node.
- **Secrets:** الـ flow بيشاور على اسم credential. والـ worker بياخد القيمة من K8s Secret، **مش** من الـ flow JSON.
- **SSRF:** HTTP و MCP tools بـ allowlist، و منع private ranges.
- **Observability:** الـ worker يبعت OTel traces (span لكل block)، و `trace_id` deterministic من `room_sid` (شوف [12 §3.2](12-observability.md)).

### 3.4 البيانات
```sql
flows (id, project_id, slug, name, created_by)
flow_versions (flow_id, version int, definition jsonb, schema_version int, status, created_by, published_by, created_at)
flow_pointers (flow_id, environment 'staging'|'production', version)
prompts (id, project_id, slug, name) / prompt_versions (prompt_id, version, body, variables jsonb, lang, created_by)
```

### 3.5 الحجم
ده **مشروع لوحده تقريباً** (editor، و runtime، و versioning، و testing). تقدير: **حجم Phase 2 كاملة**. وعشان كده مؤجل.
