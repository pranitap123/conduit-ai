# ADR-013: Row-level security

**Status:** Accepted — 2026-12-31

ADR-007 made tenant isolation a required `orgId` parameter and named Postgres
row-level security as the right next step. This adds it as a second, independent
layer: a query that forgets its tenant filter now returns nothing extra.

## A separate role, not FORCE ROW LEVEL SECURITY
Dashboard queries run inside `withTenant(db, orgId, fn)`, a transaction that
switches to the role `conduit_tenant` and sets `app.org_id`. Policies compare
each row with that setting.

*Rejected: `FORCE ROW LEVEL SECURITY` on the application's own user.* It has no
effect on a superuser, and the local, CI and several managed setups connect as
one. The policies would exist and do nothing. Superusers are bound by them once
they switch to an ordinary role.

The role can only do what the dashboard does. It cannot read `users` or
`api_keys.key_hash` at all.

## The risk ADR-007 deferred this for
The fear was a session variable left behind on a pooled connection. Both
settings are transaction-local, so Postgres restores them on commit and on
rollback; no application code has to. A test checks the same connection before
and after both. An unset org matches no rows, so the failure is an empty page.

## What is not covered
- **The gateway's own writes.** The ledger insert takes its org from the
  authenticated key, not from user input. Putting it through a role switch would
  add round trips to every proxied request. The one gateway read that returns
  stored content, idempotent replay, is covered.
- **Authentication and background jobs.** Both work across tenants by nature:
  authentication is how the tenant is found out.

## Cost
Two extra round trips around each dashboard query, and the database user must be
allowed to create a role once. `docs/deployment.md` covers one that is not.
