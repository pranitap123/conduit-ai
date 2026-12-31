import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BatchSpanProcessor, type SpanProcessor } from '@opentelemetry/sdk-trace';

/** Batches spans to an OTLP/HTTP collector. Export failures never reach a request. */
export function otlpProcessor(endpoint: string): SpanProcessor {
  // OTEL_EXPORTER_OTLP_HEADERS, for backend credentials, is read by the
  // exporter itself, so the secret never passes through our config object.
  return new BatchSpanProcessor({
    exporter: new OTLPTraceExporter({ url: `${endpoint.replace(/\/+$/, '')}/v1/traces` }),
  });
}
