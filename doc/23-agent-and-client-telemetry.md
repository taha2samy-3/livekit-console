# 23 — Agent Observability & Client-Side Telemetry (P3-06, P3-10)

This guide covers the two optional telemetry integrations that enrich a room's OpenTelemetry trace
without changing LiveKit itself (R1, [doc/12](12-observability.md)):

1. **P3-06 — Agent Observability:** connect LiveKit Agents (STT, LLM, TTS) spans to the Console's
   exported room trace.
2. **P3-10 — Client-Side Connection Telemetry:** capture pre-join and ICE/network failures from
   browser or mobile apps in the same OTel Collector.

---

## 1. Deterministic Trace ID (shared rule)

The Console computes the OpenTelemetry trace ID for every room session using the first 16 bytes
(32 lowercase hex characters) of SHA-256:

```text
trace_id = sha256("livekit-room:" + room_sid)[0:32 hex]
```

Because both the Console exporter and any agent/client SDK can derive the exact same `trace_id`
from `room.sid`, all spans land in the **same trace** in SigNoz, Grafana Tempo, Jaeger, or any
OTLP backend—no extra lookup service required.

---

## 2. P3-06: LiveKit Agents (Python snippet)

Configure your LiveKit Agents worker to export OTLP to the **same Collector** as the Console, and
attach a deterministic `TraceContext` + `livekit.room.sid` attribute when entering the job context.

```python
import hashlib
import os
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import NonRecordingSpan, SpanContext, TraceFlags


def room_trace_context(room_sid: str) -> trace.Context:
    digest = hashlib.sha256(f"livekit-room:{room_sid}".encode("utf-8")).digest()
    trace_id = int.from_bytes(digest[:16], "big")
    span_id = int.from_bytes(digest[16:24], "big") or 1
    ctx = SpanContext(
        trace_id=trace_id,
        span_id=span_id,
        is_remote=True,
        trace_flags=TraceFlags(TraceFlags.SAMPLED),
    )
    return trace.set_span_in_context(NonRecordingSpan(ctx))


def init_agent_otel(agent_name: str) -> None:
    provider = TracerProvider(
        resource=Resource.create({
            "service.name": f"livekit-agent-{agent_name}",
            "deployment.environment.name": os.getenv("DEPLOYMENT_ENVIRONMENT", "production"),
        })
    )
    provider.add_span_processor(
        BatchSpanProcessor(
            OTLPSpanExporter(endpoint=os.environ["OTEL_EXPORTER_OTLP_ENDPOINT"] + "/v1/traces")
        )
    )
    trace.set_tracer_provider(provider)
```

Inside your entrypoint:

```python
async def entrypoint(ctx):
    await ctx.connect()
    room_sid = await ctx.room.sid
    parent_ctx = room_trace_context(room_sid)
    tracer = trace.get_tracer("livekit-agent")
    with tracer.start_as_current_span(
        "agent.session",
        context=parent_ctx,
        attributes={
            "livekit.room.sid": room_sid,
            "livekit.room.name": ctx.room.name,
            "livekit.agent.name": os.getenv("AGENT_NAME", "default"),
        },
    ):
        # Run your AgentSession (STT / LLM / TTS spans inherit parent_ctx)
        ...
```

> Use the same `OTEL_EXPORTER_OTLP_ENDPOINT` Collector as the Console
> ([`deploy/otel/collector-example.yaml`](../deploy/otel/collector-example.yaml)).

---

## 3. P3-10: Client-Side Connection Telemetry (Web / Mobile)

LiveKit OSS webhooks only fire once the server sees a participant. **Pre-join failures** (ICE
failed, UDP blocked, DNS/TLS error, revoked token) never reach the server webhooks.

To observe them alongside room sessions, emit lightweight OTLP logs or spans from your client app
to your public telemetry ingest endpoint (forwarded to the same OTel Collector) with these
attributes:

| Attribute | Required | Example |
|---|---|---|
| `livekit.room.sid` | When known | `RM_abc123` |
| `livekit.room.name` | Yes | `support--ticket-4821` |
| `livekit.participant.identity` | Follow project PII policy | `user_...` or HMAC |
| `client.event` | Yes | `connect.failed`, `ice.disconnected`, `reconnecting`, `reconnected` |
| `client.error` | On failure | `ICE connection failed` |
| `client.connection_state` | Optional | `reconnecting` |
| `client.sdk` / `client.os` / `client.browser` | Optional | `livekit-client/2.26` |

Minimal TypeScript example using `livekit-client`:

```ts
import { Room, RoomEvent } from 'livekit-client';

function emitClientTelemetry(event: string, attrs: Record<string, string>) {
  // Send via navigator.sendBeacon / fetch to your app's backend proxy (never expose Collector secrets).
  void fetch('/telemetry/livekit-client', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event, at: new Date().toISOString(), attrs }),
    keepalive: true,
  }).catch(() => {});
}

export function attachConnectionTelemetry(room: Room, identity: string) {
  const base = async () => ({
    'livekit.room.name': room.name,
    'livekit.room.sid': await room.getSid().catch(() => ''),
    'livekit.participant.identity': identity,
  });

  room.on(RoomEvent.Reconnecting, () =>
    void base().then((a) => emitClientTelemetry('reconnecting', a)),
  );
  room.on(RoomEvent.Reconnected, () =>
    void base().then((a) => emitClientTelemetry('reconnected', a)),
  );
  room.on(RoomEvent.Disconnected, (reason) =>
    void base().then((a) =>
      emitClientTelemetry('disconnected', { ...a, 'livekit.disconnect_reason': String(reason ?? '') }),
    ),
  );
}
```

### Viewing in the Console & OTel Backend

- From **Sessions → Session detail**, click **Open Event Log** to inspect the correlated room and
  participant wide events.
- When `traceLinkTemplate` is configured in **Platform → Telemetry**, every wide event with a
  `trace_id` provides an **Open trace** link that shows Console spans, agent spans (P3-06), and
  client events (P3-10) in one place.
