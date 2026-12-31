import { performance } from 'node:perf_hooks';
import { SpanKind, SpanStatusCode, type Span } from '@opentelemetry/api';
import type { OutgoingHttpHeaders } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Kysely } from 'kysely';
import type { Redis } from 'ioredis';
import { authenticateApiKey, type AuthContext } from '../auth/apiKeys.js';
import { computeCost, lookupPricing } from '../billing/cost.js';
import { ResponseCache } from '../cache/responseCache.js';
import type { DB, RequestStatus } from '../db/types.js';
import { RateLimiter } from '../limits/rateLimiter.js';
import { ProviderRegistry } from '../providers/registry.js';
import type { CompletionRequest, StreamChunk, TokenUsage } from '../providers/types.js';
import { incomingContext, sampledTraceId, withSpan } from '../lib/tracing.js';
import { apiError } from './errors.js';
import { redactMessages } from './redact.js';
import { callWithFailover, ProviderHealth, type Attempt } from './failover.js';
import { findReplay, isUniqueViolation, recordUsage, type AttemptRecord } from './usage.js';

const bodySchema = z.object({
  model: z.string().min(1).max(200),
  messages: z.array(z.object({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().max(200_000),
  })).min(1).max(200),
  max_tokens: z.number().int().positive().max(100_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  stream: z.boolean().optional(),
});

export interface GatewayDeps {
  db: Kysely<DB>;
  redis: Redis;
  registry: ProviderRegistry;
  rateLimitPerMinute: number;
  cacheTtlSeconds: number;
  /** Applies to each provider attempt, not to the request as a whole. */
  upstreamTimeoutMs: number;
  /** Remove personal details from prompts before they leave. ADR-014. */
  redactPii: boolean;
}

interface Outcome {
  status: RequestStatus; statusCode: number; provider: string;
  usage: TokenUsage | null;
  cacheHit: boolean; streamed: boolean;
  /** Every upstream attempt. Omitted when upstream was never called. */
  attempts?: AttemptRecord[];
  errorCode?: string; errorMessage?: string;
  /** The answer to replay for this Idempotency-Key. Only a row that has one keeps the key. */
  replayBody?: unknown;
}

export async function gatewayRoutes(app: FastifyInstance, deps: GatewayDeps): Promise<void> {
  const limiter = new RateLimiter(deps.redis);
  const cache = new ResponseCache(deps.redis, deps.cacheTtlSeconds);

  const health = new ProviderHealth();

  app.post('/v1/chat/completions', (request, reply) =>
    withSpan('POST /v1/chat/completions', {
      kind: SpanKind.SERVER,
      attributes: {
        'http.request.method': 'POST',
        'http.route': '/v1/chat/completions',
        'conduit.request_id': request.id,
      },
    }, async (span) => {
      await handle(request, reply, span);
      span.setAttribute('http.response.status_code', reply.statusCode);
      if (reply.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      return reply;
    }, incomingContext(request.headers)));

  async function handle(request: FastifyRequest, reply: FastifyReply, span: Span): Promise<unknown> {
    const startedAt = performance.now();
    const requestId = request.id;

    // ---- 1. authenticate ------------------------------------------------
    const header = request.headers.authorization;
    const raw = header?.startsWith('Bearer ') === true ? header.slice(7) : null;
    if (raw === null) {
      return reply.code(401).send(
        apiError('authentication_error', 'Missing Authorization: Bearer <key>', requestId));
    }

    const auth = await withSpan('authenticate', {}, () => authenticateApiKey(deps.db, raw));
    if (!auth.ok) {
      // Every failure reason returns the same body. Telling a caller "that key
      // is revoked" confirms the key is real, which helps only an attacker.
      request.log.warn({ reason: auth.reason }, 'api key rejected');
      return reply.code(401).send(
        apiError('authentication_error', 'Invalid API key', requestId));
    }
    const ctx: AuthContext = auth.ctx;
    span.setAttribute('conduit.org_id', ctx.orgId);

    // ---- 2. validate ----------------------------------------------------
    const parsed = bodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send(
        apiError('invalid_request_error', parsed.error.issues[0]?.message ?? 'Invalid body', requestId));
    }
    const body = parsed.data;
    span.setAttribute('gen_ai.request.model', body.model);
    // Before the cache, the provider and everything else that could keep a copy.
    const { messages, count: redactedCount } = deps.redactPii
      ? redactMessages(body.messages) : { messages: body.messages, count: 0 };
    if (redactedCount > 0) reply.header('x-conduit-redacted', String(redactedCount));
    const completion: CompletionRequest = {
      model: body.model,
      messages,
      ...(body.max_tokens === undefined ? {} : { maxTokens: body.max_tokens }),
      ...(body.temperature === undefined ? {} : { temperature: body.temperature }),
    };
    const idempotencyKey = typeof request.headers['idempotency-key'] === 'string'
      ? request.headers['idempotency-key'] : null;

    // ---- 2b. idempotent replay ------------------------------------------
    // Scoped to org: two tenants may legitimately pick the same key string,
    // and one must never receive the other's replayed response.
    if (idempotencyKey !== null && body.stream !== true) {
      const replay = await findReplay(deps.db, ctx.orgId, idempotencyKey);
      if (replay !== null) {
        reply.header('x-conduit-idempotent-replay', 'true');
        // Deliberately NOT re-recorded. The point of idempotency is that one
        // logical request bills once, however many times it is retried.
        return reply.code(replay.statusCode).send(replay.responseBody);
      }
    }

    // Shared tail: one ledger row per request, whatever happened.
    const finish = (args: Outcome): Promise<void> => withSpan('ledger.write', {}, async () => {
      const attempts = args.attempts ?? [];
      const pricing = await lookupPricing(deps.db, args.provider, body.model);
      const cost = computeCost(args.usage, pricing);
      span.setAttributes({
        'conduit.status': args.status,
        'conduit.cache_hit': args.cacheHit,
        'conduit.attempts': attempts.length,
        'gen_ai.provider.name': args.provider,
        ...(args.usage === null ? {} : {
          'gen_ai.usage.input_tokens': args.usage.promptTokens,
          'gen_ai.usage.output_tokens': args.usage.completionTokens,
        }),
      });
      await recordUsage(deps.db, {
        ctx,
        provider: args.provider,
        model: body.model,
        status: args.status,
        statusCode: args.statusCode,
        latencyMs: Math.round(performance.now() - startedAt),
        // All attempts, not just the last: time spent on a provider that
        // failed is upstream time, and must not read as gateway overhead.
        upstreamMs: args.cacheHit ? 0
          : attempts.length === 0 ? null
          : attempts.reduce((ms, a) => ms + a.durationMs, 0),
        promptTokens: args.usage?.promptTokens ?? null,
        completionTokens: args.usage?.completionTokens ?? null,
        costUsd: cost.known ? cost.costUsd : null,
        costKnown: cost.known,
        cacheHit: args.cacheHit,
        streamed: args.streamed,
        attempts,
        traceId: sampledTraceId(),
        errorCode: args.errorCode ?? null,
        errorMessage: args.errorMessage ?? null,
        idempotencyKey: args.replayBody === undefined ? null : idempotencyKey,
        responseBody: args.replayBody ?? null,
        redactedCount,
      });
    });

    // A failure to write the ledger must not be swallowed. Losing the
    // idempotency race is not a failure: the caller gets the winner's answer.
    // But this request ran too, and may have been charged for, so it is still
    // recorded, without the key.
    const finishTolerant = async (
      args: Outcome,
    ): Promise<'written' | 'duplicate'> => {
      try {
        await finish(args);
        return 'written';
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const { replayBody: _, ...unkeyed } = args;
        await finish(unkeyed);
        return 'duplicate';
      }
    };

    // ---- 3. rate limit --------------------------------------------------
    // Keyed by API key: the finest-grained subject the caller controls, so one
    // noisy key cannot exhaust its whole org's quota.
    //
    // Fails CLOSED. With no counter there is no limit, and unlimited traffic
    // here is unlimited spending. ADR-004.
    const rl = await withSpan('rate_limit', {}, () =>
      limiter.check(`key:${ctx.apiKeyId}`, deps.rateLimitPerMinute, 60_000)).catch((err: unknown) => {
      request.log.error({ err }, 'rate limiter unavailable; refusing');
      return null;
    });
    if (rl === null) {
      await finishTolerant({
        status: 'RATE_LIMITED', statusCode: 503, provider: 'none',
        usage: null, cacheHit: false, streamed: false,
        errorCode: 'rate_limiter_unavailable',
        errorMessage: 'The rate limit could not be checked, so the request was refused',
      });
      return reply.code(503).header('retry-after', '5').send(
        apiError('api_error', 'Temporarily unavailable, retry shortly', requestId));
    }
    reply.header('x-ratelimit-limit', String(rl.limit));
    reply.header('x-ratelimit-remaining', String(rl.remaining));
    if (!rl.allowed) {
      reply.header('retry-after', String(rl.retryAfterSeconds));
      await finishTolerant({
        status: 'RATE_LIMITED', statusCode: 429, provider: 'none',
        usage: null, cacheHit: false, streamed: false,
        errorCode: 'rate_limit_exceeded',
      });
      return reply.code(429).send(
        apiError('rate_limit_error', 'Rate limit exceeded', requestId));
    }

    // ---- 4. resolve providers -------------------------------------------
    const candidates = deps.registry.candidates(body.model);
    const preferred = candidates[0];
    if (preferred === undefined) {
      await finishTolerant({
        status: 'CLIENT_ERROR', statusCode: 404, provider: 'none',
        usage: null, cacheHit: false, streamed: false,
        errorCode: 'model_not_found',
      });
      return reply.code(404).send(
        apiError('invalid_request_error', `No provider serves model '${body.model}'`, requestId));
    }

    // ---- 5. cache (non-streaming only) ----------------------------------
    if (body.stream !== true) {
      const hit = await withSpan('cache.get', {}, () => cache.get(ctx, completion));
      if (hit !== null) {
        reply.header('x-conduit-cache', 'HIT');
        // A cache hit costs nothing upstream, so cost is recorded as a known
        // zero — genuinely different from "we don't know what this cost".
        await finishTolerant({
          status: 'SUCCESS', statusCode: 200, provider: preferred.name,
          usage: { promptTokens: 0, completionTokens: 0 },
          cacheHit: true, streamed: false,
          ...(idempotencyKey === null ? {} : { replayBody: hit }),
        });
        return reply.code(200).send(hit);
      }
      reply.header('x-conduit-cache', 'MISS');
    }

    // ---- 6. upstream, with failover --------------------------------------
    // A client that disconnects must cancel the upstream call, or the gateway
    // keeps paying for tokens nobody will read. This listens to the RESPONSE:
    // the request stream closes as soon as its body has been read, long before
    // anyone could have disconnected.
    const clientGone = new AbortController();
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) clientGone.abort(); });

    const upstream = {
      candidates, health, model: body.model,
      clientGone: clientGone.signal, timeoutMs: deps.upstreamTimeoutMs,
    };

    const failed = async (error: unknown, attempts: AttemptRecord[]): Promise<unknown> => {
      const last = attempts.at(-1)!;
      const cancelled = last.status === 'CANCELLED';
      request.log.error({ err: error, provider: last.provider, attempts: attempts.length }, 'upstream failed');
      await finishTolerant({
        status: last.status, statusCode: last.statusCode, provider: last.provider,
        usage: null, attempts, cacheHit: false, streamed: body.stream === true,
        errorCode: cancelled ? 'client_disconnected' : 'provider_error',
        errorMessage: last.errorMessage ?? 'unknown',
      });
      return reply.code(last.statusCode).send(
        apiError('api_error', 'Upstream provider request failed', requestId));
    };

    if (body.stream === true) {
      // Waiting for the first chunk is what makes a stream able to fail over:
      // until something is written, the client has seen nothing to contradict.
      const opened = await callWithFailover({
        ...upstream,
        call: async (provider, signal) => {
          const chunks = provider.stream(completion, signal)[Symbol.asyncIterator]();
          return { first: await chunks.next(), chunks };
        },
      });
      if (!opened.ok) return failed(opened.error, opened.attempts);
      return streamResponse(reply, opened.value, opened.attempt, opened.previous, finishTolerant, requestId);
    }

    const answered = await callWithFailover({
      ...upstream, call: (provider, signal) => provider.complete(completion, signal),
    });
    if (!answered.ok) return failed(answered.error, answered.attempts);

    const result = answered.value;
    const attempts = [...answered.previous, answered.attempt.succeed()];
    const provider = answered.attempt.provider.name;
    reply.header('x-conduit-provider', provider);
    await cache.set(ctx, completion, result);

    const outcome = await finishTolerant({
      status: 'SUCCESS', statusCode: 200, provider,
      usage: result.usage, attempts, cacheHit: false, streamed: false,
      ...(idempotencyKey === null ? {} : { replayBody: result }),
    });

    if (outcome === 'duplicate' && idempotencyKey !== null) {
      // Lost the race: a concurrent identical request already committed.
      // Return ITS response so both callers see the same bytes.
      const winner = await findReplay(deps.db, ctx.orgId, idempotencyKey);
      if (winner !== null) {
        reply.header('x-conduit-idempotent-replay', 'true');
        return reply.code(winner.statusCode).send(winner.responseBody);
      }
    }
    return reply.code(200).send(result);
  }
}

/**
 * Server-Sent Events passthrough, from the first chunk onward.
 *
 * The response is committed the moment the first byte is written, so an error
 * after that point CANNOT become a 502, and cannot fail over either: a second
 * provider would restart the answer in the middle of the first one's sentence.
 * The only honest thing to do is emit an error event and close the stream, and
 * still write the ledger row with whatever usage was observed.
 */
async function streamResponse(
  reply: FastifyReply,
  opened: { first: IteratorResult<StreamChunk>; chunks: AsyncIterator<StreamChunk> },
  attempt: Attempt,
  previous: AttemptRecord[],
  finish: (outcome: Outcome) => Promise<unknown>,
  requestId: string,
): Promise<void> {
  const provider = attempt.provider.name;
  reply.raw.writeHead(200, {
    // Written to the raw socket, so headers set earlier must be carried over.
    ...(reply.getHeaders() as OutgoingHttpHeaders),
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-conduit-cache': 'BYPASS',
    'x-conduit-provider': provider,
  });

  let usage: TokenUsage | null = null;
  let chunks = 0;
  let last: AttemptRecord;

  try {
    for (let next = opened.first; next.done !== true; next = await opened.chunks.next()) {
      chunks += 1;
      if (next.value.usage !== undefined && next.value.usage !== null) usage = next.value.usage;
      reply.raw.write(`data: ${JSON.stringify(next.value)}\n\n`);
    }
    last = attempt.succeed();
    reply.raw.write('data: [DONE]\n\n');
  } catch (err) {
    // Partial stream. usage stays null unless the provider already sent it,
    // which is precisely the "cost unknown" case the schema models.
    last = attempt.fail(err).record;
    reply.raw.write(`event: error\ndata: ${JSON.stringify({
      error: { type: 'api_error', message: 'Stream interrupted', requestId },
    })}\n\n`);
  }
  reply.raw.end();

  await finish({
    // The client was already sent a 200, whatever happened after it.
    status: last.status, statusCode: 200, provider,
    usage, attempts: [...previous, last], cacheHit: false, streamed: true,
    ...(last.status === 'SUCCESS' ? {} : {
      errorCode: 'stream_interrupted',
      errorMessage: `interrupted after ${chunks} chunk(s)`,
    }),
  });
}
