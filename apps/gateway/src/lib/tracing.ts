import {
  context, propagation, ROOT_CONTEXT, SpanStatusCode, trace, TraceFlags,
  type Context, type Span, type SpanOptions,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { TraceIdRatioBasedSampler, TracerProvider, type SpanProcessor } from '@opentelemetry/sdk-trace';

/**
 * OpenTelemetry tracing. See ADR-011.
 *
 * Spans are written by hand at the handful of steps that explain a request's
 * latency. Until startTracing() runs, every call here hits the API's no-op
 * implementation, so tracing that is switched off costs nothing.
 *
 * RULE: prompts, completions and upstream error text never go on a span. Traces
 * leave this system for a third-party backend, and the ledger does not.
 */

export function startTracing(opts: {
  processor: SpanProcessor; sampleRatio: number;
}): () => Promise<void> {
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': 'conduit-gateway' }),
    // Ratio-based, NOT parent-based: `traceparent` arrives from callers, and a
    // caller must not be able to decide how many traces we pay to store.
    sampler: new TraceIdRatioBasedSampler(opts.sampleRatio),
    spanProcessors: [opts.processor],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
  return () => provider.shutdown();
}

/** Runs `fn` inside a span that ends when it settles and is marked if it throws. */
export async function withSpan<T>(
  name: string, options: SpanOptions, fn: (span: Span) => Promise<T>,
  parent: Context = context.active(),
): Promise<T> {
  return trace.getTracer('conduit').startActiveSpan(name, options, parent, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      // The error's class only. Its message can carry upstream response text.
      span.setAttribute('error.type', err instanceof Error ? err.name : 'unknown');
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  });
}

/** Continues the caller's trace when it sent a `traceparent` header. */
export function incomingContext(headers: Record<string, unknown>): Context {
  return propagation.extract(ROOT_CONTEXT, headers);
}

/** The active trace id, or null when this request is not being exported. */
export function sampledTraceId(): string | null {
  const ctx = trace.getActiveSpan()?.spanContext();
  return ctx !== undefined && (ctx.traceFlags & TraceFlags.SAMPLED) !== 0 ? ctx.traceId : null;
}
