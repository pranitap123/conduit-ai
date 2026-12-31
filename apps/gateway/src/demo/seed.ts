/**
 * Sends extra traffic through a running gateway as the demo account.
 *
 * Not needed to have a demo: a server started with DEMO_ACCOUNT=true sets the
 * account up and keeps it busy by itself. The gateway must have that switched on
 * and share this process's DATABASE_URL and AUTH_SECRET.
 *
 * Usage: npm run seed -- --url http://localhost:3000 --count 400
 */
import { env } from '../config/env.js';
import { db, closeDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { logger } from '../lib/logger.js';
import { ensureDemoAccount } from './account.js';
import { generateTraffic } from './traffic.js';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}

async function main(): Promise<void> {
  await migrate();
  const { keys } = await ensureDemoAccount(db, env.authSecret);
  const summary = await generateTraffic({
    baseUrl: arg('url', 'http://localhost:3000'), keys,
    count: Number(arg('count', '400')),
    concurrency: Number(arg('concurrency', '8')),
    delayMs: Number(arg('delay', '15')),
  });
  logger.info({ summary }, 'demo traffic sent');
  if ((summary.byStatus[404] ?? 0) > 0) {
    logger.warn('The gateway does not know the demo models. Start it with DEMO_ACCOUNT=true.');
  }
  await closeDb();
}

main().catch((err: unknown) => {
  logger.error({ err }, 'seed failed');
  process.exit(1);
});
