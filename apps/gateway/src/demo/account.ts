import { sql, type Kysely } from 'kysely';
import { randomBytes } from 'node:crypto';
import { deriveApiKey } from '../auth/apiKeys.js';
import { hashPassword } from '../auth/passwords.js';
import type { DB } from '../db/types.js';

/**
 * The demo account: an invented shop, its projects, keys and prices. ADR-015.
 * Safe to run on every boot, and from several instances at once.
 */
export const DEMO_EMAIL = 'demo@conduit.dev';
const DEMO_ORG = 'Fernhill Outdoor (demo)';

/** Invented, because the models are. USD per million tokens, in and out. */
const PRICES: Array<[model: string, input: string, output: string]> = [
  ['demo-chat-mini', '0.15', '0.60'],
  ['demo-chat-pro', '3.00', '15.00'],
  // demo-chat-preview has no price on purpose: a cost can be genuinely unknown.
];

/** Ages in days, part of the invented shop's history. */
const KEYS = [
  { name: 'Checkout service', project: 'Production', created: 94, revoked: null },
  { name: 'Support inbox', project: 'Production', created: 61, revoked: null },
  { name: 'Weekly reports', project: 'Internal tools', created: 38, revoked: null },
  { name: 'Old mobile app', project: 'Production', created: 210, revoked: 45 },
] as const;

export type DemoKeyName = typeof KEYS[number]['name'];
export interface DemoAccount { orgId: string; keys: Record<DemoKeyName, string> }

export async function ensureDemoAccount(db: Kysely<DB>, authSecret: string): Promise<DemoAccount> {
  const daysAgo = (n: number): Date => new Date(Date.now() - n * 86_400_000);
  return db.transaction().execute(async (trx) => {
    // Instances that boot together take turns.
    await sql`SELECT pg_advisory_xact_lock(hashtext('conduit-demo-account'))`.execute(trx);

    for (const provider of ['demo-cloud', 'demo-cloud-standby']) {
      for (const [model, input, output] of PRICES) {
        const priced = await trx.selectFrom('model_pricing').select('id')
          .where('provider', '=', provider).where('model', '=', model).executeTakeFirst();
        if (priced === undefined) {
          await trx.insertInto('model_pricing').values({
            provider, model, input_price_per_mtok: input, output_price_per_mtok: output,
          }).execute();
        }
      }
    }

    const org = await trx.selectFrom('organizations').select('id').where('is_demo', '=', true).executeTakeFirst()
      ?? await trx.insertInto('organizations')
        .values({ name: DEMO_ORG, slug: `demo-${randomBytes(4).toString('hex')}`, is_demo: true })
        .returning('id').executeTakeFirstOrThrow();

    // Nobody knows this password: visitors come in through /api/auth/demo.
    const user = await trx.selectFrom('users').select('id').where('email', '=', DEMO_EMAIL).executeTakeFirst()
      ?? await trx.insertInto('users')
        .values({ email: DEMO_EMAIL, password_hash: await hashPassword(randomBytes(32).toString('hex')) })
        .returning('id').executeTakeFirstOrThrow();
    // An account that already had this address, from an older seed or a signup,
    // moves here and becomes view-only. Its old organization is left alone.
    await trx.deleteFrom('memberships').where('user_id', '=', user.id).where('org_id', '!=', org.id).execute();
    await trx.insertInto('memberships').values({ user_id: user.id, org_id: org.id, role: 'MEMBER' })
      .onConflict((oc) => oc.columns(['user_id', 'org_id']).doUpdateSet({ role: 'MEMBER' })).execute();

    const keys = {} as Record<DemoKeyName, string>;
    for (const { name, project, created, revoked } of KEYS) {
      const { id: projectId } = await trx.insertInto('projects')
        .values({ org_id: org.id, name: project, slug: project.toLowerCase().replace(/ /g, '-') })
        .onConflict((oc) => oc.columns(['org_id', 'slug']).doUpdateSet({ name: project }))
        .returning('id').executeTakeFirstOrThrow();
      const { plaintext, prefix, keyHash, last4 } = deriveApiKey(authSecret, `demo ${name}`);
      keys[name] = plaintext;
      const stored = { prefix, key_hash: keyHash, last4 };
      const existing = await trx.selectFrom('api_keys').select('id')
        .where('project_id', '=', projectId).where('name', '=', name).executeTakeFirst();
      if (existing === undefined) {
        await trx.insertInto('api_keys').values({
          project_id: projectId, name, ...stored,
          created_at: daysAgo(created), revoked_at: revoked === null ? null : daysAgo(revoked),
        }).execute();
      } else {
        // Only differs after AUTH_SECRET has been changed.
        await trx.updateTable('api_keys').set(stored).where('id', '=', existing.id).execute();
      }
    }
    return { orgId: org.id, keys };
  });
}
