# ADR-015: A public demo account that nobody can change

**Status:** Accepted — 2026-12-31

## Problem
Someone deciding whether this project is any good will not create an account to
find out. They need to be inside a working dashboard in one click, without being
able to spoil it for the next person.

## Decision
`DEMO_ACCOUNT=true` creates one organization marked `is_demo`.
`POST /api/auth/demo` gives anyone a normal session in it.

**Read-only is a property of the organization, not of the role.**
`requireSession()` refuses every request except GET and HEAD when the session's
organization is the demo. A route added later is covered without its author
knowing that the demo exists. Hidden buttons are a courtesy, not the control.

This includes "sign out everywhere", which would otherwise let one visitor sign
out all the others.

## Traffic
The dashboard opens on the last 24 hours, so an account filled once is empty the
next day. The server tops it up itself, over HTTP, as ADR-008 requires. The API
keys it uses are derived from `AUTH_SECRET`, because only their hashes are stored
and a random key would be lost at every restart. They are never shown.

`DemoProvider` is separate from `MockProvider`: tests need a provider that does as
it is told, a demo needs one that is sometimes slow and sometimes fails.

## Rejected: publishing a login
The earlier seed created an owner with a password printed in the README. Anyone
could have created keys on a deployed copy. That address now belongs to the demo
organization, wherever it was before.

## Cost
About 1,700 small rows a day, deleted after 31 days. The demo endpoint shares the
sign-in limit of ten attempts a minute per address.
