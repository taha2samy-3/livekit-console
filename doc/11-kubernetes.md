# 11 — النشر على Kubernetes

## 1. الصورة في الـ cluster

| Namespace | المكونات | مين بيديره |
|---|---|---|
| `livekit` | livekit-server، و egress، و ingress، و sip، و redis | **موجود عندك** (Helm + GitOps) |
| `livekit-console` | console-web، و console-server (API + MCP)، و console-jobs، و postgres | **المشروع ده** |
| `livekit-agents` | agent workers (لو موجودين) | فريق الـ agents |
| `observability` | Prometheus، و Grafana، و Loki/OTel | موجود أو هيتعمل |
| `identity` | Keycloak | موجود |

## 2. حقائق عن LiveKit على K8s (لازم تتعرف)
> المصدر: docs.livekit.io/transport/self-hosting/kubernetes و ports-firewall (2026-12).

| الموضوع | التفاصيل |
|---|---|
| Helm repo | `https://helm.livekit.io`: charts `livekit-server`، و `egress`، و `ingress`. **مفيش chart لـ SIP** (لازم manifests يدوي) |
| Networking | `hostNetwork`، و **pod واحد لكل node**. Serverless و private clusters مش مدعومين |
| Redis | إجباري لو أكتر من node |
| TLS | الـ signaling ورا Ingress/LB بـ TLS. والـ TURN/TLS محتاج certificate كـ K8s TLS Secret |
| Ports | 7880 TCP (API/WS)، و 7881 TCP (ICE/TCP)، و 50000–60000 UDP (أو 7882 UDP mux)، و 3478 UDP (TURN)، و 5349 أو 443 TLS (TURN/TLS) |
| SIP ports | 5060 UDP/TCP، و 5061 TLS، و RTP 10000–20000 UDP |
| Draining | الـ chart بيحط `terminationGracePeriodSeconds` = **5 ساعات** عشان الـ rooms تخلص. وتغيير الـ ConfigMap **مش بيعمل restart** (لازم يدوي) |
| Prometheus | `prometheus_port: 6789` ← `/metrics` |
| Egress | تقيل على الـ CPU (Chrome)، فيتحط على node pool منفصل وبـ requests صريحة |
| Agents | مفيش Helm chart رسمي. SIGTERM بيعمل drain، و grace ≥ 10 دقايق، و health على `:8081`، والبداية حوالي 4 cores و 8GB لكل 10–25 job |

## 3. اللي محتاجين نعدّله في LiveKit (config فقط، عن طريق GitOps)
```yaml
# values لـ livekit-server
livekit:
  keys:
    <console-api-key>: <from secret>        # key خاص بالـ Console
  webhook:
    api_key: <console-api-key>
    urls:
      - http://livekit-console-server.livekit-console.svc.cluster.local/webhooks/livekit/<connectionId>
  prometheus_port: 6789
```
> **ده التعديل الوحيد في LiveKit**: إضافة key، و webhook URL، و metrics. **مفيش تعديل في الكود.**
> نفس الـ `webhook` block محتاج يتضاف لـ egress و ingress لو كانوا بيبعتوا webhooks منفصلة (يتأكد وقت التنفيذ من الـ config الفعلي بتاعهم).

## 4. الـ Helm chart بتاع الـ Console (`deploy/helm/livekit-console`)

### 4.1 الـ Deployments
| Deployment | Replicas | Resources (بداية) | Probes |
|---|---|---|---|
| `console-web` (nginx static) | 2 | 50m / 64Mi | `/` |
| `console-server` (`ROLE=api`) | 2–6 (HPA على CPU 70%) | 200m / 256Mi → 1 CPU / 512Mi | `/healthz`، و `/readyz` |
| `console-jobs` (`ROLE=jobs`) | 1 (pg-boss بيضمن مفيش تكرار حتى لو 2) | 100m / 256Mi | `/healthz` |

- **نفس الـ image** للـ server والـ jobs، والفرق في `ROLE` بس.
- `console-server`: PodDisruptionBudget (minAvailable 1)، و `terminationGracePeriodSeconds: 30` (الـ SSE بيتقفل والـ client بيعمل reconnect).
- **Migrations:** Helm pre-install/pre-upgrade **Job** بيشغّل `migrate`، والـ server مبيعملش migrate لوحده.

### 4.2 الـ Ingress
- `console.example.com`: `/` ← console-web، و `/api`، و `/auth`، و `/mcp`، و `/.well-known` ← console-server.
- **SSE:** `proxy-buffering: off`، و `proxy-read-timeout: 3600` (nginx annotations).
- `/webhooks/*` و `/internal/*` و `/metrics` **مش متاحين** من الـ Ingress (LiveKit بيكلم الـ Service جوه الـ cluster).

### 4.3 الـ Secrets (External Secrets Operator أو Vault، **مش في Git**)
| Secret | المحتوى |
|---|---|
| `console-oidc` | `OIDC_CLIENT_SECRET` |
| `console-session` | `SESSION_ENC_KEY` (32 bytes)، و `CSRF_SECRET` |
| `console-db` | `DATABASE_URL` (app role)، و `DATABASE_URL_JOBS` (bypass RLS role)، و `DATABASE_URL_MIGRATE` |
| `console-lk-<connection>` | `LK_API_SECRET` لكل connection، ومتسمّي بـ `api_secret_ref` |
| `console-storage-<target>` | S3 credentials (أو IRSA/Workload Identity) |
| `console-keycloak-admin` | service account للـ deprovision polling |

### 4.4 الـ Config (env)
```
PUBLIC_URL=https://console.example.com
OIDC_ISSUER=https://sso.example.com/realms/company
OIDC_CLIENT_ID=livekit-console
OIDC_API_AUDIENCE=livekit-console-api
KEYCLOAK_ADMIN_URL=…   KEYCLOAK_REALM=company
PROMETHEUS_URL=http://prometheus.observability.svc:9090
CONNECTIONS_BOOTSTRAP=/config/connections.yaml   # أول تشغيل
LOG_LEVEL=info
MCP_ENABLED=true  MCP_WRITE_ENABLED=false
# OpenTelemetry (self-telemetry، متغيرات OTel القياسية)
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector.observability.svc:4318
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_SERVICE_NAME=livekit-console
OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=prod
OTEL_TRACES_SAMPLER=parentbased_traceidratio  OTEL_TRACES_SAMPLER_ARG=0.1
# الـ OTel Export لبيانات LiveKit بيتظبط من Platform ← Telemetry (مش env)
```

### 4.5 NetworkPolicies
| من | إلى | مسموح |
|---|---|---|
| Ingress controller | console-web، و console-server | ✓ |
| namespace `livekit` | console-server:8080 `/webhooks` | ✓ |
| console-server و jobs | livekit-server:7880، و egress، و ingress، و sip (APIs) | ✓ |
| console-server و jobs | Keycloak، و Postgres، و Prometheus، و S3 | ✓ |
| أي حاجة تانية | console | ✕ |

### 4.6 Postgres
- **Managed** لو متاح. غير كده **CloudNativePG** operator (3 instances، و backups لـ S3، و PITR).
- **3 DB roles:** `console_app` (RLS)، و `console_jobs` (BYPASSRLS)، و `console_migrate` (DDL).
- **Restore test** شهري.

## 5. SIP (مفيش chart رسمي)
- Deployment بـ `hostNetwork` (أو LoadBalancer بـ UDP) على nodes ليها **IP ثابت** معروف للـ SIP provider.
- Config: `redis`، و `api_key/secret`، و `ws_url`، و ports (5060، و RTP range).
- الـ Console **مش بيعمل** الـ deployment ده. ده موثّق هنا عشان الـ Telephony في Phase 2 يعتمد عليه.

## 6. GitOps
- الـ chart + values لكل environment (`values-staging.yaml`، و `values-prod.yaml`) في Git، و ArgoCD/Flux بيطبّق.
- **الـ Console عمره ما يعدّل K8s resources** (معندوش ServiceAccount بصلاحيات على الـ API server غير الافتراضي).
- **Image:** multi-stage، و distroless/alpine، و non-root، و read-only root FS، و SBOM، و scanning (Trivy) في الـ CI.

## 7. Environments
| Env | الغرض |
|---|---|
| `dev` | docker compose محلي: livekit-server (dev mode)، و Keycloak (realm import)، و Postgres، و MinIO |
| `staging` | cluster حقيقي، و LiveKit staging، و Keycloak realm للاختبار |
| `prod` | |

**`docker compose` المحلي جزء من Phase 1** (المطوّر أو الـ AI يشغّل كل حاجة بأمر واحد).
