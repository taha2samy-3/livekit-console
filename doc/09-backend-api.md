# 09 — الـ Backend API بتاع الـ Console

## 1. قواعد عامة
- **Base:** `/api/v1`. **JSON** بس. **camelCase** في الـ JSON.
- **Auth:** session cookie (web)، أو `Authorization: Bearer <keycloak JWT>` (MCP و service).
- **CSRF:** header `X-CSRF-Token` على أي mutation جاية بـ cookie.
- **Validation:** zod schemas من `packages/shared`، و الـ frontend بيستخدم نفس الـ schemas.
- **Project scope:** `/api/v1/projects/{project}/…`. **أسماء الـ rooms في الـ API من غير prefix**، والـ backend بيضيفه.
- **Pagination:** cursor-based: `?limit=50&cursor=…` ← `{ items, nextCursor }`.
- **Errors** (RFC 9457 problem+json):
```json
{ "type": "https://console/errors/permission-denied", "title": "Permission denied",
  "status": 403, "detail": "Requires participants:write", "requestId": "req_01H…" }
```
| Status | امتى |
|---|---|
| 400 | validation |
| 401 | مفيش session أو خلصت |
| 403 | عنده access للـ project بس معندوش الـ permission |
| 404 | مش موجود **أو** مش في الـ project بتاعه |
| 409 | تعارض (room موجودة، …) |
| 422 | LiveKit رفض الطلب (التفاصيل في `detail`) |
| 429 | rate limit |
| 502 / 503 | LiveKit مش متاح |

- **Idempotency:** الـ POSTs الحساسة (start egress، و outbound call) بتقبل `Idempotency-Key` header.
- **Rate limits** (لكل actor): 300/دقيقة عام، و 10/دقيقة لـ `sip:call`، و 30/دقيقة لـ `tokens:create`.
- **OpenAPI:** بيتولد من الـ zod schemas (`/api/v1/openapi.json`) ومتاح للـ developers.

## 2. الـ Endpoints

### Auth و Session (من غير `/api/v1`)
| Method | Path | الوصف |
|---|---|---|
| GET | `/auth/login?returnTo=` | يبدأ OIDC |
| GET | `/auth/callback` | يرجع من Keycloak |
| POST | `/auth/logout` | |
| POST | `/auth/backchannel-logout` | Keycloak → Console (logout_token) |
| GET | `/api/v1/me` | `{ sub, name, email, roles, permissions, projects[] , csrfToken }` |

### Overview و Events
| Method | Path | Permission |
|---|---|---|
| GET | `/projects/{p}/overview` | `rooms:read` |
| GET | `/projects/{p}/events/stream` (SSE) | `rooms:read` |
| GET | `/projects/{p}/metrics?query=&from=&to=&step=` (PromQL **مسموح** من قائمة named queries بس، **مش PromQL حر**) | `rooms:read` |

### Rooms و Participants
| Method | Path | Permission |
|---|---|---|
| GET | `/projects/{p}/rooms` | `rooms:read` |
| POST | `/projects/{p}/rooms` | `rooms:write` |
| GET | `/projects/{p}/rooms/{room}` | `rooms:read` |
| DELETE | `/projects/{p}/rooms/{room}` | `rooms:write` |
| PATCH | `/projects/{p}/rooms/{room}/metadata` | `rooms:write` |
| POST | `/projects/{p}/rooms/{room}/data` | `participants:write` |
| GET | `/projects/{p}/rooms/{room}/participants` | `rooms:read` |
| GET | `/projects/{p}/rooms/{room}/participants/{identity}` | `rooms:read` |
| DELETE | `/projects/{p}/rooms/{room}/participants/{identity}` | `participants:write` |
| PATCH | `/projects/{p}/rooms/{room}/participants/{identity}` (metadata، و permission، و name، و attributes) | `participants:write` |
| POST | `/projects/{p}/rooms/{room}/participants/{identity}/tracks/{trackSid}/mute` `{muted}` | `participants:write` |
| GET | `/projects/{p}/where-is?q=` | `rooms:read` |

### History
| Method | Path | Permission |
|---|---|---|
| GET | `/projects/{p}/sessions?from&to&room&identity&has` | `rooms:read` |
| GET | `/projects/{p}/sessions/{id}` (+ participants و timeline) | `rooms:read` |
| GET | `/projects/{p}/sessions/{id}/export?format=csv|json` | `rooms:read` |

### Wide Event Log
| Method | Path | Permission |
|---|---|---|
| POST | `/projects/{p}/events/query` `{type, where[], groupBy[], aggs[], from, to, limit}` (structured، **مش SQL**) | `events:read` |
| GET | `/projects/{p}/events/{id}` | `events:read` |
| GET | `/projects/{p}/events/keys?type=` (الـ attributes المتاحة للـ autocomplete) | `events:read` |
| GET | `/projects/{p}/events/follow?room=|identity=` (SSE: raw + wide) | `events:read` |
| GET/POST/DELETE | `/projects/{p}/events/views` (saved views) | `events:read` |

### Telemetry (OTel)
| Method | Path | Permission |
|---|---|---|
| GET/PUT | `/projects/{p}/telemetry` (enabled، و pii، و signals) | `telemetry:settings` |
| GET/PUT | `/platform/telemetry` (endpoint، و protocol، و headers ref، و link template) | platform-admin |
| POST | `/platform/telemetry/test` | platform-admin |
| POST | `/platform/telemetry/reexport` `{from}` | platform-admin |
| GET | `/platform/telemetry/status` | platform-admin |

### Egress و Recordings
| Method | Path | Permission |
|---|---|---|
| GET | `/projects/{p}/egress?status=active|ended` | `egress:read` |
| POST | `/projects/{p}/egress` `{type, …}` | `egress:write` |
| POST | `/projects/{p}/egress/{id}/stop` | `egress:write` |
| PATCH | `/projects/{p}/egress/{id}/layout` و `/stream` | `egress:write` |
| GET/POST/PUT/DELETE | `/projects/{p}/egress-presets` | `egress:write` |
| GET | `/projects/{p}/recordings` | `recordings:read` |
| POST | `/projects/{p}/recordings/{id}/url` → presigned (5 دقايق) | `recordings:read` |
| DELETE | `/projects/{p}/recordings/{id}` | `recordings:delete` |
| PATCH | `/projects/{p}/recordings/{id}` `{legalHold}` | `project:settings` |

### Ingress
`GET/POST /projects/{p}/ingress`، و `PATCH/DELETE /projects/{p}/ingress/{id}`، و `POST …/{id}/rotate-key`. الـ Permissions: `ingress:read` و `ingress:write`.

### SIP
| Method | Path | Permission |
|---|---|---|
| GET/POST | `/projects/{p}/sip/inbound-trunks` | `sip:read` / `sip:write` |
| GET/PUT/DELETE | `/projects/{p}/sip/inbound-trunks/{id}` | |
| GET/POST/PUT/DELETE | `/projects/{p}/sip/outbound-trunks[/{id}]` | |
| GET/POST/PUT/DELETE | `/projects/{p}/sip/dispatch-rules[/{id}]` | |
| GET | `/projects/{p}/sip/calls?status=` | `sip:read` |
| POST | `/projects/{p}/sip/calls` (outbound) | `sip:call` |
| POST | `/projects/{p}/sip/calls/{identity}/transfer` | `sip:call` |
| POST | `/projects/{p}/sip/test-call` → stream من الخطوات (SSE) | `sip:call` |

### Agents
| Method | Path | Permission |
|---|---|---|
| GET | `/projects/{p}/agents/active` | `agents:read` |
| GET | `/projects/{p}/agents/dispatches?room=` | `agents:read` |
| POST | `/projects/{p}/agents/dispatches` | `agents:dispatch` |
| DELETE | `/projects/{p}/agents/dispatches/{id}?room=` | `agents:dispatch` |
| GET/POST/PUT/DELETE | `/projects/{p}/agents/definitions` | `project:settings` |
| GET | `/projects/{p}/agents/health` | `agents:read` |

### Developer
| Method | Path | Permission |
|---|---|---|
| POST | `/projects/{p}/tokens` (Token Service، و TTL ≤ الحد) | `tokens:create` |
| POST | `/projects/{p}/playground/token` `{room, mode: join|observe}` | `tokens:create` |
| GET | `/projects/{p}/webhooks/events?event&room&from&to` | `webhooks:read` |
| GET | `/projects/{p}/webhooks/status` | `webhooks:read` |
| POST | `/projects/{p}/webhooks/test` | `webhooks:read` |

### Admin
`GET /projects/{p}/audit` (`audit:read`)، و `GET/PUT /projects/{p}/settings` (`project:settings`)، و `GET/POST/PUT/DELETE /projects/{p}/storage-targets` (`project:settings`).

### Platform (`platform-admin`)
`/platform/connections[/{id}]` (+ `POST …/test`)، و `/platform/projects[/{id}]`، و `/platform/audit`، و `/platform/health`.

### Webhooks و Internal (مش للمتصفح)
| Method | Path | Auth |
|---|---|---|
| POST | `/webhooks/livekit/{connectionId}` | توقيع LiveKit |
| POST | `/internal/keycloak-events` | HMAC (Phase 3، لو SPI) |
| GET | `/healthz` (liveness)، و `/readyz` (DB + migrations) | مفيش، داخلي بس |
| GET | `/metrics` (Prometheus بتاع الـ Console نفسه) | داخلي بس |

### MCP
`/mcp` (Streamable HTTP). التفاصيل في [10-mcp.md](10-mcp.md).

## 3. SSE (Live events)
- `GET /api/v1/projects/{p}/events/stream`، و `Content-Type: text/event-stream`.
- الأحداث: `room.started`، و `room.finished`، و `participant.joined`، و `participant.left`، و `track.published`، و `track.unpublished`، و `egress.updated`، و `ingress.updated`، و `sip.call.updated`، و `connection.status`.
- `data` = DTO مختصر (من غير prefix).
- **Heartbeat** كل 15 ثانية (`: ping`)، و `Last-Event-ID` للـ reconnect (من الـ DB، آخر 5 دقايق).
- الـ frontend: مع كل حدث بيعمل invalidate للـ TanStack Query المناسبة.

## 4. الـ routes المنفّذة في Phase 2 (المرجع الفعلي)

> الجدول ده متولّد من `apps/server/src/http/permission-matrix.test.ts` (اختبار بيفشل لو route اتزوّد من غير ما يتسجل هنا في الـ matrix). الـ prefix ‏`/api/v1`. لو في اختلاف عن §2 فوق، **الجدول ده هو الصح** والفرق متسجل في [CHANGELOG.md](CHANGELOG.md).

| Method | Path | Permission |
|---|---|---|
| GET | `/projects/:project/storage-targets` | `egress:read` |
| POST | `/projects/:project/storage-targets` | `project:settings` |
| DELETE | `/projects/:project/storage-targets/:id` | `project:settings` |
| POST | `/projects/:project/storage-targets/:id/test` | `project:settings` |
| GET | `/projects/:project/egress` | `egress:read` |
| POST | `/projects/:project/egress` | `egress:write` |
| POST | `/projects/:project/egress/:id/stop` | `egress:write` |
| PATCH | `/projects/:project/egress/:id/layout` | `egress:write` |
| PATCH | `/projects/:project/egress/:id/stream` | `egress:write` |
| GET | `/projects/:project/egress-presets` | `egress:read` |
| POST | `/projects/:project/egress-presets` | `egress:write` |
| DELETE | `/projects/:project/egress-presets/:id` | `egress:write` |
| GET | `/projects/:project/recordings` | `recordings:read` |
| POST | `/projects/:project/recordings/:id/url` | `recordings:read` |
| PATCH | `/projects/:project/recordings/:id` | `project:settings` |
| DELETE | `/projects/:project/recordings/:id` | `recordings:delete` |
| GET | `/projects/:project/ingress` | `ingress:read` |
| POST | `/projects/:project/ingress` | `ingress:write` |
| DELETE | `/projects/:project/ingress/:id` | `ingress:write` |
| POST | `/projects/:project/ingress/:id/rotate-key` | `ingress:write` |
| POST | `/projects/:project/tokens` | `tokens:create` |
| POST | `/projects/:project/playground/token` | `tokens:create` |
| GET | `/projects/:project/webhooks/events` | `webhooks:read` |
| GET | `/projects/:project/webhooks/events/:id` | `webhooks:read` |
| GET | `/projects/:project/webhooks/status` | `webhooks:read` |
| POST | `/projects/:project/webhooks/test` | `webhooks:read` |
| PUT | `/projects/:project/storage-targets/:id` | `project:settings` |
| PUT | `/projects/:project/egress-presets/:id` | `egress:write` |
| GET | `/projects/:project/sip/trunks` | `sip:read` |
| POST | `/projects/:project/sip/trunks/inbound` | `sip:write` |
| POST | `/projects/:project/sip/trunks/outbound` | `sip:write` |
| DELETE | `/projects/:project/sip/trunks/:id` | `sip:write` |
| GET | `/projects/:project/sip/rules` | `sip:read` |
| POST | `/projects/:project/sip/rules` | `sip:write` |
| DELETE | `/projects/:project/sip/rules/:id` | `sip:write` |
| GET | `/projects/:project/sip/calls` | `sip:read` |
| POST | `/projects/:project/sip/calls` | `sip:call` |
| POST | `/projects/:project/sip/transfer` | `sip:call` |
| POST | `/projects/:project/sip/test-call` | `sip:call` |
| GET | `/projects/:project/agents/active` | `agents:read` |
| GET | `/projects/:project/agents/dispatches` | `agents:read` |
| POST | `/projects/:project/agents/dispatches` | `agents:dispatch` |
| DELETE | `/projects/:project/agents/dispatches/:id` | `agents:dispatch` |
| GET | `/projects/:project/agents/definitions` | `agents:read` |
| POST | `/projects/:project/agents/definitions` | `project:settings` |
| DELETE | `/projects/:project/agents/definitions/:id` | `project:settings` |
| POST | `/projects/:project/wide-events/query` | `events:read` |
| GET | `/projects/:project/wide-events/tail` | `events:read` |
| GET | `/projects/:project/wide-events/:id` | `events:read` |
| GET | `/projects/:project/saved-views` | `events:read` |
| POST | `/projects/:project/saved-views` | `events:read` |
| DELETE | `/projects/:project/saved-views/:id` | `events:read` |
| GET | `/projects/:project/settings` | `project:settings` |
| PUT | `/projects/:project/settings` | `project:settings` |
| GET | `/projects/:project/telemetry` | `telemetry:settings` |
| PUT | `/projects/:project/telemetry` | `telemetry:settings` |
| POST | `/projects/:project/telemetry/reexport` | `telemetry:settings` |
| GET | `/platform/telemetry` | `platform:admin` |
| PUT | `/platform/telemetry` | `platform:admin` |
| GET | `/platform/telemetry/status` | `platform:admin` |
| POST | `/platform/telemetry/test` | `platform:admin` |
| GET | `/telemetry/trace-link` | `authenticated` |

ملاحظات:
- `POST /projects/{p}/egress` بيقبل header ‏`Idempotency-Key` (IMP-056).
- `POST /projects/{p}/sip/test-call` بيرد بـ SSE (`event: step`، و `done`، و `error`) على نفس الطلب، لأن `EventSource` مبيعملش POST (IMP-052).
- `wide-events/query` لأنواع `console.*` محتاج كمان `audit:read` (IMP-039).
