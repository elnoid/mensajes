import { type DB, nowIso } from '../database.js';

/** `plan`: qué hacer con lo que la clienta escribe mientras el flujo le envía mensajes. */
export type AiKind = 'intent' | 'receipt' | 'reply' | 'plan';
export type AiOutcome = 'ok' | 'refusal' | 'invalid' | 'error';

export type NewAiCall = {
  connectionId: string;
  contactId: number | null;
  kind: AiKind;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  outcome: AiOutcome;
  error?: string | null;
  at: Date;
};

export function insertAiCall(db: DB, c: NewAiCall): void {
  db.prepare(
    `INSERT INTO ai_calls (connection_id, contact_id, kind, model, input_tokens, output_tokens, cache_read_tokens,
     cache_write_tokens, cost_usd, outcome, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    c.connectionId,
    c.contactId,
    c.kind,
    c.model,
    c.inputTokens,
    c.outputTokens,
    c.cacheReadTokens,
    c.cacheWriteTokens,
    c.costUsd,
    c.outcome,
    c.error ?? null,
    nowIso(c.at),
  );
}

/** Respuestas de la IA enviadas a un contacto desde `since` (para el límite diario). */
export function countAiCalls(db: DB, connectionId: string, contactId: number, kind: AiKind, since: Date): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) n FROM ai_calls WHERE connection_id = ? AND contact_id = ? AND kind = ? AND outcome = 'ok'
         AND created_at >= ?`,
      )
      .get(connectionId, contactId, kind, nowIso(since)) as { n: number }
  ).n;
}

export type AiCostSummary = { calls: number; costUsd: number; inputTokens: number; outputTokens: number };

export function aiCostSince(db: DB, connectionId: string, since: Date): AiCostSummary {
  const r = db
    .prepare(
      `SELECT COUNT(*) calls, COALESCE(SUM(cost_usd), 0) cost, COALESCE(SUM(input_tokens), 0) inp,
       COALESCE(SUM(output_tokens), 0) outp FROM ai_calls WHERE connection_id = ? AND created_at >= ?`,
    )
    .get(connectionId, nowIso(since)) as { calls: number; cost: number; inp: number; outp: number };
  return { calls: r.calls, costUsd: r.cost, inputTokens: r.inp, outputTokens: r.outp };
}

export function listAiCalls(db: DB, connectionId: string): (NewAiCall & { id: number })[] {
  return (
    db.prepare('SELECT * FROM ai_calls WHERE connection_id = ? ORDER BY id').all(connectionId) as Record<string, unknown>[]
  ).map((r) => ({
    id: r.id as number,
    connectionId: r.connection_id as string,
    contactId: r.contact_id as number | null,
    kind: r.kind as AiKind,
    model: r.model as string,
    inputTokens: r.input_tokens as number,
    outputTokens: r.output_tokens as number,
    cacheReadTokens: r.cache_read_tokens as number,
    cacheWriteTokens: r.cache_write_tokens as number,
    costUsd: r.cost_usd as number,
    outcome: r.outcome as AiOutcome,
    error: r.error as string | null,
    at: new Date(r.created_at as string),
  }));
}

/**
 * Gasto de IA de los números de una cuenta (también los eliminados) desde `since`. Se cuenta por el
 * dueño actual del número: si un número cambió de cuenta, su gasto anterior pasa con él.
 */
export function aiCostForOwnerSince(db: DB, ownerId: number, since: Date): AiCostSummary {
  const r = db
    .prepare(
      `SELECT COUNT(*) calls, COALESCE(SUM(a.cost_usd), 0) cost, COALESCE(SUM(a.input_tokens), 0) inp,
       COALESCE(SUM(a.output_tokens), 0) outp FROM ai_calls a JOIN connections c ON c.id = a.connection_id
       WHERE c.owner_id = ? AND a.created_at >= ?`,
    )
    .get(ownerId, nowIso(since)) as { calls: number; cost: number; inp: number; outp: number };
  return { calls: r.calls, costUsd: r.cost, inputTokens: r.inp, outputTokens: r.outp };
}
