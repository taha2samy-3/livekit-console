# 13 — الأمان

## 1. التهديدات والحماية
| # | التهديد | الحماية | يتختبر إزاي |
|---|---|---|---|
| S1 | تسريب الـ LiveKit API secret | على السيرفر بس، من K8s Secret، و key منفصل للـ Console، و rotation موثّق | grep في الـ bundle بتاع الـ frontend في الـ CI |
| S2 | XSS يسرق الـ session | cookie `HttpOnly`، و CSP صارمة (`default-src 'self'`، ومن غير `unsafe-inline` للـ scripts إلا nonce لسكريبت الثيم)، و React escaping، و **ممنوع** `dangerouslySetInnerHTML` (lint) | CSP header test |
| S3 | CSRF | `SameSite=Lax` + `X-CSRF-Token` | test |
| S4 | Open redirect بعد الـ login | `returnTo` لازم يبدأ بـ `/` ومن غير `//` | test |
| S5 | موظف مشي ولسه بيدخل | [02 §5](02-auth-keycloak.md) | E2E deprovision test |
| S6 | تصعيد صلاحيات | permission check في الـ Service Layer، و test لكل endpoint × role | permission matrix test (تلقائي) |
| S7 | تسريب بين projects | project scope + RLS + `404` | cross-project tests |
| S8 | Webhook مزوّر | التحقق من التوقيع، و endpoint داخلي بس | test بتوقيع غلط |
| S9 | تسريب التسجيلات | presigned 5 دقايق، و permission منفصل، و audit لكل URL | |
| S10 | SIP abuse (مكالمات بفلوس) | `sip:call` منفصل، و rate limit، و allowlist لـ country codes (setting) | |
| S11 | Prompt injection عن طريق MCP | [10 §5](10-mcp.md) | |
| S12 | SSRF (storage endpoint، و health URLs، و HTTP tools في الـ flows) | URLs بيحددها admin بس، و منع private ranges إلا في allowlist صريحة | |
| S13 | Secrets في الـ logs أو الـ audit | redaction list (pino)، و audit بيخزن params من غير secrets | test |
| S14 | Tokens في الـ URL | ممنوع. الـ Playground بياخد الـ token في الـ body | |
| S15 | Supply chain | lockfile، و `pnpm audit`، و Renovate، و Trivy، و SBOM، و pinned base images | CI |
| S16 | DoS على الـ SSE | حد للـ connections لكل user (5)، و timeouts | |

## 2. Headers
`Content-Security-Policy`، و `Strict-Transport-Security: max-age=31536000; includeSubDomains`، و `X-Content-Type-Options: nosniff`، و `Referrer-Policy: strict-origin-when-cross-origin`، و `Permissions-Policy: camera=(self), microphone=(self)` (للـ Playground)، و `frame-ancestors 'none'`.

## 3. البيانات الشخصية والامتثال
- **أرقام التليفونات:** masking في الـ UI (`+20 100 ••• 4567`)، والرقم الكامل لـ `sip:write`.
- **التسجيلات والـ transcripts:** retention قصير، و legal hold للـ admin بس.
- **موافقة التسجيل:** الـ Console بيعرض تحذير في الـ Start recording dialog: "اتأكد إن المشاركين عارفين." ولمكالمات الـ SIP يُنصح بـ announcement صوتي (مسؤولية الـ agent أو الـ dispatch).
- **حق الحذف:** admin يقدر يمسح كل بيانات `identity` معين من الـ history (job موثّق في الـ audit).
- **القوانين المحلية لازم تتراجع** مع القانوني عندكم (تسجيل المكالمات، وحماية البيانات).
