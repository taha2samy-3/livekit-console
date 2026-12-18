# Phase 1: الناقص والمحتاج تصليح

> مراجعة لـ Phase 1 بعد merge الـ PR #10 (E2E)، مقارنة بـ [16-roadmap.md](16-roadmap.md) ومعايير القبول.
> كل بند معاه: **المشكلة ← المرجع ← طريقة الحل ← إزاي نتأكد إنه اتحل**.
> القرار اللي يطلع من أي بند بيتسجّل في [CHANGELOG.md](CHANGELOG.md) كـ IMP-xxx.

## الحالة النهارده

| # | البند | الحالة |
|---|---|---|
| 1 | Participant drawer وتعديل الـ participant | ✅ PR #11 |
| 2 | Storybook | ✅ PR #13 (الـ build في الـ CI) |
| 3 | axe على 3 ثيمات + System × ar/en | ✅ PR #12 (صفحة Platform مش متغطية: بتحتاج user بـ `platform-admin` مش في أي project) |
| 4 | السيناريو 5 (≤ 3 ثواني) | ✅ PR #12 |
| 5 | Load test | ✅ PR #14 (بيشتغل بتعليق `/test` منك على أي PR؛ لسه متشغّلش مرة) |
| 6 | Manual a11y pass | ⏳ [a11y-manual-checklist.md](a11y-manual-checklist.md) جاهزة، والتنفيذ محتاج إنسان وقارئ شاشة |
| 7 | Helm deploy على staging | ⏳ محتاج cluster |
| 8 | `kc-admin-api` + self-check + حالة في Platform | ✅ PR #11 |
| 9 | رقم الـ nodes لأدمن المنصة بس | ✅ PR #12 (IMP-025) |

---

## الناقص

### 1. Participant drawer وتعديل الـ participant (P1-12)

**المشكلة:** الـ API موجود (`PATCH /api/v1/projects/:project/rooms/:room/participants/:identity` بـ `updateParticipantSchema`: name و metadata و attributes و permission)، بس مفيش أي UI بيستخدمه. ومفيش drawer لتفاصيل الـ participant. الموجود في صفحة الـ room جدول فيه mute و kick بس.

**المرجع:** [06 §2.3](06-gui.md): الـ drawer بيعرض identity (monospace + copy)، و name، و kind، و metadata و attributes، و permissions، و tracks بالتفصيل، و joined at، و region/node. وتعديل الصلاحيات (canPublish و canSubscribe و canPublishData و sources) محتاج `participants:write`.

**الحل:**
1. `features/rooms/ParticipantDrawer.tsx` مبني على Radix `Dialog` كـ side sheet (بيفتح من ناحية `end` عشان RTL)، وبيتفتح لما تضغط على صف الـ participant.
2. أقسام الـ drawer: الهوية، و metadata و attributes (JSON للقراية)، والـ tracks، والصلاحيات.
3. الصلاحيات: checkboxes لـ canPublish و canSubscribe و canPublishData، و multi-select لـ sources. والزرار **مش بيظهر** للي معندوش `participants:write` ([06 §3](06-gui.md) قاعدة Permissions).
4. تعديل metadata و attributes: textarea بـ JSON validation زي `RoomDialogs.tsx`.
5. `useUpdateParticipant` في `features/rooms/api.ts`: بيبعت الـ CSRF header، وبيعمل invalidate لـ participants query.
6. مفاتيح i18n جديدة في `ar.json` و `en.json` (اختبار الـ parity بيمسك أي مفتاح ناقص).

**إزاي نتأكد:** unit test للـ drawer (بيظهر/بيختفي حسب الصلاحية)، و E2E جديد: operator يشيل `canPublish` من الـ bot ← الـ track يتشال ← `participant.update` يظهر في الـ audit.

### 2. Storybook (P1-07)

**المشكلة:** مفيش Storybook خالص.

**المرجع:** [07](07-design-system.md): Storybook بيعرض كل component في الثيمات الأربعة × RTL/LTR.

**الحل:**
1. `@storybook/react-vite` في `apps/web`، وبيستخدم نفس `vite.config` والـ Tailwind tokens.
2. Decorator واحد بيحط `data-theme` و `dir` و `lang` على الـ root، و toolbar فيه theme (light و dark و contrast) و language (ar و en).
3. Stories للـ components الأساسية في `components/ui/` (Button، و Dialog، و Tabs، و Table، و Badge، و inputs، و Logo).
4. `@storybook/addon-a11y` عشان axe يشتغل على كل story.
5. CI: `storybook build` في الـ `check` job (بناء بس، من غير نشر).

**إزاي نتأكد:** الـ build بيعدّي في الـ CI، وكل story بتعدّي من axe في الثيمات كلها.

### 3. axe على الـ 4 themes × Arabic و English

**المشكلة:** `e2e/tests/a11y.spec.ts` بيجرّب تركيبتين بس (en/light و ar/dark). معيار القبول بيقول "كل الصفحات × 4 themes × ar/en". والـ high-contrast مش متغطي خالص.

**الحل:**
1. الـ loop يبقى على كل التركيبات: `light` و `dark` و `contrast` × `ar` و `en` (6 تركيبات). الثيم الرابع `system` بيتحول لـ light أو dark، فنغطيه بـ `page.emulateMedia({ colorScheme: 'dark' })` + `lkc.theme=system` في تركيبة واحدة.
2. نضيف صفحات session detail و platform (platform بيوزر `platform`) لقايمة الـ routes.
3. أي violation يطلع بيتصلّح في الـ tokens نفسها مش بـ override في الـ component (R7).

**إزاي نتأكد:** الـ a11y spec أخضر في الـ CI بكل التركيبات.

### 4. السيناريو 5: الـ room الجديدة تظهر في ≤ 3 ثواني

**المشكلة:** الـ E2E بيستنى الـ room تظهر بـ timeout 20 ثانية، فمش بيثبت شرط الـ 3 ثواني ([14](14-testing.md) السيناريو 5، ومعيار القبول).

**الحل:** spec منفصل `05-live-room.spec.ts`: يفتح صفحة الـ rooms ويستنى تحميلها، **بعدين** يشغّل الـ bot، ويقيس الوقت من لحظة `room_started` (أول سطر "connected to room" في stdout الـ bot) لحد ما الـ link يظهر. الشرط: `toBeVisible({ timeout: 3_000 })` من لحظة الاتصال. ومن غير `page.reload()` عشان يثبت إن التحديث جاي من الـ SSE.

**إزاي نتأكد:** الاختبار بيعدّي في الـ CI 3 مرات ورا بعض (عشان نتأكد إنه مش flaky).

### 5. Load test أساسي (P1-20)

**المشكلة:** مفيش load test.

**المرجع:** [14](14-testing.md): k6 على الـ API (500 room و 100 SSE client)، و `lk load-test` على LiveKit staging.

**الحل:**
1. `load/k6/api.js`: login بـ session cookie جاهز (من الـ E2E helper)، وبعدين `GET rooms` و `sessions` و `whereis` بمعدل ثابت، و thresholds: `p95 < 300ms` و `errors < 1%`.
2. `load/k6/sse.js`: 100 client مفتوحين على `/api/v1/projects/:project/events/stream` لمدة دقيقتين، ومعاهم bots بتدخل وتخرج.
3. الـ 500 room بتتعمل بـ `lk load-test` أو بـ `CreateRoom` مباشرة قبل التشغيل.
4. الـ load test **مش بيشتغل على جهازك** (8GB RAM): job منفصل في الـ CI بيشتغل يدوي (`workflow_dispatch`)، وبيطلع النتايج كـ artifact. و `lk load-test` الحقيقي بيستنى staging (بند 7).

**إزاي نتأكد:** الـ thresholds بتعدّي، والنتايج متسجّلة في الـ PR.

### 6. Manual a11y pass

**المشكلة:** متعملش.

**المرجع:** [14](14-testing.md): NVDA (Windows) و VoiceOver (macOS) و Chrome vision deficiency emulation، قبل نهاية كل phase.

**الحل:** ده **محتاجك أنت** (أو حد معاه Windows/macOS). أنا هجهّز checklist في `doc/a11y-manual-checklist.md` لكل شاشة (ترتيب الـ focus، والإعلانات بتاعة الـ live updates، والـ dialogs، والـ RTL مع screen reader). والجزء اللي ينفع من غير screen reader (vision deficiency emulation و keyboard-only) أقدر أعمله بـ Playwright وأطلع screenshots.

**إزاي نتأكد:** الـ checklist متملّية والمشاكل اللي اتلقت ليها issues أو اتصلّحت.

### 7. Helm deploy على staging

**المشكلة:** معيار القبول بيقول "اتعمله deploy بالـ Helm على staging، والـ webhooks بتوصل". الـ chart موجود وبيعدّي `helm lint` والـ render في الـ CI، بس متجرّبش على cluster حقيقي.

**الحل:** محتاج منك: cluster (أو kind/k3d على جهاز تاني لأن 8GB مش كفاية)، و Keycloak و LiveKit فيه، و الـ secrets. بعدها: `helm install`، وبعدين نتأكد من: الـ migrate job، والـ `/readyz`، و webhook حقيقي بيوصل ويظهر في الـ Overview.

---

## اتعمل بشكل ضعيف

### 8. `kc-admin-api` مش موثّق للـ Keycloak الحقيقي

**المشكلة:** Keycloak 26.8 بيرفض أي توكن على الـ Admin API من غير client scope اسمه `kc-admin-api` (بيرجّع 401 و `Expected audience not available in the token`). اتصلّح في `deploy/dev/keycloak-realm.json` بس. أي حد يركّب الـ Console على Keycloak بتاعه هيقع في نفس المشكلة، والأسوأ إن الـ jobs بتسجّل الخطأ في الـ log بس، **فالـ deprovisioning هيقف من غير ما حد ياخد باله**. ده عكس أهم وعد في [02 §5](02-auth-keycloak.md).

**الحل:**
1. توثيق خطوات إعداد الـ service account في [02 §5.3](02-auth-keycloak.md): `serviceAccountsEnabled`، و `view-users` و `view-events`، و **`kc-admin-api` كـ default client scope**.
2. تعليق فوق `keycloak.adminClientId` في `deploy/helm/livekit-console/values.yaml` بيشاور على الخطوات دي.
3. **check عند التشغيل:** الـ jobs worker يجرّب `GET /admin-events?max=1` أول ما يقوم، ولو رجع 401/403 يكتب error واضح بالحل (`add the kc-admin-api client scope`).
4. **الحالة تظهر في الـ UI:** `PlatformService.health` يرجّع حالة الـ deprovisioning (آخر poll ناجح إمتى)، وشاشة Platform تعرض تحذير لو آخر نجاح أقدم من 5 دقايق.

**إزاي نتأكد:** unit test للـ check، و الـ E2E 04 لسه أخضر.

### 9. أرقام الـ Overview من Prometheus على مستوى الـ cluster

**المشكلة:** Prometheus بتاع LiveKit مفيهوش label للـ project، فأي رقم منه بيبقى للـ cluster كله. القرار ده متسجّل في IMP-016 (أرقام الـ project بتيجي من الـ DB بتاعتنا)، بس الـ UI ممكن يوحي إن الأرقام بتاعة الـ project.

**الحل:** نراجع شاشة الـ Overview: أي رقم جاي من Prometheus يتكتب جنبه بوضوح "على مستوى الـ connection كلها"، ويظهر بس للي معاه `platform:admin` أو في كارت منفصل. ومفيش تغيير في الحساب نفسه.

**إزاي نتأكد:** screenshot قبل وبعد، و test إن الـ viewer مش بيشوف أرقام الـ cluster.

---

## الترتيب المقترح

| الترتيب | البند | ليه |
|---|---|---|
| 1 | 8 (`kc-admin-api` + check + حالة في الـ UI) | مشكلة حقيقية في production: الـ deprovisioning ممكن يقف من غير ما حد ياخد باله |
| 2 | 1 (participant drawer) | جزء من P1-12 ناقص من الـ UI |
| 3 | 3 و 4 (axe كامل، و السيناريو 5) | معايير قبول صريحة |
| 4 | 9 | صغير |
| 5 | 2 (Storybook) | |
| 6 | 5 (load test في الـ CI) | |
| مستني منك | 6 (manual a11y)، و 7 (staging) | محتاجين أجهزة أو cluster مش عندي |

كل بند بيتعمل في branch و PR لوحده، وبيتعمله merge بعد ما الـ CI يبقى أخضر.
