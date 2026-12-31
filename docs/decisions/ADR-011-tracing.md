# ADR-011: OpenTelemetry tracing

**Status:** Accepted — 2026-12-31

## Decision
Hand-written spans at the steps that explain a request's latency, exported over
OTLP/HTTP. Tracing is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

```
POST /v1/chat/completions
├─ authenticate
├─ rate_limit
├─ cache.get
├─ provider mock            ERROR
├─ provider mock-standby
└─ ledger.write
```

For a stream, a provider span ends at the first chunk, so it measures time to
first token. The root span covers the whole stream.

*Rejected: auto-instrumentation.* It patches modules at load time, which under
ESM needs a loader flag on every entrypoint, and it emits a span per SQL
statement. Six deliberate spans answer "where did the time go" better.

## Nothing sensitive leaves in a span
Traces go to a third-party backend; the ledger does not. Spans never carry
prompts, completions, API keys, or upstream error messages, which can contain
the provider account's identifiers. A failed span records the error's class
only. A test asserts this.

## Callers can join a trace but not force one
An incoming `traceparent` is honoured, so a request can be followed from the
caller's service into this one. Its sampled flag is ignored: sampling follows
`TRACE_SAMPLE_RATIO` alone, or any caller could decide how many traces we pay to
store. We do not send `traceparent` on to model providers.

## Linking
`requests.trace_id` is set when the trace was sampled, and the trace inspector
shows it. It stays NULL otherwise, so it never points at a trace that was not
kept.
