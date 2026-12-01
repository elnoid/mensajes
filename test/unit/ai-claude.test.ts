import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AnthropicClaudeClient, ClaudeService, costUsd } from '../../src/ai/claude.js';
import { FakeClaudeClient } from '../../src/ai/fakes.js';
import { FakeClock } from '../../src/core/clock.js';
import { openDatabase } from '../../src/db/database.js';
import { aiCostSince, listAiCalls } from '../../src/db/repos/ai-calls.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { silentLog } from '../helpers.js';

const Schema = z.object({ intent: z.enum(['a', 'b']) });
const req = { kind: 'intent' as const, system: 'sys', content: 'hola', schema: Schema, effort: 'low' as const, maxTokens: 2000 };

describe('cliente real (SDK) con fetch simulado', () => {
  it('envía modelo, sistema cacheado, esfuerzo y formato JSON, y lee la salida', async () => {
    let body: Record<string, unknown> = {};
    const fakeFetch = (async (_url: unknown, init?: { body?: unknown }) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null,
          content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: '{"intent":"b"}' }],
          usage: { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    const client = new AnthropicClaudeClient({ apiKey: 'sk-test', fetch: fakeFetch });
    const res = await client.parse(req);
    expect(res.output).toEqual({ intent: 'b' });
    expect(res.usage).toEqual({ inputTokens: 1200, outputTokens: 80, cacheReadTokens: 900, cacheWriteTokens: 0 });
    expect(body).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 2000,
      system: [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'hola' }],
      output_config: { effort: 'low', format: { type: 'json_schema' } },
    });
    expect(body).not.toHaveProperty('temperature');
  });
});

describe('ClaudeService: registro de llamadas y costos', () => {
  function setup() {
    const db = openDatabase(':memory:');
    createConnection(db, 'c1', 'C1');
    const client = new FakeClaudeClient();
    const clock = new FakeClock('2026-12-01T15:00:00Z');
    const service = new ClaudeService({ db, client, clock, log: silentLog });
    return { db, client, service };
  }

  it('registra éxito, rechazo, salida inválida y error sin lanzar', async () => {
    const { db, client, service } = setup();
    const ctx = { connectionId: 'c1', contactId: null };
    client.handlers.intent = () => ({ intent: 'a' });
    expect(await service.run(ctx, req)).toEqual({ intent: 'a' });
    client.handlers.intent = () => 'refusal';
    expect(await service.run(ctx, req)).toBeNull();
    client.handlers.intent = () => ({ intent: 'zzz' });
    expect(await service.run(ctx, req)).toBeNull();
    client.handlers.intent = () => new Error('529 overloaded');
    expect(await service.run(ctx, req)).toBeNull();
    expect(listAiCalls(db, 'c1').map((c) => c.outcome)).toEqual(['ok', 'refusal', 'invalid', 'error']);
    expect(listAiCalls(db, 'c1')[3]!.error).toBe('529 overloaded');
  });

  it('calcula el costo con la tarifa de Haiku 5.5', async () => {
    expect(costUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeCloseTo(0.6);
    const { db, client, service } = setup();
    client.handlers.intent = () => ({ intent: 'a' });
    await service.run({ connectionId: 'c1', contactId: null }, req);
    expect(aiCostSince(db, 'c1', new Date(0))).toMatchObject({ calls: 1, inputTokens: 1000, outputTokens: 100 });
    expect(aiCostSince(db, 'c1', new Date(0)).costUsd).toBeCloseTo((1000 * 0.1 + 100 * 0.5) / 1e6);
  });
});
