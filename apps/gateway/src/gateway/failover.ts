import { performance } from 'node:perf_hooks';
import { SpanKind } from '@opentelemetry/api';
import type { RequestStatus } from '../db/types.js';
import { withSpan } from '../lib/tracing.js';
import { ProviderError, type LLMProvider } from '../providers/types.js';
import type { AttemptRecord } from './usage.js';

/**
 * Provider failover. See ADR-010.
 *
 * One pass over the candidates, in order. An attempt that times out or fails
 * with an error its adapter marked retryable moves on to the next provider;
 * anything else is final, because a malformed request is malformed everywhere.
 */

const FAILURE_THRESHOLD = 3;
const COOLDOWN_MS = 30_000;
const MAX_TRACKED = 1_000;

/**
 * Remembers which provider/model pairs are failing, so an outage costs a few
 * slow requests rather than a full timeout on every one.
 *
 * It only REORDERS candidates and never removes one. A wrong verdict therefore
 * costs at most a worse order; it can never refuse a request that would have
 * worked. Per-process and disposable, so instances need not agree.
 */
export class ProviderHealth {
  private readonly failures = new Map<string, { count: number; lastAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  order(candidates: LLMProvider[], model: string): LLMProvider[] {
    const down = (p: LLMProvider): boolean => {
      const f = this.failures.get(healthKey(p.name, model));
      return f !== undefined && f.count >= FAILURE_THRESHOLD && this.now() - f.lastAt < COOLDOWN_MS;
    };
    return [...candidates.filter((p) => !down(p)), ...candidates.filter(down)];
  }

  succeeded(provider: string, model: string): void {
    this.failures.delete(healthKey(provider, model));
  }

  failed(provider: string, model: string): void {
    const key = healthKey(provider, model);
    const count = (this.failures.get(key)?.count ?? 0) + 1;
    this.failures.delete(key); // re-insert, so eviction drops the stalest entry
    this.failures.set(key, { count, lastAt: this.now() });
    // Model names come from callers, so the map must be bounded.
    if (this.failures.size > MAX_TRACKED) {
      this.failures.delete(this.failures.keys().next().value!);
    }
  }
}

const healthKey = (provider: string, model: string): string => JSON.stringify([provider, model]);

/** One upstream call: its deadline, its cancellation, and how it ended. */
export class Attempt {
  private readonly controller = new AbortController();
  private readonly startedAt = performance.now();
  private readonly timer: NodeJS.Timeout;
  private readonly onClientGone = (): void => this.controller.abort();
  private timedOut = false;

  constructor(
    readonly provider: LLMProvider,
    private readonly model: string,
    private readonly health: ProviderHealth,
    private readonly clientGone: AbortSignal,
    timeoutMs: number,
  ) {
    this.timer = setTimeout(() => { this.timedOut = true; this.controller.abort(); }, timeoutMs);
    clientGone.addEventListener('abort', this.onClientGone, { once: true });
    if (clientGone.aborted) this.controller.abort();
  }

  get signal(): AbortSignal { return this.controller.signal; }

  succeed(): AttemptRecord {
    this.health.succeeded(this.provider.name, this.model);
    return this.close('SUCCESS', 200, null);
  }

  fail(err: unknown): { record: AttemptRecord; canFailOver: boolean } {
    const message = err instanceof Error ? err.message : 'unknown';
    // Nobody is waiting for an answer, and the provider did nothing wrong.
    if (this.clientGone.aborted) {
      return { record: this.close('CANCELLED', 499, message), canFailOver: false };
    }
    const canFailOver = this.timedOut || (err instanceof ProviderError && err.retryable);
    if (canFailOver) this.health.failed(this.provider.name, this.model);
    if (this.timedOut) return { record: this.close('TIMEOUT', 504, message), canFailOver };

    const upstreamStatus = err instanceof ProviderError ? err.statusCode : undefined;
    const status: RequestStatus =
      upstreamStatus !== undefined && upstreamStatus < 500 ? 'CLIENT_ERROR' : 'UPSTREAM_ERROR';
    return { record: this.close(status, upstreamStatus ?? 502, message), canFailOver };
  }

  private close(status: RequestStatus, statusCode: number, errorMessage: string | null): AttemptRecord {
    clearTimeout(this.timer);
    this.clientGone.removeEventListener('abort', this.onClientGone);
    return {
      provider: this.provider.name, status, statusCode, errorMessage,
      durationMs: Math.round(performance.now() - this.startedAt),
    };
  }
}

export type FailoverResult<T> =
  /** `attempt` is still open: the caller must call succeed() or fail() on it. */
  | { ok: true; value: T; attempt: Attempt; previous: AttemptRecord[] }
  | { ok: false; error: unknown; attempts: AttemptRecord[] };

export async function callWithFailover<T>(opts: {
  candidates: LLMProvider[];
  model: string;
  health: ProviderHealth;
  clientGone: AbortSignal;
  /** Per attempt, not total: a hung primary must not consume the standby's time. */
  timeoutMs: number;
  call: (provider: LLMProvider, signal: AbortSignal) => Promise<T>;
}): Promise<FailoverResult<T>> {
  const attempts: AttemptRecord[] = [];
  let error: unknown = new Error('no provider candidates');

  for (const provider of opts.health.order(opts.candidates, opts.model)) {
    const attempt = new Attempt(provider, opts.model, opts.health, opts.clientGone, opts.timeoutMs);
    try {
      const value = await withSpan(`provider ${provider.name}`, {
        kind: SpanKind.CLIENT,
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': provider.name,
          'gen_ai.request.model': opts.model,
          'conduit.attempt': attempts.length + 1,
        },
      }, () => opts.call(provider, attempt.signal));
      return { ok: true, value, attempt, previous: attempts };
    } catch (err) {
      const { record, canFailOver } = attempt.fail(err);
      attempts.push(record);
      error = err;
      if (!canFailOver) break;
    }
  }
  return { ok: false, error, attempts };
}
