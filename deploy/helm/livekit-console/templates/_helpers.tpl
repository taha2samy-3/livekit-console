{{- define "lkc.name" -}}livekit-console{{- end -}}

{{- define "lkc.labels" -}}
app.kubernetes.io/name: {{ include "lkc.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{- define "lkc.selector" -}}
app.kubernetes.io/name: {{ include "lkc.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "lkc.serverImage" -}}{{ .Values.image.server.repository }}:{{ .Values.image.server.tag | default .Chart.AppVersion }}{{- end -}}
{{- define "lkc.webImage" -}}{{ .Values.image.web.repository }}:{{ .Values.image.web.tag | default .Chart.AppVersion }}{{- end -}}

{{/* Hardened container defaults: non-root, read-only root fs, no capabilities. */}}
{{- define "lkc.containerSecurity" -}}
securityContext:
  runAsNonRoot: true
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: { drop: ["ALL"] }
  seccompProfile: { type: RuntimeDefault }
{{- end -}}

{{/* Environment shared by the api, jobs and migrate roles. */}}
{{- define "lkc.env" -}}
- { name: PUBLIC_URL, value: {{ .Values.publicUrl | quote }} }
- { name: LOG_LEVEL, value: {{ .Values.logLevel | quote }} }
- { name: OIDC_ISSUER, value: {{ .Values.oidc.issuer | quote }} }
- { name: OIDC_CLIENT_ID, value: {{ .Values.oidc.clientId | quote }} }
- { name: OIDC_API_AUDIENCE, value: {{ .Values.oidc.apiAudience | quote }} }
- { name: KEYCLOAK_ADMIN_URL, value: {{ .Values.keycloak.adminUrl | quote }} }
- { name: KEYCLOAK_REALM, value: {{ .Values.keycloak.realm | quote }} }
- { name: KEYCLOAK_ADMIN_CLIENT_ID, value: {{ .Values.keycloak.adminClientId | quote }} }
- { name: CONNECTIONS_BOOTSTRAP, value: /config/connections.yaml }
- { name: SECRETS_DIR, value: /secrets }
- { name: NODE_ENV, value: production }
- { name: MCP_ENABLED, value: {{ .Values.mcp.enabled | quote }} }
- { name: MCP_WRITE_ENABLED, value: {{ .Values.mcp.writeEnabled | quote }} }
- { name: FEATURE_PARTICIPANT_MOVE, value: {{ .Values.features.participantMove | quote }} }
- { name: FEATURE_PARTICIPANT_RPC, value: {{ .Values.features.participantRpc | quote }} }
- { name: ALERTS_EMAIL_FROM, value: {{ .Values.alerts.emailFrom | quote }} }
{{- with .Values.otel.endpoint }}
- { name: OTEL_EXPORTER_OTLP_ENDPOINT, value: {{ . | quote }} }
- { name: OTEL_EXPORTER_OTLP_PROTOCOL, value: http/protobuf }
- { name: OTEL_TRACES_SAMPLER, value: parentbased_traceidratio }
- { name: OTEL_TRACES_SAMPLER_ARG, value: {{ $.Values.otel.samplerArg | quote }} }
- { name: OTEL_RESOURCE_ATTRIBUTES, value: "deployment.environment.name={{ $.Values.otel.environment }}" }
{{- end }}
{{- if .Values.secrets.smtp.name }}
- name: SMTP_URL
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.smtp.name }}, key: {{ .Values.secrets.smtp.key }} } }
{{- end }}
{{- if .Values.secrets.otelPii.name }}
- name: OTEL_PII_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.otelPii.name }}, key: {{ .Values.secrets.otelPii.key }} } }
{{- end }}
{{- if .Values.secrets.keycloakEvents.name }}
- name: KEYCLOAK_EVENTS_SECRET
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.keycloakEvents.name }}, key: {{ .Values.secrets.keycloakEvents.key }} } }
{{- end }}
- name: OIDC_CLIENT_SECRET
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.oidc.name }}, key: {{ .Values.secrets.oidc.key }} } }
- name: SESSION_ENC_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.session.name }}, key: {{ .Values.secrets.session.key }} } }
- name: KEYCLOAK_ADMIN_CLIENT_SECRET
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.keycloakAdmin.name }}, key: {{ .Values.secrets.keycloakAdmin.key }} } }
- name: DATABASE_URL
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.db.name }}, key: DATABASE_URL } }
- name: DATABASE_URL_JOBS
  valueFrom: { secretKeyRef: { name: {{ .Values.secrets.db.name }}, key: DATABASE_URL_JOBS } }
{{- end -}}

{{/* Mounts for the connections file and secret files (LiveKit API, storage, alert webhooks). */}}
{{- define "lkc.volumeMounts" -}}
- { name: connections, mountPath: /config, readOnly: true }
- { name: tmp, mountPath: /tmp }
{{- if or .Values.secrets.livekit .Values.secrets.extra }}
- { name: lk-secrets, mountPath: /secrets, readOnly: true }
{{- end }}
{{- end -}}

{{- define "lkc.volumes" -}}
- name: connections
  configMap: { name: {{ .Release.Name }}-connections }
- name: tmp
  emptyDir: {}
{{- if or .Values.secrets.livekit .Values.secrets.extra }}
- name: lk-secrets
  projected:
    sources:
    {{- range .Values.secrets.livekit }}
    - secret:
        name: {{ .secretName }}
        items: [ { key: {{ .key }}, path: {{ .ref }} } ]
    {{- end }}
    {{- range .Values.secrets.extra }}
    - secret:
        name: {{ .secretName }}
        items: [ { key: {{ .key }}, path: {{ .ref }} } ]
    {{- end }}
{{- end }}
{{- end -}}

{{- define "lkc.postgresEgress" -}}
{{- $pg := .Values.networkPolicy.postgres -}}
{{- if $pg.cidr }}
- to: [ { ipBlock: { cidr: {{ $pg.cidr }} } } ]
  ports: [ { port: {{ $pg.port }} } ]
{{- end }}
{{- if $pg.namespace }}
- to: [ { namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: {{ $pg.namespace }} } } } ]
  ports: [ { port: {{ $pg.port }} } ]
{{- end }}
{{- end -}}

{{/* DNS, Postgres, and the namespaces that hold LiveKit, Keycloak and observability. */}}
{{- define "lkc.egress" -}}
- to: [ { namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: {{ .Values.networkPolicy.dnsNamespace }} } } } ]
  ports: [ { port: 53, protocol: UDP }, { port: 53, protocol: TCP } ]
{{- include "lkc.postgresEgress" . }}
{{- range .Values.networkPolicy.egressNamespaces }}
- to: [ { namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: {{ . }} } } } ]
{{- end }}
{{- end -}}
