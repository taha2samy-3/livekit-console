# 06 — الواجهة (GUI): الشاشات بالتفصيل

> الملف ده بيقول **كل شاشة فيها إيه وبتعمل إيه**. شكل الألوان والخطوط والـ accessibility في [07-design-system.md](07-design-system.md).
> الـ wireframes مرسومة LTR للتوضيح. في العربي كل حاجة بتتعكس (الـ sidebar على اليمين).

## 1. الهيكل العام (App Shell)

```
┌───────────────────────────────────────────────────────────────────────────┐
│ ☰  [▣ support ▾]  prod-cluster ●        ⌘K Search…        🌐 AR  ◐  (TS)▾ │  ← Top bar
├──────────────┬────────────────────────────────────────────────────────────┤
│ ◉ Overview   │  Rooms                                    [+ New room]     │
│ ▸ Live       │  ─────────────────────────────────────────────────────────  │
│   Rooms      │  🔍 Filter…   Status: [Live ▾]  Has: [Recording][Agent]    │
│   Where is…  │                                                            │
│ ▸ History    │  NAME            PEOPLE  DURATION  STATUS                  │
│   Sessions   │  ticket-4821     3 👤    12:04     ● Live  ⏺ Rec  🤖 Agent │
│   Event Log  │  demo-acme       8 👤    41:10     ● Live                  │
│ ▸ Media      │  …                                                         │
│   Egress     │  …                                                         │
│   Recordings │                                                            │
│   Ingress    │                                                            │
│ ▸ Telephony  │                                                            │
│   Calls      │                                                            │
│   Trunks     │                                                            │
│   Dispatch   │                                                            │
│ ▸ Agents     │                                                            │
│ ▸ Developer  │                                                            │
│   Tokens     │                                                            │
│   Playground │                                                            │
│   Webhooks   │                                                            │
│ ▸ Admin      │                                                            │
│   Audit      │                                                            │
│   Settings   │                                                            │
│ ───────────  │                                                            │
│ ⚙ Platform   │                                                            │
│ ◫ Collapse   │                                                            │
└──────────────┴────────────────────────────────────────────────────────────┘
```

### 1.1 الـ Top bar
| العنصر | الوظيفة |
|---|---|
| ☰ | يطلّع أو يخفي الـ sidebar (في الشاشات الصغيرة) |
| **Project switcher** | الـ projects اللي المستخدم عضو فيها. لو project واحد بس، بيبقى نص ثابت |
| **Connection badge** | اسم الـ cluster + حالة (● متصل / ⚠ مشكلة)، و tooltip فيه الـ URL و آخر webhook وصل إمتى |
| **⌘K Search** | Command palette: rooms، و participants (Where is)، و pages، و actions ("Start recording in…") |
| 🌐 | اللغة (عربي / English) |
| ◐ | Theme: Light / Dark / System / High contrast |
| Avatar | الاسم، والـ role، و "My permissions"، و Logout |

### 1.2 الـ Sidebar
- المجموعات بتتقفل وتتفتح، والاختيار بيتحفظ.
- **العناصر اللي ملكش صلاحية عليها مش بتظهر** (مش disabled). مثلاً الـ viewer مش هيشوف Audit.
- عدّاد جنب "Rooms" بعدد الـ live rooms. **رقم مش لون**.
- Collapse ← icons بس، مع tooltips و `aria-label`.

### 1.3 الـ URLs
```
/p/{project}/overview
/p/{project}/rooms                      ?q=&status=&has=
/p/{project}/rooms/{room}               ?tab=participants|timeline|egress|metadata
/p/{project}/where-is                   ?q=
/p/{project}/sessions                   ?from=&to=&q=
/p/{project}/sessions/{sessionId}
/p/{project}/events                     ?type=&where=&groupBy=&agg=&from=&to=
/p/{project}/events/follow/room/{room}  |  /follow/participant/{identity}
/p/{project}/egress  /recordings  /ingress
/p/{project}/telephony/calls|trunks|dispatch-rules
/p/{project}/agents
/p/{project}/dev/tokens|playground|webhooks
/p/{project}/admin/audit|settings
/platform/connections|projects|audit
```
**كل الـ filters والـ time ranges والـ tabs في الـ URL** (D14): أي رابط بيتشارك بيفتح نفس الـ view بالظبط.

## 2. الشاشات

> صيغة كل شاشة: **الغرض ← المحتوى ← الأفعال (بالـ permission) ← التحديث ← الحالات الخاصة**.

### 2.1 Overview — `rooms:read`
**الغرض:** نظرة سريعة: "الدنيا تمام؟"

```
┌ Live rooms ┐ ┌ Participants ┐ ┌ Recording ┐ ┌ SIP calls ┐ ┌ Agents ┐
│     24     │ │     173      │ │     3     │ │     7     │ │   11   │
│ ▲ 4 vs 1h  │ │              │ │           │ │           │ │        │
└────────────┘ └──────────────┘ └───────────┘ └───────────┘ └────────┘
┌ Participants — last 24h ───────────────────────[1h|24h|7d|30d]┐ ┌ Health ────────────┐
│  (line chart)                         [View as table]         │ │ ✓ LiveKit  3 nodes │
└───────────────────────────────────────────────────────────────┘ │ ✓ Egress   2       │
┌ Recent events ─────────────────────────────────────────────────┐ │ ⚠ SIP  degraded    │
│ 12:04  👤 Sara joined  ticket-4821                              │ │ ✓ Webhooks 3s ago  │
│ 12:03  ⏺ Recording started  demo-acme  by Ahmed                │ └────────────────────┘
└────────────────────────────────────────────────────────────────┘
```
- **التحديث:** الـ KPIs عن طريق SSE، والـ chart كل دقيقة.
- كل KPI رابط للشاشة بتاعته وعليه الـ filter.
- **"Webhooks 3s ago"** مهم: لو الـ webhooks وقفت، كل الـ history بيبقى غلط.

### 2.2 Rooms (قائمة) — `rooms:read`
- **الأعمدة:** Name، و Participants، و Duration (بيعدّ live)، و Status badges (Live، و ⏺ Recording، و 🤖 Agent، و 📞 SIP، و 📡 Ingress)، و Created.
- **Filters:** بحث بالاسم، و Has: Recording / Agent / SIP.
- **الأفعال:** `+ New room` (`rooms:write`)، والـ row menu: Open، و Copy name، و Observe (Phase 2)، و End room.
- **New room dialog:** Name (والـ prefix بيتعرض readonly)، و Max participants، و Empty timeout، و Metadata (JSON editor مع validation)، و (Phase 2) Dispatch agent.
- **Empty state:** "مفيش rooms شغالة دلوقتي." + زرار يفتح الـ Playground + رابط لـ Sessions.

### 2.3 Room detail — `rooms:read`
```
← Rooms   ticket-4821   ● Live 12:04   👤 3   ⏺ Recording 05:31
[Participants] [Timeline] [Egress] [Metadata]     [👁 Observe] [⏺ Record ▾] [⋯ End room]
┌──────────────────────────────────────────────────────────────────────────────┐
│ PARTICIPANT        KIND      TRACKS                      CONN    JOINED      │
│ Sara Ali           Standard  🎤 on  📷 on  🖥 –           ✓ Good  12:00   ⋯  │
│ Support Bot        🤖 Agent  🎤 on                       ✓ Good  12:00   ⋯  │
│ +20 100 xxx 4567   📞 SIP    🎤 🔇 muted                 ⚠ Poor  12:01   ⋯  │
└──────────────────────────────────────────────────────────────────────────────┘
```
- **Participant drawer** (لما تضغط على صف): identity (monospace + copy)، و name، و kind، و metadata و attributes، و permissions، و tracks بالتفصيل (source، و codec، و simulcast، و muted)، و joined at، و region/node.
- **الأفعال على participant:**
  - Mute/unmute track: `participants:write`
  - Edit permissions (canPublish و canSubscribe و canPublishData و sources): `participants:write`
  - Edit metadata و attributes: `participants:write`
  - **Remove from room**: `participants:write`، ومعاه confirmation
  - Transfer call (SIP بس، Phase 2): `sip:call`
- **Timeline tab:** نفس الـ Session timeline (2.5) بس live.
- **Egress tab:** الـ egress الشغال على الـ room دي + Start.
- **Record ▾:** قائمة بالـ presets ("Meeting 720p ← S3"، "Stream to YouTube")، و "Custom…" بيفتح الـ wizard.
- **End room:** dialog: "هيتطرد 3 مشاركين وهيقف التسجيل." + اكتب اسم الـ room للتأكيد.
- **التحديث:** SSE (joined، و left، و track published/unpublished)، و polling لـ `ListParticipants` كل 10 ثواني كضمان. ومؤشر "Live" بيتحول لـ "⚠ Stale" لو مجاش تحديث من 30 ثانية.

### 2.4 Where is… (D8) — `rooms:read`
```
🔍 [ sara@company.com                       ]
Sara Ali  (sub: 7f3e…)   ● Online now
  ● ticket-4821   joined 12:00   🎤 📷        [Open room]
Today:  09:10–09:42  standup   ·   11:00–11:30  demo-acme
```
- البحث بالاسم أو الـ email أو الـ identity أو رقم التليفون (SIP).
- **المصدر:** الـ live من `ListParticipants` على الـ rooms الشغالة، والـ history من `participant_sessions`.
- **استخدام أساسي:** الـ support بيعرف "العميل ده فين ومشكلته إيه" في ثواني.

### 2.5 Sessions (History) — `rooms:read`
- **القائمة:** Room، و Started، و Duration، و Peak participants، و Recording؟، و SIP؟، و Agent؟، وأي خطأ (connection aborted).
- **Filters:** Time range (presets + custom)، و room، و participant، و has.
- **Session detail (D9 — الـ timeline الموحّد):**
```
ticket-4821 · 12:00 → 12:46 (46m) · peak 4
──────────────────────────────────────────────────────────────── time ─▶
Sara Ali       ████████████████████████████████████████
Support Bot    ███████████████████████████████
+20 100…4567        ██████████████ ✕ aborted
Recording                ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓  [▶ Play]
──────────────────────────────────────────────────────────────────────
12:00:03  👤 Sara Ali joined
12:00:04  🤖 Support Bot joined (agent: support-agent)
12:01:10  📞 +20 100…4567 joined via trunk "Telnyx-main"
12:05:12  ⏺ Recording started by Ahmed (preset: Meeting 720p)
12:15:40  ✕ +20 100…4567 connection aborted
```
- **الـ bars:** الأنماط مختلفة (solid، و striped، و dotted) حسب النوع، ومش لون بس. وجنب كل bar label بالنص.
- كل سطر في الـ events بيوصّل للتفاصيل (raw webhook JSON لو معاك `webhooks:read`).
- **Export:** CSV أو JSON للـ session.
- **Open trace:** زرار بيفتح الـ trace بتاع الـ session في الـ OTel backend (SigNoz أو Grafana…) من الـ link template (لو الـ OTel export مفعّل).
- **Wide events:** tab بيعرض `room.session` و `participant.session` events للـ session دي (المدة، و aborts، و rejoins لكل مشارك).

### 2.5b Event Log (Wide events) — `events:read`
- **Explore:** فلاتر على أي attribute، و group by، و aggregations، و chart + جدول. التفاصيل والـ wireframe في [12-observability.md §4.6](12-observability.md).
- **Follow:** صفحة لـ room أو participant واحد: الـ raw events live + الـ wide events بتاعته (كل اتصال، ومدته، وسبب خروجه، و rejoins).
- **Event detail drawer:** كل الـ attributes + روابط (Timeline، و Where is، و **Open trace** في الـ OTel backend).
- **Saved views** (مثلاً "SIP aborted today"، و "Rejoins > 2").
- في الـ sidebar تحت **History**: `Sessions` و `Event Log`.

### 2.6 Egress — `egress:read`
- **Tabs:** Active / History.
- **الأعمدة:** Type، و Room، و Output (S3 path / RTMP / HLS)، و Status (Starting، و Active، و Ending، و Complete، و Failed)، و Duration، و Started by.
- **Start egress wizard** (`egress:write`):
  1. **Type:** cards بوصف واضح لكل نوع ("سجّل الـ room كلها بشكل grid"، "سجّل شخص واحد"، …).
  2. **Source:** room، و participant، و tracks.
  3. **Output:** File / Stream / HLS / Images ← destination (من الـ storage targets المحفوظة).
  4. **Options:** layout، و resolution preset، و audio only.
  5. **Review** ← Start. وفيه "Save as preset".
- **أفعال على active egress:** Stop، و Update layout، و Add/remove stream URL.
- **Failed:** سبب الفشل بالنص الكامل + "Retry with same settings".

### 2.7 Recordings — `recordings:read`
- Grid أو list بـ thumbnail (لو فيه images egress)، و room، و date، و duration، و size، و expires in.
- **Player** جوه الصفحة (MP4 أو HLS) + Download (presigned URL صالح 5 دقايق، وبيتسجل في الـ audit).
- **Retention badge:** "هيتمسح بعد 12 يوم". والـ admin يقدر يعمله "Keep" (legal hold).
- **Delete:** `recordings:delete`.

### 2.8 Ingress — `ingress:read`
- القائمة: Name، و Type (RTMP و WHIP و URL)، و Room، و Status (Inactive / Buffering / Publishing / Error).
- **Create** (`ingress:write`): النوع، والـ room، والـ participant identity و name، و transcoding preset ← النتيجة: **URL و Stream key بيتعرضوا مرة واحدة** مع Copy، وتعليمات OBS.
- **Rotate key**، و Delete.

### 2.9 Telephony
**Calls** (`sip:read`): live و history. From و To (الأرقام فيها masking جزئي، والكامل لـ `sip:write`)، و direction، و trunk، و room، و status، و duration، و سبب الإنهاء.
- **New outbound call** (`sip:call`): trunk، و number، و room (أو room جديدة)، و agent (اختياري)، و wait until answered.
- **Transfer** (`sip:call`) على مكالمة live.

**Trunks** (`sip:read`/`sip:write`): Inbound و Outbound tabs. الـ form بـ validation للأرقام (E.164). الـ credentials **write-only**: بعد الحفظ بتتعرض `••••••` بس.

**Dispatch rules**: النوع (Individual، و Direct، و Callee) مع **شرح بالرسم** لكل نوع، و trunks، و room prefix (**مفروض** في الـ Shared mode)، و agent dispatch.

**Test call wizard (D11):** يعمل مكالمة ويعرض الخطوات خطوة بخطوة: ✓ trunk accepted ← ✓ dispatch rule matched "X" ← ✓ room created ← ✓ agent joined ← ✕ no audio (سبب).

### 2.10 Agents — `agents:read`
- **Agents in rooms now:** participants من نوع AGENT، مع room، و مدة، و agent_name.
- **Dispatches:** `ListDispatch` لكل room شغالة، و Create dispatch (`agents:dispatch`): agent name (من قائمة محفوظة في الإعدادات + free text)، و room، و metadata JSON.
- **Workers health:** من Prometheus أو من health endpoints المسجلة في الإعدادات (اسم، و URL، و حالة، و load). **ملاحظة في الـ UI:** "LiveKit self-hosted مبيدّيش قائمة workers. البيانات دي من الـ health endpoints اللي سجلتها."

### 2.11 Developer
- **Tokens** (`tokens:create`): form (room، و identity = إنت (ثابت) أو custom لو admin، و grants كـ checkboxes بشرح، و TTL slider بحد أقصى) ← token + decoded view + "Open in Playground" + Copy. **الـ token بيتعرض مرة واحدة ومبيتخزنش.**
- **Playground** (`tokens:create`): pre-join (اختيار كاميرا ومايك + preview)، والـ room (grid)، و side panel فيه Events stream بفلتر، و participants، و data messages، و (لو فيه agent) transcript. ووضع **Observe** (hidden، من غير نشر).
- **Webhooks** (`webhooks:read`): stream للأحداث (live + بحث)، و JSON viewer، وحالة الاستقبال (آخر حدث، و rate، و verification failures). **Send test event** بيبعت حدث synthetic للـ pipeline الداخلي عشان يتأكد إن المعالجة شغالة.

### 2.12 Admin
- **Audit** (`audit:read`): جدول (Time، و Actor (+ via web/mcp/service)، و Action، و Target، و Result، و IP)، و filters، و Diff viewer، و Export.
- **Settings** (`project:settings`): Egress presets، و Storage targets، و Retention، و Agent names و health endpoints، و Token TTL limits، و default language و theme للـ project.
- **Telemetry** (`telemetry:settings`): تفعيل الـ OTel export للـ project، و PII mode (hashed/full/none)، و الـ signals، و الحالة (آخر export، و lag، و failures).

### 2.13 Platform — `platform-admin`
- **Connections:** name، و URL، و mode، و status (آخر webhook، و API reachable، و Prometheus reachable)، و **Test connection**. (الـ secret بيتقري من K8s Secret، والـ form بيطلب **اسم** الـ secret.)
- **Projects:** create، و slug، و connection، و Keycloak group، و storage، و archive.
- **Global audit**، و **System health** (الـ Console نفسه: DB، و jobs queue، و SSE connections).
- **Telemetry (OTel):** الـ OTLP endpoint و protocol، و headers (اسم secret)، و الـ signals، و trace link template، و **Test export**، و **Re-export from date**. التفاصيل في [12 §3.6](12-observability.md).

### 2.14 صفحات النظام
- **401/Session expired:** "انتهت الجلسة" + Login again (ويرجعك لنفس المكان).
- **403 / No projects:** "حسابك مش عضو في أي project. كلّم الـ admin." + اسمك و الـ `sub` عشان يبعته للـ admin.
- **Connection down:** banner أعلى الصفحة: "⚠ مش قادرين نوصل لـ LiveKit (prod-cluster). البيانات المعروضة ممكن تكون قديمة." والأفعال بتتقفل.
- **Session expiring:** تحذير قبلها بدقيقتين + "Stay signed in".

## 3. Patterns موحّدة (إلزامية في كل الشاشات)

| Pattern | القاعدة |
|---|---|
| **Data table** | sort، و filter، و search، و column visibility، و cursor pagination، و row actions menu، و sticky header، و keyboard navigation (↑↓ Enter) |
| **Drawer vs Page** | تفاصيل سريعة = drawer (participant، و event)، وكيان كبير = page (room، و session) |
| **IDs** | monospace، و `dir="ltr"`، و زرار Copy، و truncation في النص مع الكامل في tooltip |
| **Time** | relative ("منذ 3 دقايق") + absolute في tooltip، والـ timezone ظاهر، و toggle UTC/local في الإعدادات |
| **Live data** | مؤشر "● Live" أو "⚠ Stale (آخر تحديث 45 ثانية)" |
| **Destructive** | dialog بالنتيجة بالأرقام. والأخطر (End room، و Delete trunk، و Delete recording) لازم تكتب الاسم |
| **Optimistic UI** | **ممنوع** على أفعال LiveKit (mute، و kick). نستنى رد السيرفر ونعرض spinner على الزرار |
| **Toasts** | للنجاح (بتختفي)، والأخطاء بتفضل لحد ما تقفلها، وفيها request id |
| **Forms** | validation inline، و error summary في الأول لو الـ form طويل، و Submit مبيتقفلش (بيعرض الأخطاء) |
| **Empty / Loading / Error** | إلزامي لكل قائمة. Skeletons مش spinners |
| **Permissions** | العنصر **مش بيظهر** لو ملكش صلاحية (مش disabled)، إلا لو الإخفاء هيلخبط، فساعتها disabled + tooltip "محتاج صلاحية X" |

## 4. Responsive
| الحجم | السلوك |
|---|---|
| ≥ 1280px | sidebar مفتوح + content |
| 768–1279 | sidebar collapsed (icons) |
| < 768 | sidebar drawer، والجداول بتتحول لـ cards، و **Read + quick actions بس** (mute، و kick، و stop recording). الـ wizards و الـ Playground: "استخدم شاشة أكبر" |

## 5. أفكار GUI إضافية (Backlog بعد Phase 3)
- **Room wall:** شبكة thumbnails لكل الـ live rooms (من images egress)، مفيدة لغرف التحكم.
- **Saved views:** filters محفوظة ("الـ rooms اللي فيها SIP ومن غير agent").
- **Keyboard shortcuts sheet (`?`).**
- **Compare sessions** (زي Compare agents في Cloud).
- **Annotations على الـ charts** (deploy، و incident).
