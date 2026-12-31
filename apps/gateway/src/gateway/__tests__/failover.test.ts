import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { closeDb, db } from '../../db/client.js';
import { connectRedis, createRedis } from '../../lib/redis.js';
import { ProviderRegistry } from '../../providers/registry.js';
import {
  ProviderError, type CompletionResult, type LLMProvider, type StreamChunk,
} from '../../providers/types.js';
import { createTenant, seedPricing, type Tenant } from '../../test/helpers.js';

/**
 * Two scriptable providers claiming the same model. Every test drives the real
 * route, so what is asserted is what a client sees and what the ledger holds.
 */
type Behaviour = 'ok' | 'retryable' | 'permanent' | 'hang' | 'midstream';

class ScriptedProvider implements LLMProvider {
  behaviour: Behaviour = 'ok';
  calls = 0;
  aborted = 0;
  constructor(readonly name: string) {}
  supports(model: string): boolean { return model.startsWith('fo-'); }

  private async act(signal: AbortSignal): Promise<void> {
    this.calls += 1;
    if (this.behaviour === 'retryable') throw new ProviderError(`${this.name} overloaded`, this.name, true, 503);
    if (this.behaviour === 'permanent') throw new ProviderError(`${this.name} bad request`, this.name, false, 400);
    if (this.behaviour === 'hang') {
      await new Promise<void>((_resolve, reject) => {
        const abort = (): void => {
          this.aborted += 1;
          reject(new ProviderError('aborted', this.name, true));
        };
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      });
    }
  }

  async complete(req: { model: string }, signal: AbortSignal): Promise<CompletionResult> {
    await this.act(signal);
    return {
      content: `from ${this.name}`, model: req.model, finishReason: 'stop',
      usage: { promptTokens: 1000, completionTokens: 1000 },
    };
  }

  async *stream(_req: unknown, signal: AbortSignal): AsyncIterable<StreamChunk> {
    await this.act(signal);
    yield { delta: `from ${this.name}`, done: false };
    if (this.behaviour === 'midstream') throw new ProviderError('died', this.name, true, 502);
    yield { delta: '', done: true, usage: { promptTokens: 1000, completionTokens: 1000 } };
  }
}

const redis = createRedis();
let app: FastifyInstance;
let baseUrl: string;
let tenant: Tenant;
let primary: ScriptedProvider;
let standby: ScriptedProvider;

beforeAll(async () => {
  await connectRedis(redis);
  // Different prices, so costing against the wrong provider is visible.
  await seedPricing('fo-primary', 'fo-model', '1.00', '1.00');
  await seedPricing('fo-standby', 'fo-model', '10.00', '10.00');
});

beforeEach(async () => {
  await app?.close();
  tenant = await createTenant('failover');
  primary = new ScriptedProvider('fo-primary');
  standby = new ScriptedProvider('fo-standby');
  app = await buildApp({
    db, redis, registry: new ProviderRegistry([primary, standby]),
    rateLimitPerMinute: 1000, cacheTtlSeconds: 1, upstreamTimeoutMs: 300,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  if (redis.status === 'ready') await redis.quit();
  await closeDb();
});

const post = (stream = false, signal?: AbortSignal, extra: Record<string, string> = {}): Promise<Response> =>
  fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tenant.apiKey}`, 'content-type': 'application/json', ...extra },
    body: JSON.stringify({
      model: 'fo-model', messages: [{ role: 'user', content: 'hi' }], temperature: 0.5, stream,
    }),
    ...(signal === undefined ? {} : { signal }),
  });

const ledger = () => db.selectFrom('requests').selectAll()
  .where('org_id', '=', tenant.orgId).orderBy('created_at').execute();
const attemptsFor = (requestId: string) => db.selectFrom('request_attempts').selectAll()
  .where('request_id', '=', requestId).orderBy('attempt').execute();

/** The ledger row is written after the socket closes, so wait for it. */
async function eventually<T>(read: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 100; i += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('condition not met within 2s');
}

describe('non-streamed failover', () => {
  it('uses only the first provider while it is healthy, and records no attempts', async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.headers.get('x-conduit-provider')).toBe('fo-primary');
    expect(standby.calls).toBe(0);
    const [row] = await ledger();
    expect(row?.retry_count).toBe(0);
    expect(await attemptsFor(row!.id)).toHaveLength(0);
  });

  it('serves from the standby, in one ledger row priced at the standby', async () => {
    primary.behaviour = 'retryable';
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.headers.get('x-conduit-provider')).toBe('fo-standby');
    expect(((await res.json()) as CompletionResult).content).toBe('from fo-standby');

    const rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: 'fo-standby', status: 'SUCCESS', retry_count: 1 });
    expect(Number(rows[0]!.cost_usd)).toBeCloseTo(0.02, 10); // 2000 tokens at $10/M

    const attempts = await attemptsFor(rows[0]!.id);
    expect(attempts.map((a) => [a.attempt, a.provider, a.status, a.status_code])).toEqual([
      [1, 'fo-primary', 'UPSTREAM_ERROR', 503],
      [2, 'fo-standby', 'SUCCESS', 200],
    ]);
  });

  it('gives the standby its own timeout after the primary hangs', async () => {
    primary.behaviour = 'hang';
    const res = await post();
    expect(res.status).toBe(200);
    const [row] = await ledger();
    const attempts = await attemptsFor(row!.id);
    expect(attempts[0]).toMatchObject({ provider: 'fo-primary', status: 'TIMEOUT' });
    // Upstream time covers every attempt, or the dashboard would report the
    // primary's timeout as Conduit's own overhead.
    expect(row!.upstream_ms).toBeGreaterThanOrEqual(290);
  });

  it('does not fail over on a permanent error', async () => {
    primary.behaviour = 'permanent';
    expect((await post()).status).toBe(400);
    expect(standby.calls).toBe(0);
  });

  it('reports the last error when every provider fails, still in one row', async () => {
    primary.behaviour = 'retryable';
    standby.behaviour = 'retryable';
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('overloaded');
    const rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'UPSTREAM_ERROR', retry_count: 1, cost_known: false });
    expect(await attemptsFor(rows[0]!.id)).toHaveLength(2);
  });
});

describe('streamed failover', () => {
  it('fails over before the first byte', async () => {
    primary.behaviour = 'retryable';
    const res = await post(true);
    const text = await res.text();
    expect(res.headers.get('x-conduit-provider')).toBe('fo-standby');
    expect(text).toContain('from fo-standby');
    expect(text).not.toContain('event: error');
    const row = await eventually(async () => (await ledger())[0]);
    expect(row).toMatchObject({ provider: 'fo-standby', streamed: true, retry_count: 1 });
  });

  it('never fails over once content has been sent', async () => {
    primary.behaviour = 'midstream';
    const text = await (await post(true)).text();
    expect(text).toContain('event: error');
    expect(standby.calls).toBe(0);
    const row = await eventually(async () => (await ledger())[0]);
    expect(row).toMatchObject({ provider: 'fo-primary', status: 'UPSTREAM_ERROR' });
  });

  it('returns a real HTTP status when nothing was streamed', async () => {
    primary.behaviour = 'retryable';
    standby.behaviour = 'retryable';
    const res = await post(true);
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('records a stream whose idempotency key was already used without corrupting it', async () => {
    const key = { 'idempotency-key': `stream-${Math.random()}` };
    await (await post(true, undefined, key)).text();
    const second = await (await post(true, undefined, key)).text();
    expect(second).toContain('[DONE]');
    expect(second).not.toContain('event: error');
  });
});

describe('client disconnect', () => {
  it.each([false, true])('cancels upstream and does not fail over (stream: %s)', async (stream) => {
    primary.behaviour = 'hang';
    const client = new AbortController();
    const pending = post(stream, client.signal).catch(() => null);
    await eventually(async () => (primary.calls === 1 ? true : undefined));
    client.abort();
    await pending;
    const row = await eventually(async () => (await ledger())[0]);
    expect(row).toMatchObject({ status: 'CANCELLED', status_code: 499, retry_count: 0 });
    expect(primary.aborted).toBe(1);
    expect(standby.calls).toBe(0);
  });
});

describe('unhealthy provider demotion', () => {
  it('stops paying for a dead primary after repeated failures', async () => {
    primary.behaviour = 'retryable';
    for (let i = 0; i < 3; i += 1) await post();
    expect(primary.calls).toBe(3);
    const res = await post();
    expect(res.headers.get('x-conduit-provider')).toBe('fo-standby');
    expect(primary.calls).toBe(3); // skipped, not retried
  });

  it('still tries a demoted provider when the healthy one fails', async () => {
    primary.behaviour = 'retryable';
    for (let i = 0; i < 3; i += 1) await post();
    primary.behaviour = 'ok';
    standby.behaviour = 'retryable';
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.headers.get('x-conduit-provider')).toBe('fo-primary');
  });
});
