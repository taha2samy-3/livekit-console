# 02 — المصادقة والصلاحيات (Keycloak / OIDC)

## 1. ليه الموضوع ده مهم؟
- LiveKit Cloud بيدّي **SSO في خطة Enterprise بس**، و **RBAC في Scale و Enterprise بس**، وفي الـ self-hosted **مفيش أي حاجة**.
- البدائل المجتمعية (زي `unpod-ai/livekit-console`) بتستخدم **حسابات محلية** (Admin و Viewer)، ومفيهاش OIDC.
- عشان كده الدخول بـ Keycloak مع ربط الصلاحيات بالـ groups هو **أهم ميزة بتميّز** الـ Console ده.

## 2. الإعداد في Keycloak (مطلوب قبل التنفيذ)

### 2.1 Client للـ Console (البشر)
| الإعداد | القيمة |
|---|---|
| Client ID | `livekit-console` |
| Client authentication | ON (confidential) |
| Standard flow | ON |
| PKCE | S256 (إلزامي) |
| Direct access grants | **OFF** |
| Implicit flow | **OFF** |
| Valid redirect URIs | `https://console.example.com/auth/callback` (بالظبط، من غير `*`) |
| Post logout redirect | `https://console.example.com/` |
| Back-channel logout URL | `https://console.example.com/auth/backchannel-logout` |
| Back-channel logout session required | ON |
| Access token lifespan | 5 دقايق |
| SSO session idle | 30 دقيقة (حسب سياسة الشركة) |

### 2.2 Client للـ MCP (الـ AI assistants)
| الإعداد | القيمة |
|---|---|
| Client ID | `livekit-console-mcp` |
| النوع | public client + PKCE (لـ MCP clients اللي بيعملوا OAuth flow) |
| Audience | الـ token لازم يحتوي `aud = livekit-console-api` (Audience mapper) |
| تفاصيل | [10-mcp.md](10-mcp.md) |

### 2.3 Client للتطبيقات (service accounts)
- `svc-<app-name>`: client credentials grant، للتطبيقات اللي هتطلب tokens من الـ Token Service في الـ Shared multi-tenancy.
- الـ service account بياخد role و group زي أي مستخدم.

### 2.4 الأدوار (Client roles على `livekit-console`)
| Role | الوصف |
|---|---|
| `viewer` | قراءة بس |
| `operator` | تشغيل يومي: mute، و kick، وبدء أو إيقاف recording |
| `developer` | كل اللي فات + SIP، و Ingress، و tokens، و webhooks، و agent dispatch |
| `builder` | Flows و prompts (لو الـ Flow Builder اتعمل) |
| `admin` | كل حاجة جوه الـ projects اللي هو فيها |
| `platform-admin` | كل الـ projects، و Connections، و Platform settings، و audit الكامل |

### 2.5 Groups
```
/projects/<project_slug>          ← عضوية الـ project
```
- **Mapper:** Group Membership، و claim name `groups`، و Full group path = ON، ومتضاف لـ ID token و access token و userinfo.
- **Mapper:** Client roles ← claim `resource_access.livekit-console.roles` (الافتراضي في Keycloak).
- **الأدوار تتدي للـ groups مش للأشخاص.** مثلاً group `/teams/support-operators` ليه role `operator` وعضو في `/projects/support`.

## 3. الـ Permissions (في الكود)
الأدوار بتتحول لـ permissions دقيقة. الكود **دايماً** بيتأكد من الـ permission، **مش** من اسم الـ role.

| Permission | viewer | operator | developer | builder | admin |
|---|:-:|:-:|:-:|:-:|:-:|
| `rooms:read` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `rooms:write` (create، delete، metadata) | | | ✓ | | ✓ |
| `participants:write` (mute، kick، permissions، data) | | ✓ | ✓ | | ✓ |
| `egress:read` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `egress:write` | | ✓ | ✓ | | ✓ |
| `recordings:read` (تشغيل وتحميل) | | ✓ | ✓ | | ✓ |
| `recordings:delete` | | | | | ✓ |
| `ingress:read` / `ingress:write` | ✓ / | ✓ / | ✓ / ✓ | ✓ / | ✓ / ✓ |
| `sip:read` / `sip:write` | ✓ / | ✓ / | ✓ / ✓ | ✓ / | ✓ / ✓ |
| `sip:call` (outbound calls — بتكلّف فلوس) | | | ✓ | | ✓ |
| `agents:read` / `agents:dispatch` | ✓ / | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ |
| `tokens:create` | | | ✓ | ✓ | ✓ |
| `webhooks:read` | | | ✓ | | ✓ |
| `events:read` (Wide Event Log / Explorer) | | ✓ | ✓ | ✓ | ✓ |
| `telemetry:settings` (OTel export لكل project) | | | | | ✓ |
| `flows:read` / `flows:write` / `flows:publish` | ✓ / / | ✓ / / | ✓ / ✓ / ✓ | ✓ / ✓ / ✓ | ✓ / ✓ / ✓ |
| `audit:read` | | | | | ✓ |
| `project:settings` | | | | | ✓ |
| `platform:*` | | | | | (platform-admin بس) |

- الجدول ده بيتحط في `packages/shared/src/permissions.ts` كـ **مصدر واحد** للـ frontend (إخفاء الأزرار) والـ backend (المنع الفعلي).

## 4. تدفق الدخول (Browser)

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as Console Server
    participant K as Keycloak
    B->>C: GET /p/support/rooms (no session)
    C-->>B: 302 /auth/login?returnTo=/p/support/rooms
    B->>C: GET /auth/login
    C->>C: generate state + nonce + PKCE verifier (store in short-lived signed cookie)
    C-->>B: 302 Keycloak /auth?...&code_challenge=...
    B->>K: login (+MFA)
    K-->>B: 302 /auth/callback?code&state
    B->>C: GET /auth/callback
    C->>K: token exchange (code + verifier + client secret)
    K-->>C: id_token, access_token, refresh_token
    C->>C: validate id_token (iss, aud, exp, nonce)
    C->>C: create session row (tokens encrypted with AES-GCM)
    C-->>B: Set-Cookie lkc_session=<random id>; HttpOnly; Secure; SameSite=Lax; Path=/
    C-->>B: 302 returnTo (بعد التأكد إنه path داخلي، عشان منعملش open redirect)
```

### قواعد الـ Session
- **الـ cookie فيه session id عشوائي بس** (32 bytes)، و الـ tokens في Postgres **متشفرة**.
- في كل request: لو الـ access token فاضل له أقل من 60 ثانية، يتعمل refresh. لو الـ refresh فشل، الـ session تتمسح ويرجع `401`، والـ SPA تحوّل لصفحة login.
- **Idle timeout** للـ session: 30 دقيقة. **Absolute timeout**: 12 ساعة.
- **CSRF:** أي request بيغيّر حاجة (POST و PUT و PATCH و DELETE) لازم فيه header `X-CSRF-Token` يطابق القيمة اللي في الـ session (double submit).
- **Logout:** يمسح الـ session، وبعدين redirect لـ Keycloak end_session_endpoint مع `id_token_hint`.

## 5. "لو حد مشي" — Deprovisioning

### 5.1 المشكلة
- الـ LiveKit access token عبارة عن JWT. **إلغاء الـ token (`revoke_token_ts`) متاح في LiveKit Cloud بس**. في الـ self-hosted، الـ token بيفضل صالح لحد ما يخلص.
- يعني لو موظف اتشال من Keycloak ومعاه token صالح 24 ساعة، يقدر يدخل rooms طول اليوم.

### 5.2 الحل: 5 طبقات
| # | الطبقة | التوقيت |
|---|---|---|
| 1 | **Back-channel logout:** Keycloak يبلّغ الـ Console، والـ Console يمسح كل sessions الشخص ده | ثواني |
| 2 | **Refresh فاشل:** لو الطبقة 1 فشلت، أول refresh هيرجع خطأ | ≤ 5 دقايق |
| 3 | **TTL قصير لأي LiveKit token الـ Console يصدره:** 10 دقايق للـ join (والـ participant بيفضل جوه بعد الـ join، بس ميقدرش يرجع يدخل) | ≤ 10 دقايق |
| 4 | **الطرد النشط:** الـ Console يدور في كل الـ rooms على أي participant الـ `identity` بتاعه = `sub` بتاع الشخص، وينادي `RemoveParticipant` | ≤ 1 دقيقة |
| 5 | **Reconciliation:** job كل 5 دقايق يجمع كل الـ identities الموجودة في الـ rooms اللي شكلها `sub` (UUID)، ويسأل Keycloak Admin API عن حالتهم، ويطرد أي حد disabled أو مش موجود | ≤ 5 دقايق |

### 5.3 الـ Console يعرف إزاي إن حد اتعمله disable؟
| الطريقة | التفاصيل | القرار |
|---|---|---|
| **A. Keycloak Event Listener SPI** | extension صغيرة (Java JAR) في Keycloak، بتبعت `POST /internal/keycloak-events` للـ Console لما يحصل `UPDATE` على user فيه `enabled=false`، أو `DELETE`، أو إزالة من group. موقّعة بـ HMAC. | **الأفضل** (Phase 1 لو تقدر تعدّل في Keycloak) |
| **B. Polling Admin Events** | الـ Console يقرا `GET /admin/realms/{realm}/admin-events` كل دقيقة بـ service account (`view-events` و `view-users`) | **البديل** لو مش عايز تعدّل Keycloak |
| **C. Reconciliation** (الطبقة 5) | | **إلزامي في كل الأحوال** كشبكة أمان |

**إعداد الـ service account بتاع الـ Console (للطريقة B و C):**
1. Client اسمه `livekit-console-admin` في نفس الـ realm: `serviceAccountsEnabled: true`، و `publicClient: false`، ومن غير standard flow.
2. للـ service account user الـ roles دي من client الـ `realm-management`: `view-users` و `view-events`. ولازم `adminEventsEnabled` و `adminEventsDetailsEnabled` يكونوا شغّالين في الـ realm.
3. **الـ client scope `kc-admin-api` لازم يتضاف كـ default client scope للـ client.** من Keycloak 26.8 الـ Admin API بيرفض أي توكن من غيره بـ `401` (في الـ log: `Expected audience not available in the token`)، حتى لو الـ roles موجودة في التوكن.
4. `KEYCLOAK_ADMIN_URL` و `KEYCLOAK_REALM` و `KEYCLOAK_ADMIN_CLIENT_ID` و `KEYCLOAK_ADMIN_CLIENT_SECRET` في الـ jobs (الـ secret من Secret بالمرجع في الـ Helm).

لو أي حاجة من دي ناقصة، الـ jobs بتعمل self-check وقت التشغيل وبتكتب error واضح، وشاشة Platform بتعرض "الـ deprovisioning بيفشل" أو "واقف" (مفيش poll ناجح من 5 دقايق)، عشان المستخدمين اللي اتشالوا مش يفضلوا في الـ rooms من غير ما حد ياخد باله.

> **القرار:** Phase 1 = **B + C** (مش محتاجين نعدّل في Keycloak). Phase 3 = A اختياري لو التأخير مش مقبول.

### 5.4 الشرط الأساسي
> **الـ participant identity لأي موظف = `sub` بتاعه في Keycloak.** مش email ولا username. لأن الـ `sub` ثابت ومش بيتكرر.

- الـ Console بيطبّق ده على أي token هو بيصدره.
- **التطبيقات التانية** عندكم لازم تلتزم بنفس القاعدة عشان الطرد يشتغل عليها. لو تطبيق بيستخدم identity تاني، لازم يحط الـ `sub` في الـ participant attributes (`kc_sub`)، والـ Console بيدور على الاتنين.

### 5.5 الـ Audit
كل عملية deprovision بتتسجل: مين اتشال، وإمتى، والمصدر (event أو reconcile)، واتطرد من أنهي rooms، والـ sessions اللي اتقفلت.

## 6. Bearer tokens (MCP و Service accounts)
- الـ Console بيتأكد من JWT صادر من Keycloak بالـ JWKS (cache 10 دقايق): `iss`، و `aud` لازم يحتوي `livekit-console-api`، و `exp`، و `nbf`.
- نفس منطق الـ roles والـ groups بالظبط.
- **مفيش sessions** للـ Bearer: كل request مستقل.
- الـ deprovisioning: الـ access token عمره 5 دقايق، وبعدها الـ refresh يفشل في الـ MCP client.

## 7. Project-scope
- كل route تحت `/api/v1/projects/{projectSlug}/...` بيعدي على middleware بيتأكد إن المستخدم عضو في الـ group `/projects/{projectSlug}` (أو `platform-admin`)، **وإلا `404`**.
- الـ actor object اللي بينزل للـ Service Layer:
```ts
type Actor = {
  sub: string; name: string; email?: string;
  via: 'web' | 'mcp' | 'service';
  clientId: string;              // livekit-console / livekit-console-mcp / svc-x
  roles: Role[];
  permissions: Set<Permission>;
  projects: string[];            // slugs
  isPlatformAdmin: boolean;
  ip: string; requestId: string;
};
```
