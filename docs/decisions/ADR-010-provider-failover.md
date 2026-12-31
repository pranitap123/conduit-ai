# ADR-010: Provider failover

**Status:** Accepted — 2026-12-31

## Decision
`ENABLED_PROVIDERS` is the failover order. The registry returns every provider
that claims a model, and the gateway makes one pass over them. An attempt that
times out, or fails with an error its adapter marked retryable, moves on to the
next provider. Any other error is final: a malformed request is malformed
everywhere.

## Accounting: one request, one row, every attempt visible
The ledger invariant is unchanged. A request that needed two providers is still
one `requests` row, priced at the provider that answered, with `retry_count`
set. The individual attempts go in `request_attempts`, in the same transaction,
because an upstream call the ledger cannot show is what ADR-006 forbids.

Attempts are stored only when there was more than one. A single-attempt request
is already fully described by its own row, and doubling the writes on the hot
path to say so again buys nothing.

**Known limitation:** a provider that timed out may still have billed for the
tokens it generated. It never told us, so the cost of a failed-over request is
the cost of the attempt that answered. The attempt row is the evidence to check
an invoice against.

## The timeout is per attempt
With one shared deadline, a primary that hangs would use all of it and leave the
standby no time to answer, so failover would not work in the outage where it
matters most. The price is that the worst case is
`UPSTREAM_TIMEOUT_MS × number of providers`.

## Streams fail over until the first chunk, never after
The gateway waits for the first chunk before committing the response. Up to
then the client has seen nothing, so another provider can take over, and if all
of them fail the client gets a real HTTP status. After that, a second provider
would restart the answer mid-sentence, so the stream ends with an error event.

## Failing providers are demoted, not removed
After three consecutive failures for a model, a provider moves to the back of
the order for 30 seconds. Otherwise every request during an outage would wait
out a full timeout first.

*Rejected: a classic circuit breaker that refuses calls while open.* Reordering
gives the same benefit without a new way to fail. If the verdict is wrong, or
every provider is demoted, requests are still attempted.

State is per process, keyed by provider and model, and bounded, since callers
choose model names. Sharing it through Redis would add a dependency to the hot
path in order to agree on something each instance learns in three requests.

## Client disconnects
A disconnect cancels the upstream call, does not fail over, and is recorded as
`CANCELLED` / 499. V1 listened for `close` on the request stream, which Node
emits once the body has been read, so it never cancelled anything. It now
listens on the response.

## Rejected
- *Retrying the same provider first.* It adds latency before trying the thing
  more likely to work. Callers can already retry safely with an
  `Idempotency-Key`.
- *Mapping model names between providers.* Quietly answering with a different
  model is a product decision, not an infrastructure one. The standby must
  accept the same model name; `STANDBY_MODELS` limits what it claims.
