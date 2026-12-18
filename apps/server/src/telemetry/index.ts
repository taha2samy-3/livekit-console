import { metrics, SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import { randomUUID } from 'node:crypto';
import os from 'node:os';

/**
 * Self-telemetry (P1-18, doc/12 §2). Instruments are created against the global OpenTelemetry API,
 * so they are no-ops until `startTelemetry` registers an SDK. Without OTEL_EXPORTER_OTLP_ENDPOINT
 * nothing is exported and nothing changes at runtime.
 *
 * Attributes are low-cardinality and carry no user data: routes, not URLs; no identities.
 */
const meter = metrics.getMeter('livekit-console');
export const tracer = trace.getTracer('livekit-console');

export const instruments = {
  httpDuration: meter.createHistogram('http.server.request.duration', {
    unit: 's',
    description: 'Duration of inbound HTTP requests',
  }),
  lkCalls: meter.createCounter('livekit_console.livekit_api.calls', {
    description: 'Calls to the LiveKit server API',
  }),
  lkDuration: meter.createHistogram('livekit_console.livekit_api.duration', { unit: 's' }),
  webhooksReceived: meter.createCounter('livekit_console.webhooks.received'),
  sseConnections: meter.createUpDownCounter('livekit_console.sse.connections'),
  jobRuns: meter.createCounter('livekit_console.jobs.runs'),
  jobDuration: meter.createHistogram('livekit_console.jobs.duration', { unit: 's' }),
  deprovisionRemoved: meter.createCounter('livekit_console.deprovision.removed_participants'),
};

/** Runs `fn` in a span; records the error and re-throws. */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  });
}

/** For the logger: ties every log line to the active trace. */
export function traceFields(): { trace_id?: string; span_id?: string } {
  const ctx = trace.getActiveSpan()?.spanContext();
  return ctx ? { trace_id: ctx.traceId, span_id: ctx.spanId } : {};
}

export type TelemetryEnv = { NODE_ENV: string; OTEL_EXPORTER_OTLP_ENDPOINT?: string | undefined };

/** Starts the SDK when an OTLP endpoint is configured. Returns a flush-and-stop function. */
export async function startTelemetry(
  env: TelemetryEnv,
  version: string,
  role: string,
): Promise<() => Promise<void>> {
  if (!env.OTEL_EXPORTER_OTLP_ENDPOINT) return async () => {};
  // Loaded only when enabled, so the default path pays no startup cost.
  const [
    { NodeSDK },
    { OTLPTraceExporter },
    { OTLPMetricExporter },
    { PeriodicExportingMetricReader },
  ] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-http'),
    import('@opentelemetry/exporter-metrics-otlp-http'),
    import('@opentelemetry/sdk-metrics'),
  ]);
  const { resourceFromAttributes } = await import('@opentelemetry/resources');
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': process.env['OTEL_SERVICE_NAME'] ?? 'livekit-console',
      'service.version': version,
      'service.namespace': role,
      'deployment.environment.name': env.NODE_ENV,
      'service.instance.id': `${os.hostname()}-${randomUUID().slice(0, 8)}`,
    }),
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter(),
        exportIntervalMillis: 30_000,
      }),
    ],
  });
  sdk.start();
  // An unreachable collector must not hold up pod termination: flush for at most 3 seconds.
  return () =>
    Promise.race([
      sdk.shutdown(),
      new Promise<void>((resolve) => setTimeout(resolve, 3000).unref()),
    ]);
}
