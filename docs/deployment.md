# Deployment

The application is one container: the Fastify gateway, which also serves the
built dashboard. It needs a Postgres database and a Redis instance.

## Secrets

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Process refuses to start without it |
| `REDIS_URL` | yes | Same |
| `AUTH_SECRET` | **yes in production** | Signs session cookies. See below |
| `CORS_ORIGIN` | no | Unused when the dashboard is served from the same origin |
| `ENABLED_PROVIDERS` | no | Defaults to `mock`. Add `openai` to enable the real adapter. Order is failover order |
| `OPENAI_API_KEY` | only with `openai` enabled | Omitting it skips the provider rather than failing at request time |
| `OPENAI_BASE_URL` | no | Point at Groq, Together, vLLM or any OpenAI-compatible endpoint |
| `STANDBY_API_KEY`, `STANDBY_BASE_URL` | only with `openai-standby` enabled | Both are needed, or the standby is skipped |
| `STANDBY_MODELS` | no | Comma-separated models the standby serves. Blank means all |
| `JOBS_ENABLED` | no | Defaults to `true`. Leave it on for at least one instance |
| `IDEMPOTENCY_RETENTION_HOURS` | no | Defaults to 24. Older keys and stored responses are erased |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no | OTLP/HTTP base URL. Blank turns tracing off |
| `OTEL_EXPORTER_OTLP_HEADERS` | no | Credentials for the tracing backend, as `key=value` |
| `TRACE_SAMPLE_RATIO` | no | 0 to 1, defaults to 1 |
| `PII_REDACTION` | no | `true` removes emails, card numbers and similar from prompts. ADR-014 |

### Failover to a second provider

```bash
ENABLED_PROVIDERS=openai,openai-standby   # order is failover order
```

The standby must accept the same model names as the primary. Its ledger rows use
the provider name `openai-standby`, so it needs its own `model_pricing` rows;
without them its requests are recorded as unpriced. ADR-010.

### AUTH_SECRET

Session cookies are HMAC-signed with this value. Anyone who knows it can forge a
session for any user in any organization — a full authentication bypass with no
runtime symptom, because everything otherwise works normally.

Startup in production therefore fails, with a non-zero exit and before the port
opens, when `AUTH_SECRET` is:

- missing or empty,
- a known placeholder (`change-me-before-deploying`, `changeme`, `secret`,
  the development fallback, and similar — matched case-insensitively),
- shorter than 32 characters,
- built from fewer than 8 distinct characters, which catches a padded
  placeholder that clears the length bar.

Generate one and never reuse it across environments:

```bash
openssl rand -base64 32
```

It is never committed: absent from `fly.toml`, blank in `.env.example`, and
`docker-compose.yml` has no default for it — compose refuses to start the app
profile until it is set. Rotating it signs every user out, which is the intended
behaviour after a suspected leak.

Covered by `src/config/__tests__/env.test.ts` (the rules) and
`startup.test.ts` (the process genuinely refuses to boot).

## Render and Neon, free

`render.yaml` describes the gateway and a Redis-compatible Key Value store on
Render's free plan. Postgres is on Neon, because Render's own free database is
deleted after 30 days. The dashboard is on Vercel, which forwards `/api`, `/v1`
and `/health` to the gateway (`apps/dashboard/vercel.json`).

1. On Neon, create a project in Singapore and copy its connection string with
   **connection pooling off**. The migration lock belongs to a session, and a
   pooler may hand each statement to a different one.
2. On Render, choose **New, Blueprint**, pick this repository, and paste that
   string as `DATABASE_URL` when asked. Everything else is filled in.
3. If the gateway's address is not `https://conduit-pranitap123.onrender.com`,
   put the real one in `vercel.json`.

What the free plan costs in behaviour:

- The gateway sleeps after 15 minutes without traffic and takes about a minute to
  start. The public pages wake it as they open. Jobs and demo traffic stop while
  it sleeps, and catch up when it starts.
- Do not keep it awake with a pinger. Neon allows 100 compute hours a month, and
  a gateway that never sleeps would keep the database awake past that.
- The Key Value store can lose everything at any time. It holds only the cache,
  the rate-limit counters and the job schedule, which is written again at boot.

## Fly.io

```bash
fly launch --no-deploy                 # uses the committed fly.toml
fly postgres create --name conduit-db
fly postgres attach conduit-db        # sets DATABASE_URL
fly redis create                       # sets REDIS_URL
fly secrets set AUTH_SECRET="$(openssl rand -base64 32)"
fly deploy
```

Migrations run at boot, before the server listens, each in its own transaction.
A database lock makes instances that boot together take turns.

### The database user must be able to create a role, once

Row-level security uses a role named `conduit_tenant`, which the first boot
creates. Superusers and users with `CREATEROLE` can. If yours cannot, the boot
stops with `permission denied to create role`; have an administrator run this
first, then boot again:

```sql
CREATE ROLE conduit_tenant NOLOGIN;
GRANT conduit_tenant TO your_app_user;
```

## The demo account

Set `DEMO_ACCOUNT=true` (already set in `fly.toml`). At boot the server creates a
view-only account, opened by **Try the demo**, and sends it sample traffic: 300
requests when its last day is bare, then 12 every ten minutes. There is nothing
to run by hand. Requests older than 31 days are deleted, in that account only.

Leave it unset and the button answers that the demo isn't available.

## Any other host

Anywhere that runs a container works. Render, Railway and a plain VM with
`docker compose --profile app up` all need the same four environment variables
and a reachable Postgres and Redis.

## Not configured

- No CDN. Assets are served by the app with a one-year cache on hashed
  filenames; at this traffic level a CDN would be ceremony.
- No autoscaling. One machine.
- No backups beyond whatever the managed Postgres provides by default.
- **Deployment has not been executed.** This document is the configuration and
  the procedure; the running URL does not exist until someone runs `fly deploy`
  with their own credentials.