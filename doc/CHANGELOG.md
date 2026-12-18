# CHANGELOG — قرارات التنفيذ والفروق عن الوثائق

> حسب [18 §3](18-ai-implementation-guide.md): أي اختلاف بين الوثائق والواقع، أو أي قرار اضطرّينا ناخده وقت التنفيذ، بيتسجل هنا كمرجع.
> **الصيغة:** ID، والمهمة، والقرار، والسبب، وهل محتاج رد من صاحب المشروع.
> القرارات الكبيرة (ADRs) لسه في [17-decisions.md](17-decisions.md). الملف ده للقرارات العملية وقت التنفيذ.

| ID | المهمة | القرار | السبب | محتاج رد؟ |
|---|---|---|---|---|
| IMP-001 | P1-02 | **MinIO ← SeaweedFS (S3 gateway) في الـ dev بس**، تحت `--profile storage` | صور `minio/minio` (Docker Hub) و `quay.io/minio/minio` بقت بترجع `401` من غير تسجيل دخول. SeaweedFS متوافق مع S3، والـ Console بيكلم S3 API بس، فمفيش فرق في الكود. ومش محتاجينه قبل Phase 2 | **أيوه:** نثبّت SeaweedFS للـ dev، ولا عندكم registry داخلي فيه MinIO؟ (مرتبط بـ ADR-015) |
| IMP-002 | P1-02 | الـ OTel collector و Jaeger تحت `--profile otel` (مش بيشتغلوا افتراضياً) | الـ stack الأساسي (Postgres + Keycloak + LiveKit) لازم يشتغل على جهاز ذاكرته 8GB | لأ |
| IMP-003 | P1-01 | **TypeScript 6.0** مش 7.x | `typescript-eslint` بيدعم `<6.1` بس لحد دلوقتي. نرقّي لما يدعم 7 | لأ |
| IMP-004 | P1-01 | الأدوات بـ **mise** (`mise.toml`): Node `24.22.0` و pnpm `10.34.7`، ومهام `mise run up/dev/check` | نسخ ثابتة لكل المطوّرين والـ AI والـ CI | لأ |
| IMP-005 | P1-02 | ports الـ dev مش الافتراضية: Postgres `55432`، و Keycloak `58080`، و S3 `59000`، و LiveKit `7880/7881` TCP و `7882` UDP (mux) | الـ ports الافتراضية (5432، 6379، 80) مستخدمة في stacks تانية على نفس الجهاز، والـ UDP mux بيتجنب range كبير | لأ |
| IMP-006 | P1-02 | LiveKit في الـ dev بـ `network_mode: host` | WebRTC أبسط على Linux، والـ webhooks توصل للـ Console على `127.0.0.1:3000` | لأ (dev بس) |
| IMP-007 | P1-06 | الـ `CONNECTIONS_BOOTSTRAP` YAML يقدر يحدد `id` ثابت للـ connection | الـ webhook URL في config الـ LiveKit فيه `connectionId`، فلازم يبقى معروف قبل أول تشغيل | لأ |
| IMP-008 | P1-03 | الـ migrations **ملفات SQL مكتوبة باليد** (`apps/server/drizzle/*.sql`) بـ runner صغير بيخزن sha256 لكل ملف، و Drizzle ORM للـ queries بس | drizzle-kit مبيولّدش partitions ولا RLS ولا GRANTs. والـ checksum بيفشّل أي تعديل في migration اتنفذت (R12) | لأ |
| IMP-009 | P1-03 | **الـ dedupe بتاع الـ webhooks في جدول صغير منفصل** `webhook_event_keys (connection_id, event_id)` بدل `UNIQUE (connection_id, event_id, received_at)` | في الجدول الـ partitioned لازم الـ unique يشمل `received_at`، فنفس الحدث لو اتبعت تاني في وقت مختلف مكانش هيتمسك كـ duplicate. الجدول الجديد بيتمسح بعد 30 يوم مع الـ retention | لأ (تصحيح لـ 08 §2.3) |
| IMP-010 | P1-03 | `room_sessions` **مش partitioned** (التانيين partitioned بالشهر) | فيه `UNIQUE (room_sid)` ومينفعش مع partition. الـ retention بتاعه `DELETE` للأقدم من 13 شهر. 08 §1 أصلاً مش بيعدّه من الجداول الكبيرة | لأ |
| IMP-011 | P1-04 / P1-09 | **pool تاني بـ role `console_jobs` (BYPASSRLS)** في الـ API process للـ webhooks والـ audit والـ sessions | الـ webhook مش request من user فمفيش project scope. والـ audit لازم يتكتب حتى لو الـ transaction بتاعة الـ business اتعملها rollback. أي قراءة لبيانات user بتعدّي على `scoped()` بـ RLS | لأ |
| IMP-012 | P1-04 | الـ roles والـ groups بتتقري من **access token** الـ Console (مش الـ ID token) | الـ client roles mapper الافتراضي في Keycloak بيحطها في الـ access token بس. ومع كل refresh (كل ≤5 دقايق) الصلاحيات بتتحدّث | لأ |
| IMP-013 | P1-09 | الـ `payload` المتخزن هو **الـ body الأصلي** اللي اتأكدنا من توقيعه | أدق نسخة من الحدث، ومن غير تحويل protobuf | لأ |
| IMP-014 | P1-12 | `@livekit/protocol@1.56.0` (نفس نسخة الـ SDK) كـ dependency مباشرة | الـ SDK مبيعملش re-export لـ `ParticipantInfo_Kind` و `DisconnectReason` (R9: الأسماء من الـ protobufs مش تخمين) | لأ |
| IMP-015 | P1-03 / P1-09 | **مفيش DEFAULT partition.** الـ partitions بتتعمل للشهر اللي فات + الحالي + 3 جايين، ولو حدث جه بتاريخ أقدم من كده، الـ raw event بيتخزن عادي في `webhook_events` (الـ `received_at` = وقت الاستلام)، بس الـ history row بيفشل والخطأ بيتسجل في عمود `error` | الـ DEFAULT partition بيمنع إنشاء partition جديدة لو فيه rows في نفس الـ range، وده كان هيوقّف الـ retention job. والحالة دي نادرة (LiveKit بيبعت الأحداث لحظياً). اتكشفت في الـ CI | لأ |
