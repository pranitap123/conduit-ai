# ADR-012: Background jobs on BullMQ

**Status:** Accepted — 2026-12-31

## The jobs

| Job | Every | Does |
|---|---|---|
| `expire-idempotency` | 1 h | Erases idempotency keys and their stored responses after `IDEMPOTENCY_RETENTION_HOURS` |
| `price-unpriced` | 10 min | Prices requests that ran before their model had a price |

The first closes the retention gap `docs/security.md` recorded in V1. Key and
body are erased together: clearing only the body would leave a key that can be
neither replayed nor reused.

The second only turns an unknown cost into a known one. It uses the price in
force when the request ran and never rewrites a recorded cost. To price past
traffic, insert the `model_pricing` row with a past `effective_from`.

## Why a queue and not `setInterval`
Two instances with `setInterval` run every job twice. A BullMQ scheduler is one
Redis entry with a fixed id, so any number of instances share one schedule and
each run is claimed once. Retries with backoff come with it.

## Why the ledger is not written through the queue
It would take a database write off the request path, and lose billing records
whenever Redis lost data. `docs/architecture.md` says a full Redis flush costs
nothing durable. Queueing the ledger would make that false.

That rule shaped the jobs: each finds its own work with a query and carries no
payload, so a lost, repeated or late job is harmless, and the schedules are
recreated on every boot.

## Same process as the gateway
ADR-001 allows a second process "only if measurement justifies it". Two short
batched queries do not. `JOBS_ENABLED=false` turns the worker off on instances
that should only serve traffic, which is also how it would be split out later.

## Cost accepted
- The Redis instance should use the `noeviction` policy. Evicting queue keys
  delays a job until the next boot.
- An idle worker still polls Redis, which counts against per-command pricing.
