import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { hashPassword } from '../../auth/passwords.js';
import { closeDb, db } from '../../db/client.js';
import { connectRedis, createRedis } from '../../lib/redis.js';
import { DemoProvider } from '../../providers/demo.js';
import { OpenAIProvider } from '../../providers/openai.js';
import { ProviderRegistry } from '../../providers/registry.js';
import { createTenant } from '../../test/helpers.js';
import { DEMO_EMAIL, ensureDemoAccount, type DemoAccount } from '../account.js';
import { spreadOverLastDay } from '../run.js';
import { generateTraffic } from '../traffic.js';

const SECRET = 'test-secret-not-a-real-one';
const redis = createRedis();
let app: FastifyInstance;
let account: DemoAccount;
let cookie: string;

const build = (demoAccount: boolean): Promise<FastifyInstance> => buildApp({
  db, redis, authSecret: SECRET, trustProxy: true, rateLimitPerMinute: 1000, demoAccount,
  registry: new ProviderRegistry([new DemoProvider('demo-cloud', 0, () => 0.1)]),
});
const enter = (on: FastifyInstance, ip: string) =>
  on.inject({ method: 'POST', url: '/api/auth/demo', headers: { 'x-forwarded-for': ip } });

beforeAll(async () => {
  await connectRedis(redis);
  account = await ensureDemoAccount(db, SECRET);
  app = await build(true);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const res = await enter(app, '10.9.8.7');
  expect(res.statusCode).toBe(200);
  cookie = (res.headers['set-cookie'] as string).split(';')[0]!;
});

afterAll(async () => {
  await app.close();
  if (redis.status === 'ready') await redis.quit();
  await closeDb();
});

const get = async (url: string) => (await app.inject({ url, headers: { cookie } })).json();
const keyRows = async () => await get('/api/keys') as Array<{
  id: string; name: string; revoked_at: string | null;
  usage: { requests: number; costUsd: string; unpriced: number };
}>;

describe('the demo account', () => {
  it('says that it is a demo', async () => {
    const me = await get('/api/me');
    expect(me).toMatchObject({ demo: true, org: { id: account.orgId } });
    expect(me.org.name).toContain('demo');
  });

  it('refuses every change, even to an owner', async () => {
    const key = (await keyRows()).find((k) => k.revoked_at === null)!;
    const attempt = async (): Promise<void> => {
      for (const [url, payload] of [
        ['/api/keys', { name: 'mine' }], [`/api/keys/${key.id}/revoke`, {}], ['/api/auth/logout-everywhere', {}],
      ] as const) {
        const res = await app.inject({ method: 'POST', url, headers: { cookie }, payload });
        expect(res.statusCode, url).toBe(403);
        expect(res.body).toContain('view-only');
      }
    };
    const before = await keyRows();
    await attempt();
    const setRole = (role: 'OWNER' | 'MEMBER') =>
      db.updateTable('memberships').set({ role }).where('org_id', '=', account.orgId).execute();
    await setRole('OWNER');
    try { await attempt(); } finally { await setRole('MEMBER'); }
    expect((await keyRows()).map((k) => [k.id, k.revoked_at])).toEqual(before.map((k) => [k.id, k.revoked_at]));
    expect((await app.inject({ url: '/api/me', headers: { cookie } })).statusCode).toBe(200);
  });

  it('sets itself up once, with the same keys every time', async () => {
    const before = (await keyRows()).map((k) => k.id);
    const again = await Promise.all([ensureDemoAccount(db, SECRET), ensureDemoAccount(db, SECRET)]);
    for (const a of again) expect(a).toEqual(account);
    expect((await keyRows()).map((k) => k.id)).toEqual(before);
  });

  it('takes the demo address away from an account that had it', async () => {
    const other = await createTenant('squatter');
    const user = await db.selectFrom('users').select('id').where('email', '=', DEMO_EMAIL).executeTakeFirstOrThrow();
    await db.updateTable('users').set({ password_hash: await hashPassword('known-to-them') }).where('id', '=', user.id).execute();
    await db.updateTable('memberships').set({ org_id: other.orgId, role: 'OWNER' }).where('user_id', '=', user.id).execute();
    await ensureDemoAccount(db, SECRET);
    expect(await db.selectFrom('memberships').select(['org_id', 'role']).where('user_id', '=', user.id).execute())
      .toEqual([{ org_id: account.orgId, role: 'MEMBER' }]);
  });

  it('is closed unless it is switched on', async () => {
    const off = await build(false);
    expect((await enter(off, '10.9.8.6')).statusCode).toBe(404);
    await off.close();
  });
});

describe('demo traffic', () => {
  it('goes through the gateway and is counted against the key that sent it', async () => {
    const total = async () => (await keyRows()).reduce((n, k) => n + k.usage.requests, 0);
    const before = await total();
    const { port } = app.server.address() as { port: number };
    const since = new Date(Date.now() - 1_000);
    const sent = await generateTraffic({
      baseUrl: `http://127.0.0.1:${port}`, keys: account.keys, count: 40, concurrency: 20, delayMs: 0,
    });
    expect(sent.byStatus).toEqual({ 200: 40 });
    await expect.poll(total).toBe(before + 40);

    const rows = await keyRows();
    expect(Number(rows.find((k) => k.name === 'Checkout service')!.usage.costUsd)).toBeGreaterThan(0);
    expect(rows.find((k) => k.name === 'Old mobile app')!.usage).toEqual({ requests: 0, costUsd: '0', unpriced: 0 });

    // Spreading moves the demo's rows and nobody else's.
    const other = await createTenant('bystander');
    const row = await db.insertInto('requests').values({
      org_id: other.orgId, project_id: other.projectId, provider: 'mock', model: 'm',
      status: 'SUCCESS', status_code: 200, latency_ms: 1,
    }).returning(['id', 'created_at']).executeTakeFirstOrThrow();
    await spreadOverLastDay(db, account.orgId, since);
    await spreadOverLastDay(db, other.orgId, since);
    expect((await db.selectFrom('requests').select('created_at').where('id', '=', row.id).executeTakeFirstOrThrow()).created_at)
      .toEqual(row.created_at);
    expect(await total()).toBe(before + 40);
  });

  it('is never sent to a real provider', () => {
    expect(new OpenAIProvider({ apiKey: 'x' }).supports('demo-chat-pro')).toBe(false);
  });
});

describe('the demo provider', () => {
  const ask = (roll: number, overloaded = 0.1) => new DemoProvider('demo-cloud', overloaded, () => roll)
    .complete({ model: 'demo-chat-mini', messages: [{ role: 'user', content: 'hello' }] }, AbortSignal.timeout(5_000));

  it('fails some requests in a way that can fail over, and a few in a way that cannot', async () => {
    await expect(ask(0.05)).rejects.toMatchObject({ retryable: true, statusCode: 503 });
    await expect(ask(0.995)).rejects.toMatchObject({ retryable: false, statusCode: 400 });
    expect((await ask(0.5)).usage!.completionTokens).toBeGreaterThan(10);
  });

  it('stops when the caller hangs up', async () => {
    const provider = new DemoProvider('demo-cloud', 0);
    await expect(provider.complete({ model: 'demo-chat-pro', messages: [] }, AbortSignal.abort()))
      .rejects.toThrow('aborted');
  });
});
