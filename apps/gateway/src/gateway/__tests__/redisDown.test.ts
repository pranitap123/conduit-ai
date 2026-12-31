import { Redis } from 'ioredis';
import { afterAll, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { ResponseCache } from '../../cache/responseCache.js';
import { closeDb, db } from '../../db/client.js';
import { ProviderRegistry } from '../../providers/registry.js';
import { createTenant } from '../../test/helpers.js';

// Nothing listens on port 1, so every command fails the way an outage does.
const dead = new Redis('redis://127.0.0.1:1', {
  lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0, retryStrategy: () => null,
});
dead.on('error', () => { /* expected */ });
const app = await buildApp({ db, redis: dead, registry: new ProviderRegistry(['mock']) });

afterAll(async () => {
  await app.close();
  dead.disconnect();
  await closeDb();
});

it('refuses with a retryable 503, on the record, rather than serving unlimited traffic', async () => {
  const t = await createTenant('redis-down');
  const res = await app.inject({
    method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${t.apiKey}` },
    payload: { model: 'mock-small', messages: [{ role: 'user', content: 'hi' }] },
  });
  expect(res.statusCode).toBe(503);
  expect(res.headers['retry-after']).toBeDefined();
  const row = await db.selectFrom('requests').select(['status_code', 'error_code'])
    .where('org_id', '=', t.orgId).executeTakeFirstOrThrow();
  expect(row).toEqual({ status_code: 503, error_code: 'rate_limiter_unavailable' });
});

it('treats a broken cache as a miss, so it can never lose an answer already paid for', async () => {
  const cache = new ResponseCache(dead, 60);
  const scope = { orgId: 'o', projectId: 'p' };
  const request = { model: 'm', messages: [{ role: 'user' as const, content: 'hi' }] };
  await expect(cache.get(scope, request)).resolves.toBeNull();
  await expect(cache.set(scope, request, {} as never)).resolves.toBeUndefined();
});

it('reports ready only when every dependency answers', async () => {
  const res = await app.inject({ url: '/ready' });
  expect(res.statusCode).toBe(503);
  expect(res.json()).toEqual({ status: 'unavailable', checks: { postgres: 'ok', redis: 'failed' } });
  // Liveness must not follow it down, or an outage would restart every instance.
  expect((await app.inject({ url: '/health' })).statusCode).toBe(200);
});
