# Phase 2: خطة التنفيذ

> الخطة دي بتحوّل جدول Phase 2 في [16-roadmap.md](16-roadmap.md) لـ **7 مراحل**، وكل مرحلة **PR واحد**.
> الـ PR مش بيتعمله merge غير لما الـ CI كله يبقى أخضر (check، و integration، و deploy، و E2E). والـ docs بس ممكن تدخل من غير انتظار.
> أي قرار بيتاخد أثناء التنفيذ بيتسجّل في [CHANGELOG.md](CHANGELOG.md) كـ IMP-xxx. والقواعد R1–R13 في [18](18-ai-implementation-guide.md) سارية زي Phase 1.

> **الحالة (2026-12-18):** M0 ✅ (#18)، و M1+M2 ✅ (#19). ‏M3 لـ M6 مع بعض في PR B، والناقص من PR A معاهم. التفاصيل في [21-phase2-gaps.md](21-phase2-gaps.md)، والقرارات IMP-036 لـ IMP-057 في [CHANGELOG.md](CHANGELOG.md).

## الهدف ومعايير القبول

**الهدف:** كل قدرات LiveKit الـ OSS (egress، و ingress، و SIP، و agents) متاحة من الـ Console، والبيانات بتطلع كـ OTel، وفيه متابعة كاملة بالـ wide events.

**معايير القبول** (من doc/16)، وجنب كل واحد المرحلة اللي بتحققه:

| المعيار | المرحلة |
|---|---|
| تسجيل اجتماع بـ preset، وتشغيله وتحميله من الـ Console، ويتمسح تلقائي بعد الـ retention | M1 |
| بث RTMP من OBS يدخل room | M2 |
| مكالمة داخلة توصل لـ room + agent، ومكالمة خارجة من الـ Console، والـ test call wizard بيبيّن الخطوة اللي فشلت | M3 |
| كل room session بتظهر كـ trace في الـ OTel backend، و "Open trace" بيفتحها | M5 |
| الـ Explorer يجاوب "الاتصالات اللي اتقطعت النهاردة حسب الـ kind" في أقل من 2 ثانية على بيانات شهر | M4 |
| الـ PII mode `hashed` مبيطلّعش أي identity أو رقم كامل (test) | M5 |

---

## القرارات (اتحسمت)

| # | القرار | ليه |
|---|---|---|
| D1 | **Storage:** SeaweedFS (S3 API) في الـ dev والـ CI، و **S3 حقيقي في production** | الـ Console بيكلم S3 API بس، فالكود واحد. والـ credentials في production بالمرجع (Secret)، مش في الـ DB |
| D2 | **OTel كامل: traces و metrics و logs بـ OTLP، ومن غير أي ربط بـ backend معيّن** | الـ backend ممكن يبقى SigNoz أو Datadog أو غيرهم: الـ Console بيطلّع OTLP قياسي لـ OTel Collector، والـ Collector هو اللي بيوجّه. و "Open trace" مجرد link template في الإعدادات. في الـ CI الـ Collector بيكتب لملف، والـ tests بتتأكد من الـ 3 signals. وفي الـ dev فيه Jaeger للـ traces بس، كأداة مساعدة |
| D3 | **SIP في الـ CI ضد SIPp**، مش trunk حقيقي | مكالمة حقيقية محتاجة مزوّد. SIPp بيمثّل الطرف التاني (داخل وخارج) |
| D4 | **الشغل التقيل (egress، و ingress، و SIP، و perf) في الـ CI بس** | جهاز التطوير 8GB. محليًا: unit و typecheck و lint بس |

---

## M0: البنية التحتية المشتركة

**ليه أول حاجة:** كل اللي بعدها محتاجها، ومن غيرها مفيش egress ولا ingress ولا SIP شغالين.

**المهام:**
1. **Dev compose:** نضيف `redis` (egress و ingress و sip بيتكلموا مع livekit-server عن طريق Redis)، و `livekit/egress` و `livekit/ingress` و `livekit/sip` تحت profiles (`media` و `sip`)، و `deploy/dev/livekit.yaml` يتضاف له `redis:`. الـ versions تتثبّت بالظبط زي باقي الـ images.
2. **Migration جديدة** `0002_media.sql` (مش تعديل في 0001، R12) فيها جداول [08 §2.4–2.7](08-data-model.md): `storage_targets`، و `egress_presets`، و `egress_jobs`، و `recordings`، و `ingress_items`، و `sip_ownership`، و `sip_calls`، و `agent_definitions`، و `usage_snapshots`، و `wide_events` (partitioned بالشهر)، و `otel_export_state`، و `telemetry_settings`. وكل جدول فيه `project_id` عليه RLS policy زي جداول Phase 1.
3. **LiveKit adapter:** نوسّع `livekit/adapter.ts` بـ `EgressClient` و `IngressClient` و `SipClient` و `AgentDispatchClient` من `livekit-server-sdk`، وكل call بيعدّي من `call()` (spans و metrics). أسماء الـ methods والـ fields من الـ SDK نفسه، مش تخمين (R9).
4. **Webhook pipeline:** نعالج `egress_started/updated/ended` و `ingress_started/ended`، ونربطهم بالـ project.
5. **الصلاحيات:** موجودة فعلًا في `packages/shared/src/permissions.ts` (`egress:*`، و `recordings:*`، و `ingress:*`، و `sip:*`، و `agents:*`، و `tokens:create`، و `webhooks:read`، و `events:read`، و `telemetry:settings`، و `project:settings`). كل route جديد لازم يدخل الـ permission matrix test.
6. **CI:** الـ E2E job يشغّل الـ profiles المطلوبة، وفي job منفصل للحاجات التقيلة لو الوقت زاد عن 25 دقيقة.

**إزاي نتأكد:** الـ integration tests للـ migration والـ RLS (project A مبيشوفش صفوف project B في كل جدول جديد)، و `docker compose --profile media up --wait` بيقوم في الـ CI.

---

## M1: Storage و Egress و Recordings (P2-01، و P2-02، و P2-03)

**المهام:**
1. **Storage targets (P2-01):** CRUD على مستوى الـ project (`project:settings`). الـ credentials **مش بتتخزن في الـ DB**: `credentials_ref` اسم Secret/env بس (R5). وزرار "Test" بيعمل `PutObject` + `DeleteObject` على مفتاح تجريبي. وكمان presigned URLs قصيرة العمر (5 دقايق) للتحميل والتشغيل.
2. **Egress (P2-02):**
   - Wizard بالـ 5 أنواع: room composite، و web، و participant، و track composite، و track ([06 §2.6](06-gui.md)).
   - قبل التنفيذ: نقيّم `StartEgress` الـ generic زي ما [04](04-livekit-capabilities.md) بيقول. لو بيغطي الخمسة نستخدمه، ونسجّل القرار في الـ CHANGELOG.
   - Presets لكل project (`egress_presets`).
   - Active و history، و stop، و تغيير الـ layout، و stream URLs (add/remove).
   - Job اسمه `reconcile-egress` كل دقيقة: يقارن `ListEgress` بـ `egress_jobs` ويقفل اللي خلص من غير webhook.
   - Audit على start و stop و update.
3. **Recordings (P2-03):**
   - Library (فلتر بالـ room والتاريخ)، و player (presigned URL)، و download (**بيتعمله audit**، doc/13).
   - Retention job: يمسح الـ object من الـ storage وبعدين يعلّم `deleted_at`، **ماعدا** اللي عليه `legal_hold`.
   - Legal hold on/off (`recordings:delete`) مع audit.
4. **UI:** صفحات Egress و Recordings في الـ sidebar حسب الصلاحية، و i18n ar/en، والـ RTL.

**الاختبارات:** unit للـ wizard → request mapping وللـ retention (legal hold مبيتمسحش)، و integration للـ reconcile، و **E2E 7**: start egress من preset ← recording يظهر ← play ← download URL ← audit.

**المعيار:** "تسجيل اجتماع بـ preset، وتشغيله وتحميله، ويتمسح بعد الـ retention" (الـ retention بيتجرّب بـ retention صغير في الـ test).

---

## M2: Ingress و Tokens و Playground و Webhooks viewer (P2-04، و P2-08، و P2-09، و P2-10)

**المهام:**
1. **Ingress (P2-04):** create بـ RTMP و WHIP و URL، و **الـ stream key بيظهر مرة واحدة بس** بعد الإنشاء (مبيتخزنش عندنا)، و rotate (= delete + create بنفس الإعدادات)، و status حي من الـ webhooks، و delete. الـ room name بيعدّي من `roomScope` (R6).
2. **Tokens (P2-08):** Token Service على الـ server (`tokens:create`): الـ identity والـ grants، والـ TTL مقيّد بـ project settings، والـ room مقيّد بالـ prefix. والـ token نفسه **مبيتسجّلش** في الـ audit (بس الـ grants والـ TTL).
3. **Playground (P2-09):** join بـ `livekit-client` من المتصفح بـ token قصير، ووضع observe (subscribe بس) و hidden، و events panel بيعرض أحداث الـ room live.
4. **Webhooks viewer (P2-10):** قايمة `webhook_events` (فلتر بالنوع والـ room)، و status (آخر event، والأخطاء)، و "Send test event" بيعدّي في نفس الـ pipeline ومتعلّم إنه test.

**الاختبارات:** unit لحدود الـ TTL والـ prefix في الـ tokens، و E2E: ingress بيتعمل ← `ffmpeg` بيبعت RTMP في الـ CI ← الـ room بيظهر فيها participant من نوع ingress.

**المعيار:** "بث RTMP من OBS يدخل room" (في الـ CI بـ ffmpeg بدل OBS، ونفس البروتوكول).

---

## M3: SIP و Test call wizard و Agents (P2-05، و P2-06، و P2-07)

**المهام:**
1. **SIP (P2-05):**
   - Inbound و outbound trunks: الـ credentials **write-only** (بتتبعت لـ LiveKit ومبترجعش في الـ API ولا الـ UI).
   - Dispatch rules: الـ room prefix **مفروض** من الـ project (مش قابل للتعديل).
   - `sip_ownership`: كل trunk و rule متسجّل للـ project بتاعه، و `ListSIP*` بيتفلتر بيه (LiveKit نفسه مفيهوش projects).
   - Calls live و history (`sip_calls` من الـ webhooks والـ participant attributes)، و outbound call (`sip:call`)، و transfer، و **masking للأرقام** في الـ UI والـ logs حسب الصلاحية.
2. **Test call wizard (P2-06):** خطوات بتطلع بـ SSE (trunk موجود ← dispatch rule بيطابق ← الـ room اتعملت ← participant دخل ← الصوت شغال)، وكل خطوة بتقول نجحت ولا فشلت وليه.
3. **Agents (P2-07):** active agents (participants من نوع agent)، و dispatches (create، و list، و delete)، و `agent_definitions` (اسم + health URL)، وفحص الـ health من الـ jobs.

**الاختبارات:** unit لـ masking ولفلترة الـ ownership، و integration: project A مبيشوفش trunks بتاعة B، و **E2E 8**: الـ wizard ضد SIPp (مكالمة داخلة ناجحة، ومكالمة بـ trunk غلط بتبيّن الخطوة اللي فشلت).

**المعيار:** "مكالمة داخلة توصل لـ room + agent، ومكالمة خارجة، والـ wizard بيبيّن الخطوة اللي فشلت" (الـ agent في الـ test هو bot بسيط بـ `agent_name`).

---

## M4: Wide events و Event Log Explorer (P2-11، و P2-12)

**المهام:**
1. **البناء (P2-11):** job بيحوّل `webhook_events` و `participant_sessions` و `track_events` و `sip_calls` و `egress_jobs` لـ wide events ([12 §4.2–4.4](12-observability.md)): صف واحد لكل اتصال، فيه كل الـ attributes (المدة، وسبب الخروج، والـ kind، والـ region، و…). والـ job idempotent وبيكمّل من cursor.
2. **`console.request` middleware:** wide event لكل request على الـ API (route، و actor، و status، و duration، و trace id).
3. **التخزين:** `wide_events` partitioned بالشهر، و indexes على `(project_id, type, at)` و GIN على الـ attributes، و retention من project settings.
4. **Explorer (P2-12):** query builder (فلاتر بالـ attributes، من غير SQL حر)، و group by، و aggregations (count، و p50، و p95، و sum)، و follow (live tail بـ SSE)، و saved views. الـ queries بتتبني من whitelist (زي R13 بتاعة PromQL).

**الاختبارات:** unit للـ builder (مفيش injection، والـ fields من whitelist بس)، و **perf test**: seed شهر بيانات (مثلًا 5 مليون wide event) في الـ CI، والـ query "الاتصالات اللي اتقطعت النهاردة حسب الـ kind" لازم تخلص في أقل من 2 ثانية، ولو مش كده نضيف index أو rollup.

**المعيار:** الـ Explorer في أقل من 2 ثانية على بيانات شهر.

---

## M5: OTel Export و Collector example (P2-13، و P2-14)

**المهام:**
1. **Outbox job:** لكل stream (`webhook_events`، و `wide_events`، و `room_spans`، و `audit`) cursor في `otel_export_state`، و retry مع backoff، وعدد الأخطاء ظاهر في Platform.
2. **Traces:** room session = trace، وكل participant session = span، و **IDs deterministic** (hash من الـ room sid والـ participant sid) عشان الـ re-export ميعملش تكرار ([12 §3.2](12-observability.md)).
3. **Logs و metrics:** الـ wide events بتطلع كـ OTel logs، والـ metrics من نفس البيانات.
4. **PII modes:** `full`، و `hashed`، و `none` لكل project. في `hashed` الـ identity والأرقام بتتعمل HMAC بـ secret خاص بالـ project.
5. **Settings و test و re-export:** شاشة (`telemetry:settings`) فيها endpoint، و signals، و PII mode، و trace link template، وزرار test، و re-export لفترة.
6. **"Open trace":** link في الـ session detail وفي الـ Explorer من الـ template.
7. **Collector example (P2-14):** `deploy/otel/collector.yaml`: prometheus receiver لـ LiveKit metrics، و routing لكل project بـ attribute، و exporters.

**الاختبارات:** unit لثبات الـ IDs ولـ PII (**test صريح إن `hashed` مفيهوش أي identity أو رقم كامل** في أي signal)، و integration ضد OTel collector في الـ CI بيكتب لملف، و E2E: session ← "Open trace" ← Jaeger فيه الـ trace.

**المعيار:** كل room session بتظهر كـ trace و "Open trace" بيفتحها، و PII `hashed` آمن.

---

## M6: Command palette و Project settings والقفلة (P2-15، و P2-16، و P2-17)

**المهام:**
1. **Command palette ⌘K (P2-15):** navigation، والبحث عن room أو participant أو session، والأفعال حسب الصلاحية، وكيبورد بالكامل، و RTL.
2. **Project settings (P2-16):** presets، و retention (recordings، و history، و wide events)، و TTL limits للـ tokens، و telemetry. وكل تغيير عليه audit بالـ diff.
3. **القفلة (P2-17):** E2E 7 و 8 أخضر، و `/test` (الـ load test) يتوسّع بـ egress و SIP، و checklist الـ a11y اليدوي يتحدّث بالشاشات الجديدة، و ملف `doc/21-phase2-gaps.md` لمراجعة اللي فات زي ما عملنا في Phase 1.

---

## الترتيب والحجم المتوقع

| المرحلة | PR | يعتمد على | الحجم |
|---|---|---|---|
| M0 البنية التحتية | 1 | — | متوسط |
| M1 Storage و Egress و Recordings | 1 | M0 | كبير |
| M2 Ingress و Tokens و Playground و Webhooks | 1 | M0 | كبير |
| M3 SIP و Wizard و Agents | 1 | M0 | كبير |
| M4 Wide events و Explorer | 1 | M0 (والبيانات من M1–M3 بتزوّده) | كبير |
| M5 OTel export | 1 | M4 | متوسط |
| M6 Palette و Settings والقفلة | 1 | الكل | متوسط |

**المخاطر:**
- **الـ CI time:** الـ egress والـ SIP هيطوّلوا الـ E2E. الحل: jobs منفصلة تشتغل بالتوازي، وكل job بيقوم بس الـ services اللي محتاجها.
- **الـ RAM على جهازك:** مفيش egress ولا SIP محلي. على جهازك بس unit و typecheck و lint، وأي حاجة تانية في الـ CI.
- **فروق الـ SDK:** أي field أو method مش متأكد منه بيتراجع في كود `livekit-server-sdk` و `@livekit/protocol` قبل الاستخدام (R9).
- **حجم الـ wide events:** لو الـ perf test فشل، الحل rollups يومية (بقرار يتسجّل في الـ CHANGELOG)، مش SQL حر.
