import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, type Tenant } from '../../test/helpers.js';
import { closeDb, db } from '../client.js';
import { migrate } from '../migrate.js';
import { withTenant } from '../tenant.js';

let a: Tenant;
let b: Tenant;

beforeAll(async () => {
  a = await createTenant('rls-a');
  b = await createTenant('rls-b');
  for (const t of [a, b]) {
    const row = await db.insertInto('requests').values({
      org_id: t.orgId, project_id: t.projectId, api_key_id: t.apiKeyId,
      provider: 'mock', model: 'mock-small', status: 'SUCCESS', status_code: 200, latency_ms: 1,
    }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('request_attempts').values({
      request_id: row.id, attempt: 1, provider: 'mock', status: 'SUCCESS', status_code: 200, duration_ms: 1,
    }).execute();
  }
});
afterAll(closeDb);

describe('row-level security', () => {
  // Every query here deliberately has NO tenant filter: the mistake it guards against.
  it('shows only the current org, even to a query that forgot its WHERE clause', async () => {
    const seen = await withTenant(db, a.orgId, async (trx) => ({
      requests: await trx.selectFrom('requests').select('org_id').execute(),
      projects: await trx.selectFrom('projects').select('org_id').execute(),
      orgs: await trx.selectFrom('organizations').select('id').execute(),
      keys: await trx.selectFrom('api_keys').select('id').execute(),
      attempts: await trx.selectFrom('request_attempts').select('request_id').execute(),
    }));
    expect(seen.requests).toEqual([{ org_id: a.orgId }]);
    expect(seen.projects).toEqual([{ org_id: a.orgId }]);
    expect(seen.orgs).toEqual([{ id: a.orgId }]);
    expect(seen.keys).toEqual([{ id: a.apiKeyId }]);
    expect(seen.attempts).toHaveLength(1);
  });

  it('refuses to change or create another org\'s rows', async () => {
    const changed = await withTenant(db, a.orgId, (trx) => trx.updateTable('api_keys')
      .set({ revoked_at: new Date() }).where('id', '=', b.apiKeyId).executeTakeFirst());
    expect(Number(changed.numUpdatedRows)).toBe(0);

    await expect(withTenant(db, a.orgId, (trx) => trx.insertInto('api_keys').values({
      project_id: b.projectId, name: 'x', prefix: `p${Math.random()}`, key_hash: `h${Math.random()}`, last4: 'xxxx',
    }).execute())).rejects.toThrow(/row-level security/);
  });

  it('cannot read password hashes or key hashes at all', async () => {
    await expect(withTenant(db, a.orgId, (trx) => trx.selectFrom('users').selectAll().execute()))
      .rejects.toThrow(/permission denied/);
    await expect(withTenant(db, a.orgId, (trx) => trx.selectFrom('api_keys').select('key_hash').execute()))
      .rejects.toThrow(/permission denied/);
  });

  it('leaves nothing behind on the pooled connection, after success or failure', async () => {
    await db.connection().execute(async (conn) => {
      const state = async () => (await sql<{ role: string; org: string }>`
        select current_user as role, coalesce(current_setting('app.org_id', true), '') as org`.execute(conn)).rows[0]!;
      const before = await state();
      await withTenant(conn, a.orgId, async (trx) => {
        expect((await sql<{ u: string }>`select current_user as u`.execute(trx)).rows[0]!.u).toBe('conduit_tenant');
      });
      await expect(withTenant(conn, a.orgId, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
      expect(await state()).toEqual(before);
    });
  });
});

it('lets several instances boot at once without racing the migrations', async () => {
  await expect(Promise.all([migrate(), migrate(), migrate()])).resolves.toEqual([[], [], []]);
});
