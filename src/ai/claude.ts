import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import type { Clock } from '../core/clock.js';
import type { Logger } from '../core/logger.js';
import type { DB } from '../db/database.js';
import type { KeyCheck } from './keys.js';
import { type AiKind, insertAiCall } from '../db/repos/ai-calls.js';

/** Modelo fijado en SPEC para intenciones, fechas, comprobantes y respuestas. */
export const AI_MODEL = 'claude-haiku-5-5';

/** Precio de Claude Haiku 5.5 (US$ por millón de tokens, prompts de hasta 100K tokens). */
const PRICE = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };

export type ClaudeContent = string | Anthropic.ContentBlockParam[];

export type ClaudeRequest<T> = {
  kind: AiKind;
  /** Instrucciones fijas (se cachean). */
  system: string;
  /** Lo que cambia en cada llamada: el mensaje, la conversación, la imagen. */
  content: ClaudeContent;
  schema: z.ZodType<T>;
  effort: 'low' | 'medium' | 'high';
  maxTokens: number;
};

export type ClaudeUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type ClaudeResponse<T> = {
  /** null si la respuesta no cumplió el esquema. */
  output: T | null;
  stopReason: string | null;
  usage: ClaudeUsage;
  model: string;
};

/** Lo mínimo que se necesita de Claude: una respuesta estructurada. Tests usan FakeClaudeClient. */
export interface ClaudeClient {
  parse<T>(req: ClaudeRequest<T>): Promise<ClaudeResponse<T>>;
}

/** Cliente real con el SDK oficial. Sin `apiKey`, la clave sale de ANTHROPIC_API_KEY (la del servidor). */
export class AnthropicClaudeClient implements ClaudeClient {
  private readonly sdk: Anthropic;

  constructor(opts: { apiKey?: string; model?: string; timeoutMs?: number; fetch?: typeof fetch } = {}) {
    this.sdk = new Anthropic({
      ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      timeout: opts.timeoutMs ?? 60_000,
      maxRetries: 2,
    });
    this.model = opts.model ?? AI_MODEL;
  }

  private readonly model: string;

  async parse<T>(req: ClaudeRequest<T>): Promise<ClaudeResponse<T>> {
    const res = await this.sdk.messages.parse({
      model: this.model,
      max_tokens: req.maxTokens,
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.content }],
      output_config: { effort: req.effort, format: zodOutputFormat(req.schema) },
    });
    return {
      // Si Claude se negó (refusal) no hay salida que leer.
      output: res.stop_reason === 'refusal' ? null : ((res.parsed_output as T | null | undefined) ?? null),
      stopReason: res.stop_reason,
      model: res.model,
      usage: {
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
        cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
}

/** Revisa una clave con Anthropic pidiendo los datos del modelo (no gasta tokens). Nunca lanza ni la registra. */
export async function verifyAnthropicKey(apiKey: string, opts: { fetch?: typeof fetch } = {}): Promise<KeyCheck> {
  const sdk = new Anthropic({ apiKey, timeout: 15_000, maxRetries: 1, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  try {
    await sdk.models.retrieve(AI_MODEL);
    return 'ok';
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return 'invalida';
    if (err instanceof Anthropic.PermissionDeniedError || err instanceof Anthropic.NotFoundError) return 'sin_modelo';
    return 'error';
  }
}

export function costUsd(u: ClaudeUsage): number {
  return (
    (u.inputTokens * PRICE.input +
      u.outputTokens * PRICE.output +
      u.cacheReadTokens * PRICE.cacheRead +
      u.cacheWriteTokens * PRICE.cacheWrite) /
    1_000_000
  );
}

export type AiContext = { connectionId: string; contactId: number | null };

/**
 * Hace cada llamada a Claude y la registra en ai_calls (tokens y costo), también si falla.
 * Nunca lanza: devuelve null ante error, rechazo o salida inválida, y quien llama usa su respaldo.
 */
export class ClaudeService {
  constructor(
    private readonly opts: {
      db: DB;
      /** Un cliente para todos los números, o el de cada uno según la clave de su dueña (null: no tiene). */
      client: ClaudeClient | ((connectionId: string) => ClaudeClient | null);
      clock: Clock;
      log: Logger;
      model?: string;
    },
  ) {}

  async run<T>(ctx: AiContext, req: ClaudeRequest<T>): Promise<T | null> {
    const { db, clock, log } = this.opts;
    const client = typeof this.opts.client === 'function' ? this.opts.client(ctx.connectionId) : this.opts.client;
    if (!client) {
      log.warn({ kind: req.kind, connectionId: ctx.connectionId }, 'la cuenta no tiene clave de Anthropic: sin IA');
      return null;
    }
    const base = { connectionId: ctx.connectionId, contactId: ctx.contactId, kind: req.kind };
    try {
      const res = await client.parse(req);
      const outcome = res.stopReason === 'refusal' ? 'refusal' : res.output === null ? 'invalid' : 'ok';
      insertAiCall(db, {
        ...base,
        model: res.model,
        ...res.usage,
        costUsd: costUsd(res.usage),
        outcome,
        error: outcome === 'ok' ? null : `stop_reason=${res.stopReason}`,
        at: clock.now(),
      });
      if (outcome !== 'ok') log.warn({ kind: req.kind, stopReason: res.stopReason }, 'IA sin respuesta utilizable');
      return res.output;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error({ kind: req.kind, err: message }, 'error llamando a la IA');
      insertAiCall(db, {
        ...base,
        model: this.opts.model ?? AI_MODEL,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
        outcome: 'error',
        error: message.slice(0, 500),
        at: clock.now(),
      });
      return null;
    }
  }
}
