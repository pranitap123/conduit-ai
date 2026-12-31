/**
 * Synthetic traffic for the demo account.
 *
 * THE RULE IT OBEYS: every request on the dashboard went through the real
 * request path. This never inserts rows into `requests`. It sends HTTP requests
 * to the running gateway with real API keys, and they go through
 * authentication, rate limiting, caching, failover and the ledger exactly like
 * any other. ADR-008.
 *
 * The fiction is the provider's replies, its prices and its failures, all of
 * which are labelled as a demo.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { DemoAccount, DemoKeyName } from './account.js';

export interface TrafficOptions {
  baseUrl: string;
  keys: DemoAccount['keys'];
  /** Total requests to send. */
  count: number;
  /** Parallel senders. */
  concurrency: number;
  /** Pause between requests per sender, milliseconds. */
  delayMs: number;
  signal?: AbortSignal;
}

export interface TrafficSummary {
  sent: number;
  byStatus: Record<number, number>;
  cacheHits: number;
  durationMs: number;
}

interface Workload {
  key: DemoKeyName; model: string; weight: number; stream: boolean;
  /** Share sent at temperature 0, the only kind the cache may answer. */
  repeatable: number;
  /** Small pools, so repeats are genuine cache hits. */
  prompts: string[];
}

const WORKLOADS: Workload[] = [
  {
    key: 'Checkout service', model: 'demo-chat-mini', weight: 55, stream: false, repeatable: 0.6,
    prompts: [
      'Suggest one accessory for a two-person tent.',
      'Write a one-line delivery note for an order arriving on Friday.',
      'Which of these addresses is missing a postcode?',
      'Explain our returns policy in one sentence.',
    ],
  },
  {
    key: 'Support inbox', model: 'demo-chat-pro', weight: 27, stream: true, repeatable: 0,
    prompts: [
      'Draft a reply to a customer whose boots arrived in the wrong size.',
      'Summarise this support conversation for the next person who picks it up.',
      'Is this customer asking for a refund or an exchange?',
    ],
  },
  {
    key: 'Weekly reports', model: 'demo-chat-pro', weight: 12, stream: false, repeatable: 0.3,
    prompts: [
      'Summarise this week of product reviews and list the three most common complaints.',
      'Compare the last two weeks of sales by category.',
    ],
  },
  {
    key: 'Weekly reports', model: 'demo-chat-preview', weight: 6, stream: false, repeatable: 0,
    prompts: ['Turn these figures into a short report for the shop managers.'],
  },
];
const TOTAL_WEIGHT = WORKLOADS.reduce((n, w) => n + w.weight, 0);

function pickWorkload(): Workload {
  let roll = Math.random() * TOTAL_WEIGHT;
  return WORKLOADS.find((w) => (roll -= w.weight) < 0) ?? WORKLOADS[0]!;
}

export async function generateTraffic(opts: TrafficOptions): Promise<TrafficSummary> {
  const started = Date.now();
  const summary: TrafficSummary = { sent: 0, byStatus: {}, cacheHits: 0, durationMs: 0 };
  let remaining = opts.count;

  const worker = async (): Promise<void> => {
    while (remaining > 0 && opts.signal?.aborted !== true) {
      remaining -= 1;
      const w = pickWorkload();
      let status = 0;
      try {
        const res = await fetch(`${opts.baseUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.keys[w.key]}` },
          body: JSON.stringify({
            model: w.model,
            messages: [{ role: 'user', content: w.prompts[Math.floor(Math.random() * w.prompts.length)] }],
            temperature: Math.random() < w.repeatable ? 0 : 0.7,
            stream: w.stream,
          }),
        });
        status = res.status;
        if (res.headers.get('x-conduit-cache') === 'HIT') summary.cacheHits += 1;
        // The body must be consumed or the socket is not released back to the
        // pool, and the generator slowly runs out of connections.
        await res.text();
      } catch { /* counted as status 0 */ }
      summary.sent += 1;
      summary.byStatus[status] = (summary.byStatus[status] ?? 0) + 1;
      if (opts.delayMs > 0) await sleep(opts.delayMs);
    }
  };

  await Promise.all(Array.from({ length: opts.concurrency }, worker));
  summary.durationMs = Date.now() - started;
  return summary;
}
