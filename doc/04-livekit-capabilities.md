# 04 — قدرات LiveKit: إيه اللي الـ Console يقدر يتحكم فيه

> المصدر: protobufs في `github.com/livekit/protocol` و docs.livekit.io، اتراجعوا 2026-12-18 على LiveKit server v1.14.1.
> **[OSS]** = متاح في الـ self-hosted. **[Cloud]** = LiveKit Cloud بس. **[?]** = موجود في الكود بس الـ docs بتقول Cloud-only، فلازم يتختبر.

## 1. RoomService

| Method | الحالة | الـ Console بيستخدمه في | Phase |
|---|---|---|---|
| `CreateRoom` (name، empty_timeout، departure_timeout، max_participants، metadata، agents) | OSS | Rooms ← New room | 1 |
| `ListRooms` (names filter) | OSS | Rooms list، Overview، reconcile | 1 |
| `DeleteRoom` | OSS | Room ← End room (بيطرد الكل) | 1 |
| `UpdateRoomMetadata` | OSS | Room ← Metadata editor | 1 |
| `ListParticipants` | OSS | Room detail، deprovision | 1 |
| `GetParticipant` | OSS | Participant drawer | 1 |
| `RemoveParticipant` | OSS (و `revoke_token_ts` Cloud) | Kick، deprovision | 1 |
| `MutePublishedTrack` | OSS | Mute track | 1 |
| `UpdateParticipant` (metadata، permission، name، attributes) | OSS | Permissions editor | 1 |
| `UpdateSubscriptions` | OSS | (advanced، مش في الـ UI) | – |
| `SendData` | OSS | Room ← Send data message | 2 |
| `PerformRpc` | OSS (موجود في الـ proto، والـ docs مش بتذكره) | Agents ← Call RPC (debug) | 3 |
| `MoveParticipant` / `ForwardParticipant` | **[?]** الـ docs: Cloud only | warm transfer — feature flag بعد اختبار | 3 |

## 2. Egress

| Method | Phase |
|---|---|
| `StartRoomCompositeEgress` | 2 |
| `StartWebEgress` | 2 |
| `StartParticipantEgress` | 2 |
| `StartTrackCompositeEgress` | 2 |
| `StartTrackEgress` | 2 |
| `StartEgress` (generic جديد) | يتقيّم في Phase 2: لو بيغطي الأنواع كلها، نستخدمه بدل الخمسة |
| `UpdateLayout` / `UpdateStream` (إضافة أو شيل RTMP URLs) | 2 |
| `ListEgress` / `StopEgress` | 2 |

**المخرجات:** file (MP4/OGG)، و stream (RTMP/SRT)، و segments (HLS)، و images.

## 3. Ingress
`CreateIngress` (RTMP، WHIP، URL)، و `UpdateIngress`، و `ListIngress`، و `DeleteIngress`. كلهم في **Phase 2**.

## 4. SIP

| Method | Phase |
|---|---|
| `Create/Update/Get/List SIPInboundTrunk` | 2 |
| `Create/Update/Get/List SIPOutboundTrunk` | 2 |
| `DeleteSIPTrunk` | 2 |
| `Create/Update/List/Delete SIPDispatchRule` (`room_preset` Cloud only) | 2 |
| `CreateSIPParticipant` (outbound call) | 2 |
| `TransferSIPParticipant` (cold transfer) | 2 |
| `Start/Stop/List SIPSensitiveInput` | 3 (لو محتاجينه لإدخال بيانات حساسة بالـ DTMF) |
| `ListSIPTrunk` | legacy، **متستخدموش** |

> ⚠️ **مفيش Helm chart رسمي لـ SIP.** لازم يتعمل deployment يدوي (شوف [11-kubernetes.md](11-kubernetes.md)).
> **Phone Numbers** (شراء أرقام) Cloud only. في الـ self-hosted الأرقام جاية من SIP provider خارجي (Twilio، Telnyx، أو PBX داخلي).

## 5. AgentDispatchService

| Method | ملاحظات | Phase |
|---|---|---|
| `CreateDispatch(agent_name, room, metadata)` | metadata لحد 512 KiB (JSON). بيعمل الـ room لو مش موجودة. `restart_policy` Cloud only | 2 |
| `ListDispatch(room)` | | 2 |
| `DeleteDispatch` | | 2 |

**مهم عن الـ agents في الـ self-hosted:**
- الـ workers بيعملوا register مع LiveKit عن طريق WebSocket خارج منهم. **مفيش API بيرجّع قائمة الـ workers.**
- لو الـ worker ليه `agent_name`، الـ automatic dispatch بيتقفل، ومبيدخلش غير بـ `CreateDispatch`، أو بـ token فيه `RoomConfiguration.agents`، أو بـ SIP dispatch rule فيها `room_config.agents`.
- الـ worker بيطلّع health على `:8081`.
- الـ Console بيعرف الـ agents الموجودين في room من `ParticipantInfo.kind == AGENT`.

## 6. Webhooks

| الحدث | OSS؟ | الـ Console بيعمل بيه إيه |
|---|:-:|---|
| `room_started` / `room_finished` | ✓ | فتح وقفل `room_sessions` |
| `participant_joined` / `participant_left` / `participant_connection_aborted` | ✓ | `participant_sessions` + live update |
| `track_published` / `track_unpublished` | ✓ | `track_events` |
| `egress_started` / `egress_updated` / `egress_ended` | ✓ | `egress_jobs`، و `recordings` |
| `ingress_started` / `ingress_ended` | ✓ | `ingress_sessions` |
| `agent_job_pending/started/ended` | **Cloud** | – (بنستخدم participant_joined مع kind=AGENT) |

- **التسليم:** `POST`، و `Content-Type: application/webhook+json`، و header اسمه `Authorization` فيه JWT موقّع بالـ API key/secret وفيه sha256 للـ body. بنتأكد منه بـ `WebhookReceiver` من الـ SDK.
- **التسليم مش مضمون** (فيه retry، والترتيب محفوظ)، وعشان كده الـ reconcile jobs **إلزامية**.
- **الإعداد في LiveKit:**
```yaml
webhook:
  api_key: <console-webhook-key>      # الـ key اللي بيوقّع بيه
  urls:
    - http://livekit-console.livekit-console.svc.cluster.local/webhooks/livekit/<connectionId>
```

## 7. Prometheus metrics
- في الـ config: `prometheus_port: 6789`، والـ metrics على `/metrics`.
- الـ Console بيستخدم Prometheus (مش الـ endpoint مباشرة) عن طريق PromQL، عشان ياخد history.
- أمثلة على اللي هنعرضه: rooms، و participants، و tracks لكل node، و packet loss و NACK، و bytes in/out، و CPU و memory.
- **الـ AI model اللي بينفّذ لازم يقرا أسماء الـ metrics الفعلية من `/metrics`** ويحطها في ملف config (`metrics-map.ts`)، **ميخمّنهاش**.

## 8. Tokens (VideoGrant) اللي الـ Console بيصدرها

| الاستخدام | Grants | TTL |
|---|---|---|
| Playground join | `roomJoin`، و `room`، و `canPublish`، و `canSubscribe`، و `canPublishData` | 10 دقايق |
| **Observe (دخول مخفي)** | `roomJoin`، و `room`، و `hidden: true`، و `canPublish: false`، و `canSubscribe: true` | 10 دقايق |
| Test token (generator) | حسب اختيار المستخدم، **بحد أقصى** يحدده الـ admin | default 1 ساعة، وأقصى 24 ساعة |
| Server API calls (داخلي) | `roomAdmin`، و `roomCreate`، و `roomList`، و `roomRecord`، و `ingressAdmin`، و SIP admin/call | دقيقة (الـ SDK بيصدرها لكل call) |

**القواعد:** `identity = sub` بتاع المستخدم، و `name = اسمه`، و attributes فيها `issued_by=console` و `kc_sub`، وكل token يتسجل في الـ audit (من غير قيمة الـ token نفسه).
