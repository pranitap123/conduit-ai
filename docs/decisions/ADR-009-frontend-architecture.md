# ADR-009: Dashboard architecture

**Status:** Accepted — 2026-09-02, revised 2026-12-31 for the pipework redesign

## Vite SPA, not Next.js

**Decision.** React + Vite, built to static assets, served by the gateway.

**Why.** Every screen is behind authentication and renders per-user data, so
there is nothing to server-render or statically generate. Next.js would add a
second runtime to deploy, a second place for environment configuration to be
wrong, and a rendering model whose main benefits (SSR, ISR, RSC) this product
cannot use.

**Rejected: Next.js.** Better if the landing page needed SEO at scale or if any
authenticated view needed server rendering for first paint. Neither applies:
the landing page is one route, and the dashboard's first paint is gated on a
session check anyway.

**Rejected: serving the dashboard from a separate static host (Vercel, Pages).**
Faster asset delivery, independent deploys. Rejected because the session lives
in a cookie: same-origin makes it first-party, removes CORS from the picture
entirely, and leaves no origin allowlist to get wrong. One container instead of
two also removes a whole class of "which URL is the API" configuration bugs.

**Cost accepted.** A dashboard-only change requires redeploying the API.

## Polling, not WebSockets

The overview refreshes every 15 seconds with four small indexed queries.

**Rejected: WebSocket or SSE push.** Genuinely nicer, and the right answer if
this were a live tail. Rejected because it adds connection lifecycle, reconnect
and backpressure handling to get a number that nobody reads at sub-15-second
resolution. A cost dashboard is not a trading terminal.

**Revisit when** a live request tail is added — that view has a real argument
for streaming, and the SSE machinery already exists for the proxy path.

## One drawing system, no charting library

The interface is drawn as pipework, because that is what a gateway is. A pipe's
colour says what it carries and means the same thing on every screen: sky for a
provider, pink for a standby, yellow for the cache, red for no answer. The
traffic page draws every request in the window as the pipe it went down, with
width proportional to volume.

**Decision.** Hand-written SVG over a measured container, sharing one elbow
function (`lib/pipes.ts`).

**Rejected: Recharts and three.js,** both of which V1 used. Together they were
about 850 kB of JavaScript before compression, for two bar charts and a
decorative orb. The bars are now ~100 lines, and nothing in Recharts could draw
the flow map.

**The landing page's diagram is a simulation and says so.** It follows the real
failover rules (ADR-010) with a shorter cool-down, and makes no request.

Authenticated pages are still split per route, so a first visit downloads only
the landing page.

## No component framework

No shadcn/ui, no MUI. A component kit would have supplied a lot of surface this
design does not use, and the generic-dashboard look comes precisely from using a
kit's defaults unchanged. Tailwind provides the tokens; `src/components` is the
whole system. Fonts are self-hosted, so no page load reports to a third party.

## Money never becomes a JavaScript number

The API returns cost as a `NUMERIC` string with 10 decimal places (ADR-002).
`formatCost` works on the string and parses only for display, never for a value
that will be summed. Parsing to `number` in the client would reintroduce the
float error the backend exists to avoid.

## Accessibility floor

Scoped table headers; one visible focus ring on every interactive element; the
request detail is a native modal `<dialog>`, so the browser handles focus
trapping, Escape and returning focus; colour never carries meaning alone (every
outcome is stated in words, with a differently shaped mark); drawings carry a
text summary; `prefers-reduced-motion` stops the pipes and all transitions.
