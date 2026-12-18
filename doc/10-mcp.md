# 10 — الـ MCP Server

## 1. إيه ده وليه؟
**MCP (Model Context Protocol)** بروتوكول مفتوح بيخلي أي AI assistant (Claude، أو IDE، أو أي MCP client) يستخدم "tools" من نظام خارجي.

الـ Console هيقدّم **MCP server** على `/mcp`. بكده تقدر تقول للـ AI مثلاً:
- "مين في room ticket-4821؟"
- "اقفل الصوت عند الرقم اللي بيعمل echo."
- "ابدأ تسجيل للاجتماع ده."
- "إيه آخر 5 مكالمات فشلت وليه؟"

**ليه ده مميز؟** LiveKit **معندهاش MCP رسمي** يتحكم في LiveKit وهو شغال (عندها docs MCP بس)، والبديل الوحيد اللي عنده MCP **closed source**.

## 2. المبدأ الأساسي
> **الـ MCP = واجهة تانية لنفس الـ Service Layer.**

نفس الـ permissions، و نفس الـ project scope، و نفس الـ audit (`via = "mcp"`)، و نفس الـ validation. **مفيش tool بيعمل حاجة الـ REST API ميقدرش يعملها.**

```
AI client ──(OAuth via Keycloak)──► /mcp ──► Auth Layer ──► Service Layer ──► LiveKit
                                                  │
                                            same RBAC + audit
```

## 3. النقل والمصادقة
| البند | القرار |
|---|---|
| Transport | **Streamable HTTP** (`POST/GET /mcp`) |
| SDK | `@modelcontextprotocol/sdk` (TypeScript) |
| Auth | **OAuth 2.1 حسب MCP Authorization spec**: الـ Console = **Resource Server**، و **Keycloak = Authorization Server** |
| Discovery | الـ Console بيقدّم `/.well-known/oauth-protected-resource` (RFC 9728) بيشاور على Keycloak realm |
| Client | `livekit-console-mcp` (public + PKCE)، أو Dynamic Client Registration لو مفعّل في Keycloak (قرار للـ admin) |
| Token | JWT من Keycloak، و `aud` لازم فيه `livekit-console-api`، ومدته 5 دقايق |
| من غير token | `401` + `WWW-Authenticate: Bearer resource_metadata="…"` |
| Session | stateless قدر الإمكان (كل request بالـ Bearer). لو الـ SDK محتاج `Mcp-Session-Id`، يتخزن مربوط بالـ `sub` |

## 4. الـ Tools

**Annotations:** كل tool ليه `readOnlyHint` و `destructiveHint` و `idempotentHint`. والـ clients بتستخدمهم عشان تطلب تأكيد من المستخدم قبل الأفعال الخطيرة.
**Project:** كل tool بياخد `project` (slug). ولو المستخدم عضو في project واحد بس، بيبقى optional.

### Phase 3a — Read-only
| Tool | Permission | الوصف |
|---|---|---|
| `list_projects` | – | الـ projects المتاحة |
| `list_rooms` | `rooms:read` | الـ live rooms + ملخص |
| `get_room` | `rooms:read` | تفاصيل + participants + tracks |
| `where_is` | `rooms:read` | شخص فين دلوقتي + history النهاردة |
| `search_sessions` | `rooms:read` | history بفلاتر |
| `get_session_timeline` | `rooms:read` | الـ timeline كـ text |
| `list_egress` | `egress:read` | |
| `list_sip_calls` | `sip:read` | بما فيها أسباب الفشل |
| `list_sip_trunks` / `list_dispatch_rules` | `sip:read` | من غير credentials |
| `list_agents_active` / `list_dispatches` | `agents:read` | |
| `get_health` | `rooms:read` | الـ connection، و nodes، و webhooks lag |
| `query_metric` | `rooms:read` | **named queries بس** (مش PromQL حر) |
| `search_audit` | `audit:read` | |
| `query_events` | `events:read` | Wide events: type، و filters، و group by، و aggregation (structured) |
| `follow_room` / `participant_history` | `events:read` | كل اتصالات room أو شخص (wide events) |

### Phase 3b — Write
| Tool | Permission | destructive |
|---|---|:-:|
| `create_room` | `rooms:write` | |
| `end_room` | `rooms:write` | ✓ |
| `mute_track` | `participants:write` | |
| `remove_participant` | `participants:write` | ✓ |
| `update_participant_permissions` | `participants:write` | |
| `start_egress` (presets بس + room) | `egress:write` | |
| `stop_egress` | `egress:write` | ✓ |
| `dispatch_agent` | `agents:dispatch` | |
| `make_outbound_call` | `sip:call` | ✓ (بيكلّف فلوس) |
| `transfer_call` | `sip:call` | ✓ |

### مش هيتعرض في MCP (قرار أمان)
- `tokens:create`: الـ AI ميطلعش LiveKit tokens.
- إنشاء أو تعديل SIP trunks (فيها credentials)، و storage targets، و connections، و platform.
- مسح التسجيلات.
- قراءة قيم الـ secrets أو الـ stream keys.

### Resources (اختياري)
- `livekit://projects/{p}/rooms/{room}`: snapshot للـ room.
- `livekit://projects/{p}/sessions/{id}/timeline`.

### Prompts (اختياري)
- `diagnose_call` (call id): يجمع timeline + SIP status + metrics ويطلب تحليل.
- `room_summary` (room).

## 5. الأمان الخاص بالـ MCP
| الخطر | الحماية |
|---|---|
| Prompt injection من البيانات (اسم participant أو metadata فيها تعليمات) | الـ outputs بتتعلّم كـ data. و metadata و attributes بتترجع بـ `truncate` (2KB) في حقل واضح إنه user-supplied |
| AI بيعمل أفعال كتير بسرعة | rate limit منفصل للـ MCP (60/دقيقة، و 5/دقيقة للـ destructive) |
| Confused deputy | الـ token لازم `aud = livekit-console-api`، و **ممنوع** token passthrough لأي service تاني |
| تسريب بيانات بين projects | نفس الـ project scope والـ RLS |
| Kill switch | إعداد على مستوى الـ platform: `mcp.enabled`، و `mcp.writeEnabled`، ولكل project: `mcp.allowed` |
| Audit | كل tool call بيتسجل (+ `client_id` + اسم الـ MCP client من الـ initialize) |

## 6. الاختبار
- **MCP Inspector** يدوي.
- **Integration tests:** client حقيقي (SDK) ← `/mcp` بـ token لكل role، وكل tool بيتختبر بالـ permission الصح والغلط.
- **Contract test:** أي tool بيرجّع نفس البيانات اللي بيرجّعها الـ REST endpoint المقابل ليه.
