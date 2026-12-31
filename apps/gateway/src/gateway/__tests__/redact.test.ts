import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { closeDb, db } from '../../db/client.js';
import { connectRedis, createRedis } from '../../lib/redis.js';
import { ProviderRegistry } from '../../providers/registry.js';
import type { CompletionRequest } from '../../providers/types.js';
import { createTenant } from '../../test/helpers.js';
import { redactMessages } from '../redact.js';

const redact = (...contents: string[]) => {
  const r = redactMessages(contents.map((content) => ({ role: 'user' as const, content })));
  return { text: r.messages.map((m) => m.content), count: r.count };
};

describe('redactMessages', () => {
  it.each([
    ['Write to ana.b+x@mail.example.co.uk now', 'Write to [EMAIL_1] now'],
    ['Card 4111 1111 1111 1111 exp 04/29', 'Card [CARD_1] exp 04/29'],
    ['Card 4111-1111-1111-1111.', 'Card [CARD_1].'],
    ['Pay GB82 WEST 1234 5698 7654 32 please', 'Pay [IBAN_1] please'],
    ['SSN 123-45-6789', 'SSN [SSN_1]'],
    ['Call +1 (415) 555-0132 or 415-555-0133', 'Call [PHONE_1] or [PHONE_2]'],
    ['Call +919876543210 or 98765 43210', 'Call [PHONE_1] or [PHONE_2]'],
  ])('%s', (input, output) => expect(redact(input).text).toEqual([output]));

  it.each([
    'Order 4111111111111112 shipped', // fails the card checksum
    'On 2026-12-31 at 10:45, version 1.2.3 cost $1,234.56',
    'Ticket 9876543210 and 192.168.100.200',
    'user@localhost, a @mention and f(x) = 100 200',
  ])('leaves alone: %s', (input) => expect(redact(input)).toEqual({ text: [input], count: 0 }));

  it('gives one value one name across the conversation, so the model can still follow it', () => {
    expect(redact('a@x.com wrote to b@x.com', 'reply to A@x.com')).toEqual({
      text: ['[EMAIL_1] wrote to [EMAIL_2]', 'reply to [EMAIL_1]'], count: 3,
    });
  });

  it('stays fast on hostile input', () => {
    const start = performance.now();
    for (const s of ['a', '1', '1 ', 'a@', 'a.', '+1', 'GB82', '(1']) redact(s.repeat(400_000 / s.length));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('through the gateway', () => {
  const redis = createRedis();
  const registry = new ProviderRegistry(['mock']);
  const sent: CompletionRequest[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    await connectRedis(redis);
    const provider = registry.candidates('mock-small')[0]!;
    const complete = provider.complete.bind(provider);
    provider.complete = (req, signal) => { sent.push(req); return complete(req, signal); };
    app = await buildApp({ db, redis, registry, redactPii: true });
  });
  afterAll(async () => { await app.close(); await redis.quit(); await closeDb(); });

  it('never sends the original to the provider, and records how much was removed', async () => {
    const t = await createTenant('redact');
    const res = await app.inject({
      method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${t.apiKey}` },
      payload: { model: 'mock-small', messages: [{ role: 'user', content: 'I am ana@example.com, 123-45-6789' }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-conduit-redacted']).toBe('2');
    expect(sent.at(-1)!.messages[0]!.content).toBe('I am [EMAIL_1], [SSN_1]');
    const row = await db.selectFrom('requests').select('redacted_count').where('org_id', '=', t.orgId).executeTakeFirstOrThrow();
    expect(row.redacted_count).toBe(2);
  });
});
