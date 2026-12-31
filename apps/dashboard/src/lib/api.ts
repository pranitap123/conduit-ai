/**
 * All server access goes through this module.
 *
 * `credentials: 'include'` on every call because the session lives in an
 * HttpOnly cookie — JavaScript cannot read or attach it manually, which is the
 * point: an XSS bug cannot exfiltrate it.
 *
 * `VITE_API_URL` lets the built frontend point at a gateway on a different
 * origin (e.g. Vercel frontend + Railway backend). It's empty by default,
 * which reproduces the original same-origin/dev-proxy behaviour exactly —
 * every path below already starts with `/api`, so the base must NOT also
 * add an `/api` prefix or you double it up (`/api/api/...`, a 404 that
 * looks identical to "backend unreachable" from the UI).
 */
const API_BASE: string = import.meta.env.VITE_API_URL ?? '';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
    ...init,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message !== undefined) message = body.error.message;
    } catch { /* non-JSON error body; keep the generic message */ }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

let awake: Promise<void> | null = null;

/**
 * Resolves once the server answers. On a free host it sleeps when nobody is
 * using it and takes about a minute to start, so the public pages call this as
 * they open: by the time a visitor has read one, the server is usually up.
 */
export function wake(): Promise<void> {
  awake ??= untilHealthy(Date.now() + 120_000).catch((e: unknown) => { awake = null; throw e; });
  return awake;
}

async function untilHealthy(deadline: number): Promise<void> {
  for (;;) {
    // While it starts, the host may hold the request, refuse it, or answer with
    // a page of its own. Only our own JSON counts.
    const res = await fetch(`${API_BASE}/health`, { cache: 'no-store' }).catch(() => null);
    const body = await res?.json().catch(() => null) as { status?: string } | null | undefined;
    if (res?.ok === true && body?.status === 'ok') return;
    // Nothing lives at this address, and waiting will not change that.
    if (res?.status === 404) throw new ApiError(404, 'The server isn’t running');
    if (Date.now() > deadline) throw new ApiError(503, 'The server didn’t start in time. Try again shortly.');
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

export interface Me { email: string; org: { id: string; name: string }; role: string; demo: boolean }

export interface Overview {
  requests: number; errors: number; cacheHits: number; totalTokens: number;
  costUsd: string; unpricedRequests: number; p50LatencyMs: number; p95LatencyMs: number;
}

export interface Bucket {
  bucket: string; requests: number; errors: number;
  cacheHits: number; costUsd: string; p95LatencyMs: number;
}

export interface ModelRow {
  provider: string; model: string; requests: number;
  totalTokens: number; costUsd: string; costKnown: boolean; errorRate: number;
}

export interface TrafficRoutes {
  cached: number;
  providers: Array<{ provider: string; served: number; failedOver: number }>;
  stopped: Array<{ status: string; requests: number }>;
}

export interface RequestRow {
  id: string; created_at: string; provider: string; model: string;
  status: string; status_code: number; latency_ms: number; upstream_ms: number | null;
  prompt_tokens: number | null; completion_tokens: number | null; total_tokens: number | null;
  cost_usd: string | null; cost_known: boolean; cache_hit: boolean; streamed: boolean;
  retry_count: number; error_code: string | null; project_name: string | null;
}

export interface RequestAttempt {
  attempt: number; provider: string; status: string; status_code: number;
  duration_ms: number; error_message: string | null;
}

export interface RequestDetail extends RequestRow {
  /** Empty unless the request failed over: one attempt is just the request. */
  attempts: RequestAttempt[]; trace_id: string | null; redacted_count: number;
  error_message: string | null; idempotency_key: string | null;
  api_key_name: string | null; api_key_prefix: string | null;
}

export interface ApiKeyRow {
  id: string; name: string; prefix: string; last4: string; created_at: string;
  revoked_at: string | null; expires_at: string | null; last_used_at: string | null;
  project_name: string;
  /** The last 30 days. */
  usage: { requests: number; costUsd: string; unpriced: number };
}

export const api = {
  me: () => request<Me>('/api/me'),
  login: (email: string, password: string) =>
    request<{ ok: true }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  signup: (email: string, password: string, orgName: string) =>
    request<{ ok: true }>('/api/auth/signup', { method: 'POST', body: JSON.stringify({ email, password, orgName }) }),
  demo: () => request<{ ok: true }>('/api/auth/demo', { method: 'POST' }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  logoutEverywhere: () => request<{ ok: true }>('/api/auth/logout-everywhere', { method: 'POST' }),

  overview: (hours: number) => request<Overview>(`/api/overview?hours=${hours}`),
  timeseries: (hours: number) => request<Bucket[]>(`/api/timeseries?hours=${hours}`),
  models: (hours: number) => request<ModelRow[]>(`/api/models?hours=${hours}`),

  routes: (hours: number) => request<TrafficRoutes>(`/api/routes?hours=${hours}`),

  requests: (params: Record<string, string>) =>
    request<{ data: RequestRow[]; nextCursor: string | null }>(
      `/api/requests?${new URLSearchParams(params).toString()}`),
  request: (id: string) => request<RequestDetail>(`/api/requests/${id}`),

  keys: () => request<ApiKeyRow[]>('/api/keys'),
  createKey: (name: string, expiresInDays?: number) =>
    request<{ plaintext: string }>('/api/keys', { method: 'POST', body: JSON.stringify({ name, expiresInDays }) }),
  revokeKey: (id: string) => request<{ ok: true }>(`/api/keys/${id}/revoke`, { method: 'POST' }),
};