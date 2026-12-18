# 03 — Multi-tenancy: ينفع مع LiveKit self-hosted؟

## 1. الإجابة المختصرة

**أيوه ينفع**، بس لازم تفهم إن LiveKit الـ self-hosted **مفيهوش مفهوم tenant أو project أصلاً**. يعني الـ multi-tenancy هيتعمل **في الـ Console**، مش في LiveKit.

عندنا طريقتين، والتصميم بتاعنا بيدعم الاتنين مع بعض:

| | **Shared (مشترك)** | **Dedicated (مخصص)** |
|---|---|---|
| الفكرة | كل الـ tenants على **نفس** الـ LiveKit cluster، والـ Console بيفصلهم بـ prefix في أسماء الـ rooms | كل tenant ليه **LiveKit deployment منفصل** (namespace و Redis و keys خاصة بيه) |
| العزل | **منطقي** (الـ Console هو اللي بيفصل) | **حقيقي** (مفيش أي مشاركة) |
| التكلفة | رخيص، وموارد مشتركة | أغلى، وكل tenant محتاج nodes و ports |
| مناسب لـ | فرق جوه نفس الشركة (Support و Sales و R&D) | عملاء خارجيين، أو بيانات حساسة، أو متطلبات قانونية |
| تعقيد التشغيل | قليل | عالي |

**القرار الافتراضي (Default):** نبني الـ Console بمفهوم **Project**. كل project مربوط بـ **Connection** (يعني LiveKit cluster). كذا project ممكن يشتركوا في نفس الـ connection (Shared)، أو project ياخد connection لوحده (Dedicated). **نفس الكود** بيخدم الحالتين.

## 2. ليه LiveKit OSS مش multi-tenant لوحده؟

- **الـ API keys مش scoped:** أي API key متعرّف في الـ `keys:` في config الـ LiveKit **يقدر يعمل أي حاجة على أي room**. مفيش "key للـ rooms اللي بتبدأ بـ `acme-` بس".
- **مفيش projects:** الـ rooms كلها في مساحة أسماء واحدة.
- **الـ webhooks:** بتروح لنفس الـ URLs اللي في الـ config، لكل الأحداث.
- **الـ SIP trunks و dispatch rules:** global على مستوى الـ deployment.
- **LiveKit Cloud بيعمل projects** لأن كل project عنده عزل على مستوى البنية التحتية بتاعته. ده مش متاح في الـ OSS.

## 3. الـ Shared mode بيشتغل إزاي بالظبط؟

### 3.1 الـ Room naming convention (إلزامي)
كل room في project مشترك اسمها لازم يبدأ بالـ prefix بتاع الـ project:

```
<project_slug>--<room_name>
مثال:  support--ticket-4821
       sales--demo-acme
```

- الفاصل `--` (شرطتين) عشان ميتلخبطش مع الأسماء العادية.
- الـ `project_slug`: حروف إنجليزية صغيرة وأرقام و `-` بس، وطوله من 3 لـ 32 حرف، وفريد.
- الـ Console **بيضيف الـ prefix تلقائياً** وقت الإنشاء، و **بيشيله وقت العرض**، فالمستخدم بيشوف `ticket-4821` بس.

### 3.2 الفلترة
- `ListRooms` بيرجّع كل الـ rooms في الـ cluster، والـ backend **بيفلتر** بالـ prefix قبل ما يرجّع أي حاجة للمتصفح.
- أي فعل على room (mute، kick، egress) **الـ backend بيتأكد** إن اسم الـ room يبدأ بـ prefix بتاع project المستخدم، وإلا `404` (مش `403`، عشان ميكشفش إن الـ room موجودة).
- الـ webhooks اللي جاية بتتوزع على الـ projects حسب الـ prefix. اللي ملهاش prefix معروف بتروح لـ project خاص اسمه `unassigned`، وده الـ admin بس اللي بيشوفه.

### 3.3 الـ SIP في الـ Shared mode
- الـ trunks والـ dispatch rules global في LiveKit، فالـ Console بيخزن **ملكية** كل trunk أو rule في جدول `sip_ownership` (project_id ↔ trunk_id).
- الـ dispatch rules لازم توجّه المكالمات لـ rooms بالـ prefix الصح (`room_prefix` في الـ rule = `<project_slug>--`). الـ Console بيفرض ده وقت الإنشاء.
- العرض بيتفلتر بجدول الملكية.

### 3.4 الـ Egress والتسجيلات
- الـ egress جاي من room، فالملكية بتتحدد بالـ room prefix.
- التسجيلات بتتخزن في S3 تحت مسار خاص بالـ project: `s3://<bucket>/<project_slug>/...`.
- (اختياري) كل project ليه bucket أو storage target خاص بيه.

### 3.5 الحد اللي الـ Shared mode **ميقدرش** يحميه
> ⚠️ **مهم جداً:** لو أي tenant أخد **LiveKit API key/secret** مباشرة (عشان تطبيقه يصدر tokens)، يقدر يتحكم في **rooms كل الـ tenants التانيين**، لأن الـ keys مش scoped.

**الحلول:**
1. **فرق داخلية في نفس الشركة** (الحالة الغالبة عندك): مقبول. الـ key بيتدي للتطبيقات الداخلية الموثوقة بس، والفصل في الـ Console للتنظيم والصلاحيات.
2. **Token Service:** الـ Console يقدّم endpoint (`POST /api/v1/projects/{id}/tokens`) بيصدر tokens، والتطبيقات تكلمه بـ **project-scoped service credential** (Keycloak client credentials). الـ Console بيضمن إن الـ room name فيه prefix الـ project. التطبيق ميعرفش الـ LiveKit secret خالص.
3. **عملاء خارجيين أو بيانات حساسة:** **Dedicated mode** إلزامي.

## 4. الـ Dedicated mode بيشتغل إزاي؟

- deployment كامل لـ LiveKit لكل tenant، في namespace منفصل (`livekit-<tenant>`)، بـ Redis خاص، و keys خاصة، و webhook URL خاص.
- **مشكلة الـ ports:** LiveKit بيستخدم `hostNetwork`، فكل instance محتاجة **nodes منفصلة** (node pool أو labels و taints لكل tenant)، **أو** ports مختلفة على نفس الـ nodes (UDP range مختلف، و signaling port مختلف). المقترح: **node pool لكل tenant كبير**، و ports مختلفة للصغيرين.
- الـ Console بيتعامل معاه كـ **Connection** جديدة. مفيش أي اختلاف في الكود.
- إنشاء الـ deployment نفسه **مش** من الـ Console. ده بيتعمل بـ GitOps (Helm values جديدة). الـ Console بيتسجل فيه الـ connection بعد ما الـ deployment يشتغل.

## 5. نموذج البيانات للـ Multi-tenancy

```
connections (LiveKit clusters)
  id, name, url (wss/https), api_key, api_secret_ref,
  webhook_signing_key, mode: shared|dedicated, prometheus_url, status

projects
  id, slug (unique), name, connection_id → connections,
  room_prefix (= slug + "--" لو shared، أو "" لو dedicated),
  keycloak_group (مثلاً /projects/support), storage_target_id, created_at

كل جدول بيانات تاني فيه:  project_id NOT NULL  (+ index)
```

**قاعدة على مستوى الكود:** أي query على جدول فيه `project_id` **لازم** تعدي على helper واحد بيضيف `WHERE project_id = :current_project`. ويُفضّل كمان **Postgres Row-Level Security (RLS)** كطبقة حماية تانية.

## 6. الربط مع Keycloak

```
Keycloak groups:
/projects/support      → members of project "support"
/projects/sales        → members of project "sales"

Client roles (livekit-console):
viewer | operator | builder | developer | admin   → الصلاحيات جوه أي project المستخدم عضو فيه
platform-admin                                  → يشوف كل الـ projects والـ connections
```

- الـ token فيه claim اسمه `groups` (عن طريق Group Membership mapper، و full path = ON).
- المستخدم بيشوف الـ projects اللي هو عضو في الـ group بتاعها بس.
- **أدوار مختلفة لكل project (اختياري متقدم):** subgroups (`/projects/support/operators`). المرحلة الأولى: الـ role واحد على مستوى المستخدم.
- **إنشاء project جديد:** الـ platform-admin يعمل group في Keycloak، وبعدين يعمل الـ project في الـ Console ويربطه بالـ group. (ممكن الـ Console يعمل الـ group بنفسه بـ Keycloak Admin API، بس ده **خارج المرحلة الأولى**.)

## 7. الـ UI

- **Project switcher** في أعلى الـ sidebar، بيعرض الـ projects اللي المستخدم عضو فيها بس.
- الـ URL فيه الـ project: `/p/<project_slug>/rooms`. كده أي رابط بيتشارك بيفتح على الـ project الصح.
- لو المستخدم عضو في project واحد بس، الـ switcher بيبقى نص ثابت مش dropdown.
- الـ platform-admin عنده قسم إضافي اسمه **Platform**، فيه Connections و Projects وكل الـ audit.

## 8. لو مش محتاج multi-tenancy خالص؟

التصميم برضه شغال: هيبقى فيه **connection واحدة**، و **project واحد** اسمه `default` من غير prefix (`room_prefix = ""`). الـ switcher بيختفي. ولما تحتاج projects بعدين، مش هتغيّر data model.

> ⚠️ **تحذير:** لو بدأت بـ `default` من غير prefix، وبعدين عملت projects مشتركة على نفس الـ connection، الـ rooms القديمة هتفضل ملك `default`. خليه في دماغك.

## 9. ملخص القرار

| السؤال | القرار |
|---|---|
| هل نبني multi-tenancy؟ | **أيوه في الـ data model والـ backend من أول يوم**، والـ UI بيظهرها لما يبقى فيه أكتر من project |
| الوضع الافتراضي | Shared، بـ room prefix |
| امتى Dedicated؟ | عملاء خارجيين، أو عزل قانوني، أو tenant كبير يأثر على الباقي |
| مين يدير الـ LiveKit deployments؟ | GitOps، مش الـ Console |
| مصدر العضوية | Keycloak groups |
