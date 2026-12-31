import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeCost, lookupPricing } from '../../billing/cost.js';
import { env } from '../../config/env.js';
import { closeDb, db } from '../../db/client.js';
import { createTenant, seedPricing, type Tenant } from '../../test/helpers.js';
import { expireIdempotency, priceUnpricedRequests } from '../maintenance.js';
import { startJobs, type Jobs } from '../worker.js';

let tenant: Tenant;
beforeAll(async () => { tenant = await createTenant('jobs'); });
afterAll(async () => { await closeDb(); });

const hoursAgo = (h: number): Date => new Date(Date.now() - h * 3_600_000);

async function insert(over: Record<string, unknown> = {}): Promise<string> {
  const row = await db.insertInto('requests').values({
    org_id: tenant.orgId, project_id: tenant.projectId, provider: 'mock', model: 'mock-small',
    status: 'SUCCESS', status_code: 200, latency_ms: 1,
    prompt_tokens: 7, completion_tokens: 13, total_tokens: 20, ...over,
  } as never).returning('id').executeTakeFirstOrThrow();
  return row.id;
}
const read = (id: string) => db.selectFrom('requests').selectAll()
  .where('id', '=', id).executeTakeFirstOrThrow();

describe('expireIdempotency', () => {
  it('clears expired keys and bodies, keeps fresh ones, and keeps the ledger row', async () => {
    const body = JSON.stringify({ content: 'private' });
    const cost = { cost_usd: '1.5', cost_known: true };
    const old = await insert({ idempotency_key: randomUUID(), response_body: body, created_at: hoursAgo(25), ...cost });
    const fresh = await insert({ idempotency_key: randomUUID(), response_body: body, created_at: hoursAgo(23), ...cost });

    await expireIdempotency(db, 24);

    expect(await read(old)).toMatchObject({ idempotency_key: null, response_body: null, cost_usd: '1.5000000000' });
    expect((await read(fresh)).response_body).toEqual({ content: 'private' });
  });

  it('releases the key, so it can be used again', async () => {
    const key = randomUUID();
    await insert({ idempotency_key: key, created_at: hoursAgo(48) });
    await expireIdempotency(db, 24);
    await expect(insert({ idempotency_key: key })).resolves.toBeDefined();
  });

  it('works through more rows than one batch', async () => {
    await db.insertInto('requests').values(Array.from({ length: 1_001 }, () => ({
      org_id: tenant.orgId, project_id: tenant.projectId, provider: 'mock', model: 'm',
      status: 'SUCCESS', status_code: 200, latency_ms: 1,
      idempotency_key: randomUUID(), created_at: hoursAgo(30),
    })) as never).execute();
    expect(await expireIdempotency(db, 24)).toBeGreaterThanOrEqual(1_001);
  });
});

describe('priceUnpricedRequests', () => {
  it('prices exactly as the live path would', async () => {
    const model = `late-${randomUUID()}`;
    const id = await insert({ model });
    await seedPricing('mock', model, '0.1234567891', '0.9876543219');

    await priceUnpricedRequests(db);

    const live = computeCost({ promptTokens: 7, completionTokens: 13 }, await lookupPricing(db, 'mock', model));
    expect(await read(id)).toMatchObject({ cost_known: true, cost_usd: live.costUsd });
  });

  it('leaves alone unknown usage, later prices, and costs already recorded', async () => {
    const model = `edge-${randomUUID()}`;
    const noUsage = await insert({ model, prompt_tokens: null, completion_tokens: null, total_tokens: null });
    const beforePrice = await insert({ model, created_at: hoursAgo(5) });
    const recorded = await insert({ model, cost_known: true, cost_usd: '9' });
    await seedPricing('mock', model, '1', '1');

    await priceUnpricedRequests(db);

    expect((await read(noUsage)).cost_known).toBe(false);
    expect((await read(beforePrice)).cost_known).toBe(false);
    expect((await read(recorded)).cost_usd).toBe('9.0000000000');
  });
});

describe('scheduling', () => {
  it('shares one schedule between instances and runs a job through the worker', async () => {
    const opts = {
      db, redisUrl: env.redisUrl, idempotencyRetentionHours: 24, queueName: `test-${randomUUID()}`,
    };
    const instances: Jobs[] = [await startJobs(opts), await startJobs(opts)];
    const { queue } = instances[0]!;
    try {
      const schedulers = await queue.getJobSchedulers();
      expect(schedulers.map((s) => s.key).sort()).toEqual(['expire-idempotency', 'price-unpriced']);

      const id = await insert({ idempotency_key: randomUUID(), created_at: hoursAgo(30) });
      await queue.add('expire-idempotency', {});
      for (let i = 0; i < 100 && (await read(id)).idempotency_key !== null; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect((await read(id)).idempotency_key).toBeNull();
    } finally {
      await instances[1]!.close();
      await queue.obliterate({ force: true });
      await instances[0]!.close();
    }
  });
});
