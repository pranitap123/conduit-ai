import { Queue, Worker } from 'bullmq';
import type { Kysely } from 'kysely';
import type { DB } from '../db/types.js';
import { logger } from '../lib/logger.js';
import { withSpan } from '../lib/tracing.js';
import { expireIdempotency, priceUnpricedRequests } from './maintenance.js';

/**
 * BullMQ wiring for the maintenance jobs. See ADR-012.
 *
 * WHY a queue and not setInterval: with two instances, setInterval runs every
 * job twice. A scheduler is one Redis entry with a fixed id, so any number of
 * instances share one schedule and each run is claimed by exactly one of them.
 *
 * Runs inside the gateway process (ADR-001). Set JOBS_ENABLED=false on
 * instances that should only serve traffic.
 */

const MINUTE = 60_000;

export interface JobsOptions {
  db: Kysely<DB>;
  redisUrl: string;
  idempotencyRetentionHours: number;
  /** Overridden by tests so they never share a queue with a running gateway. */
  queueName?: string;
}

export interface Jobs {
  queue: Queue;
  close(): Promise<void>;
}

export async function startJobs(opts: JobsOptions): Promise<Jobs> {
  const name = opts.queueName ?? 'conduit-maintenance';

  const handlers: Record<string, { everyMs: number; run: () => Promise<number> }> = {
    'expire-idempotency': {
      everyMs: 60 * MINUTE, run: () => expireIdempotency(opts.db, opts.idempotencyRetentionHours),
    },
    'price-unpriced': {
      everyMs: 10 * MINUTE, run: () => priceUnpricedRequests(opts.db),
    },
  };

  const queue = new Queue(name, {
    connection: { url: opts.redisUrl },
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  });
  // Without a listener, a dropped Redis connection is an unhandled 'error'
  // event, and maintenance would take the gateway down with it.
  queue.on('error', (err) => logger.error({ err }, 'job queue error'));

  const worker = new Worker(name, (job) => withSpan(`job ${job.name}`, {}, async (span) => {
    const handler = handlers[job.name];
    if (handler === undefined) throw new Error(`no handler for job '${job.name}'`);
    const rows = await handler.run();
    span.setAttribute('conduit.rows', rows);
    logger.info({ job: job.name, rows }, 'job completed');
    return rows;
  }), {
    // Blocking commands wait indefinitely by design; BullMQ requires null here.
    connection: { url: opts.redisUrl, maxRetriesPerRequest: null },
  });
  worker.on('error', (err) => logger.error({ err }, 'job worker error'));
  worker.on('failed', (job, err) => logger.error(
    { err, job: job?.name, attempt: job?.attemptsMade }, 'job failed'));

  // Upserted on every boot, so a flushed Redis heals on restart.
  for (const [job, { everyMs }] of Object.entries(handlers)) {
    await queue.upsertJobScheduler(job, { every: everyMs }, { name: job });
  }

  return {
    queue,
    async close() {
      await worker.close(); // waits for a running job to finish
      await queue.close();
    },
  };
}
