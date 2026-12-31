# ADR-008: Synthetic traffic drives the real gateway

**Status:** Accepted — 2026-09-02

## Problem
A deployed dashboard with no traffic is an empty dashboard, and an empty
dashboard demonstrates nothing. This is the single largest presentation risk for
a developer-tool portfolio project.

## Decision
`src/demo/traffic.ts` sends real HTTP requests to the running gateway with a
real API key. Those requests pass through authentication, rate limiting,
caching, the provider and the ledger like any other traffic.

**It does not insert rows into `requests`.** Every number on the dashboard was
produced by the code being demonstrated. A cache hit on the dashboard is a hit
the cache actually served. A `RATE_LIMITED` row exists because the limiter
actually refused a request.

## Rejected: seeding the database directly
Faster and simpler. Rejected because it makes the dashboard a lie: the numbers
would prove the seed script works, not the gateway. A reviewer who checks would
find the ledger populated by something other than the request path, and every
other claim in the repo becomes suspect.

## Rejected: hardcoded numbers in the frontend
Same objection, worse.

## What is genuinely synthetic, and labelled as such
Replaced by the demo account: see ADR-015. The rule above still holds. The
provider, its replies, its prices and its failures are invented, and every one of
their names starts with `demo`.

One thing about the ledger is adjusted. The first batch is sent in under a
minute, which would draw a single bar, so its rows are then spread over the
previous day. What each request was, how long it took and what it cost are left
as they were recorded. Only the demo organization can be touched.
