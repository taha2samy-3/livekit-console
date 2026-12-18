# Phase 2: الناقص بعد PR A والحالة

> مراجعة لـ PR A (#19، ‏M1+M2) مقارنة بـ [20-phase2-plan.md](20-phase2-plan.md) و [06-gui.md](06-gui.md).
> كل بند: **الناقص ← هيتعمل فين ← إزاي نتأكد**. القرارات في [CHANGELOG.md](CHANGELOG.md) (IMP-036 وبعده).
> ✅ = اتعمل، 🔧 = شغالين عليه في PR B، ⏳ = محتاج حاجة بره الكود.

## ناقص من PR A (M1+M2)

| # | البند | فين | التأكد | الحالة |
|---|---|---|---|---|
| A1 | tests لحدود الـ token (أقصى TTL من الإعدادات) | `ops.int.test.ts` | integration | ✅ |
| A2 | الـ retention: الـ legal hold مبيتمسحش | `ops.int.test.ts` | integration | ✅ |
| A3 | E2E بـ retention صغير يثبت إن التسجيل بيتمسح من S3 والـ DB | `e2e/08` | e2e-media | ⏳ (الـ integration بيغطي المنطق؛ الـ E2E محتاج تقديم الساعة) |
| A4 | `Idempotency-Key` على بدء الـ egress (IMP-056)، والـ UI بيبعته | `routes/media` + `idempotency_keys` | integration | ✅ |
| A5 | PUT للـ storage target والـ preset (الـ ingress اتأجّل، IMP-062) | services + routes | permission matrix | ✅ |
| A6 | حالة الـ ingress من الـ webhooks (IMP-055) | pipeline | integration | ✅ (القايمة لسه بتاخد الحالة من LiveKit مباشرة) |
| A7 | زرار "Start egress" في صفحة الـ Room | `RoomPage` | a11y | ✅ |
| A8 | Egress: عمود Duration و Started by، و "Retry with same settings" (IMP-061) | `EgressPage` | a11y | ✅ |
| A9 | Tokens: عرض الـ token متفكوك، و "Open in Playground" | `TokensPage` | unit | ✅ |
| A10 | Recordings: badge "بينتهي خلال" | `RecordingsPage` | a11y | ✅ |
| A11 | Webhooks: المعدل وأخطاء التحقق من التوقيع | `WebhooksPage` + service | integration | ⏳ (الـ status فيه عدد آخر ساعة والأخطاء؛ أخطاء التوقيع مش بتتخزن لأنها بترفض قبل الـ DB) |
| A12 | [09-backend-api.md](09-backend-api.md) §4 بالـ routes الحقيقية، و a11y checklist بالصفحات الجديدة | docs | مراجعة | ✅ |

## PR B (M3 + M4 + M5 + M6)

| # | البند | الحالة |
|---|---|---|
| B1 | Migration 0003 (agent health، و ingress status، و saved views، و cursors، و idempotency، و grants الـ telemetry) | ✅ |
| B2 | Webhook pipeline: `sip_calls`، وحالة الـ ingress، و hook الـ `room_started` | ✅ |
| B3 | SIP (trunks، و rules، و calls، و transfer، و test call) و Agents و health job: services و routes و UI | ✅ |
| B4 | Wide events builder و Explorer و saved views و follow و export و `console.request` / `console.job` | ✅ |
| B5 | OTel export (traces، و logs، و metrics، و PII، و cursors، و backoff، و test export، و re-export، و Open trace) | ✅ |
| B6 | Project settings (retention، و TTL، و auto-record، و defaults، و telemetry) | ✅ |
| B7 | ⌘K command palette (IMP-064) | ✅ |
| B8 | `deploy/otel/collector-example.yaml` | ✅ |
| B9 | CI موزّع (IMP-057، و IMP-063): e2e core/media/sip، و integration ×2، و perf، و otel | ✅ (بيتأكد في الـ CI) |
| B10 | `/test` load test يشمل الـ egress و SIP والـ Event log | ✅ |

| B11 | Release workflow: images و Helm chart و GitHub Release من tag (IMP-058) | ✅ |

## ثغرات معروفة ومقبولة (متوثقة)

| البند | السبب | امتى يتحل |
|---|---|---|
| `ingress.session` wide event مش بيتبني | مفيش جدول لجلسات الـ ingress (بس `status` الحالي) | لما نزود `ingress_sessions` |
| خطوة الـ audio في الـ test call ممكن تفشل في الـ CI | SIPp بيبعت signaling من غير RTP حقيقي | مع trunk حقيقي بتعدّي |
| OTLP ‏grpc و protobuf مش مدعومين | IMP-041 | لو حد طلبهم |
| الـ export كل دقيقة مش كل 5 ثواني | pg-boss أقل cron دقيقة (IMP-042) | — |
| PUT للـ ingress | IMP-062 | لما نصمم "shown once" للتحديث |
| Manual a11y pass و Helm على staging | محتاجين إنسان و cluster | ⏳ |
