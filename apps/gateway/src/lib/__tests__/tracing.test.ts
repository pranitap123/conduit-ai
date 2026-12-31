import type { FastifyInstance } from 'fastify';
import { SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { closeDb, db } from '../../db/client.js';
import { MockProvider } from '../../providers/mock.js';
import { ProviderRegistry } from '../../providers/registry.js';
import { createTenant, type Tenant } from '../../test/helpers.js';
import { connectRedis, createRedis } from '../redis.js';
import { startTracing } from '../tracing.js';

const exporter = new InMemorySpanExporter();
const stop = startTracing({ processor: new SimpleSpanProcessor({ exporter }), sampleRatio: 1 });
const redis = createRedis();
let app: FastifyInstance;
let tenant: Tenant;

beforeAll(async () => {
  await connectRedis(redis);
  tenant = await createTenant('tracing');
  app = await buildApp({
    db, redis, registry: new ProviderRegistry([new MockProvider(), new MockProvider('mock-standby')]),
    rateLimitPerMinute: 1000, cacheTtlSeconds: 1, upstreamTimeoutMs: 2_000,
  });
});
beforeEach(() => exporter.reset());
afterAll(async () => {
  await app.close();
  if (redis.status === 'ready') await redis.quit();
  await closeDb();
  await stop();
});

const post = (model: string, headers: Record<string, string> = {}, content = 'hi') => app.inject({
  method: 'POST', url: '/v1/chat/completions',
  headers: { authorization: `Bearer ${tenant.apiKey}`, ...headers },
  payload: { model, messages: [{ role: 'user', content }], temperature: 0.5 },
});
const spans = (): ReadableSpan[] => exporter.getFinishedSpans();
const root = (): ReadableSpan => spans().find((s) => s.name === 'POST /v1/chat/completions')!;

describe('request traces', () => {
  it('emits one tree covering every step, and links the ledger row to it', async () => {
    await post('mock-small');
    const children = spans().filter((s) => s !== root());
    expect(children.map((s) => s.name)).toEqual(
      ['authenticate', 'rate_limit', 'cache.get', 'provider mock', 'ledger.write']);
    for (const s of children) expect(s.parentSpanContext?.spanId).toBe(root().spanContext().spanId);
    expect(root().attributes).toMatchObject({
      'http.response.status_code': 200, 'conduit.org_id': tenant.orgId, 'gen_ai.request.model': 'mock-small',
    });

    const row = await db.selectFrom('requests').select('trace_id')
      .where('org_id', '=', tenant.orgId).executeTakeFirstOrThrow();
    expect(row.trace_id).toBe(root().spanContext().traceId);
  });

  it('continues the trace a caller started', async () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    await post('mock-small', { traceparent: `00-${traceId}-b7ad6b7169203331-00` });
    expect(root().spanContext().traceId).toBe(traceId);
  });

  it('shows a failover as a failed span beside a successful one', async () => {
    await post('mock-fail-primary');
    const attempts = spans().filter((s) => s.name.startsWith('provider '));
    expect(attempts.map((s) => [s.name, s.status.code])).toEqual([
      ['provider mock', SpanStatusCode.ERROR], ['provider mock-standby', SpanStatusCode.UNSET],
    ]);
  });

  it('never exports prompts, keys or upstream error text', async () => {
    await post('mock-small', {}, 'SECRET-PROMPT');
    await post('mock-fail-permanent', {}, 'SECRET-PROMPT');
    const exported = JSON.stringify(spans().map((s) => [s.name, s.attributes, s.events, s.status]));
    expect(exported).not.toContain('SECRET-PROMPT');
    expect(exported).not.toContain(tenant.apiKey);
    expect(exported).not.toContain('mock invalid request');
  });
});
