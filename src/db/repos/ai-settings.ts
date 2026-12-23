import { type DB, nowIso } from '../database.js';
import type { FlowOwner } from './flows.js';

/**
 * Límite de la IA de cada cuenta (`ai_settings`, una fila por cuenta; owner null = números sin dueña). El
 * administrador decide si cada cuenta puede usarla (`panel_users.ai_allowed`). Desde la migración 10
 * `ai_settings.enabled` y `connections.ai_enabled` quedan siempre en 1 y no se usan: la IA responde en
 * cada flujo que tiene prompt, siempre (pedido del 2026-12-23: ya no se eligen momentos y la tabla
 * `ai_stages_off` queda sin uso).
 */
export const DEFAULT_AI_DAILY_LIMIT = 20;
export const MAX_AI_DAILY_LIMIT = 500;

export type AiSettings = {
  enabled: boolean;
  /** Respuestas máximas por clienta cada 24 h (en cada número). */
  dailyLimit: number;
  /** false: la cuenta nunca guardó su configuración (valores por defecto: encendida, límite 20). */
  saved: boolean;
};

type AiSettingsRow = { enabled: number; daily_limit: number };

export function getAiSettings(db: DB, owner: FlowOwner): AiSettings {
  const row = db.prepare('SELECT enabled, daily_limit FROM ai_settings WHERE owner_id IS ?').get(owner) as AiSettingsRow | undefined;
  if (!row) return { enabled: true, dailyLimit: DEFAULT_AI_DAILY_LIMIT, saved: false };
  return { enabled: row.enabled === 1, dailyLimit: row.daily_limit, saved: true };
}

/** Cambia el encendido y/o el límite de la cuenta (lo que no se indica queda igual). */
export function setAiSettings(
  db: DB,
  owner: FlowOwner,
  change: { enabled?: boolean; dailyLimit?: number },
  userId: number | null,
  at: Date,
): AiSettings {
  const limit = change.dailyLimit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_AI_DAILY_LIMIT)) {
    throw new RangeError(`el límite diario debe ser un número entero entre 1 y ${MAX_AI_DAILY_LIMIT}`);
  }
  return db.transaction(() => {
    const cur = getAiSettings(db, owner);
    const enabled = change.enabled ?? cur.enabled;
    const dailyLimit = limit ?? cur.dailyLimit;
    if (cur.saved) {
      db.prepare('UPDATE ai_settings SET enabled = ?, daily_limit = ?, updated_at = ?, updated_by = ? WHERE owner_id IS ?').run(
        enabled ? 1 : 0,
        dailyLimit,
        nowIso(at),
        userId,
        owner,
      );
    } else {
      db.prepare('INSERT INTO ai_settings (owner_id, enabled, daily_limit, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)').run(
        owner,
        enabled ? 1 : 0,
        dailyLimit,
        nowIso(at),
        userId,
      );
    }
    return getAiSettings(db, owner);
  })();
}

/** Marca o desmarca la IA en un número («Dónde funciona la IA»). */
export function setConnectionAiEnabled(db: DB, connectionId: string, enabled: boolean, at: Date): void {
  db.prepare('UPDATE connections SET ai_enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(at), connectionId);
}

/** Números vigentes de la cuenta con la IA marcada. */
export function listAiConnectionIds(db: DB, owner: FlowOwner): string[] {
  return (
    db
      .prepare('SELECT id FROM connections WHERE owner_id IS ? AND ai_enabled = 1 AND archived_at IS NULL ORDER BY id')
      .all(owner) as { id: string }[]
  ).map((r) => r.id);
}

/** Permiso del administrador para que una cuenta use la IA. */
export function setPanelUserAiAllowed(db: DB, userId: number, allowed: boolean): void {
  db.prepare('UPDATE panel_users SET ai_allowed = ? WHERE id = ?').run(allowed ? 1 : 0, userId);
}

export type AiStatus =
  | { active: true; owner: FlowOwner; dailyLimit: number }
  | { active: false; owner: FlowOwner; reason: 'sin_numero' | 'archivado' | 'sin_permiso' };

/**
 * ¿Puede usar la IA este número? Sí si no está eliminado y el administrador le dio permiso a la cuenta
 * (los números sin dueña no lo necesitan). Desde la migración 10 no hay encendido por cuenta ni por
 * número: la IA responde en los flujos que tienen prompt.
 */
export function aiStatusFor(db: DB, connectionId: string): AiStatus {
  const c = db
    .prepare(
      `SELECT c.owner_id, c.archived_at, u.ai_allowed
       FROM connections c LEFT JOIN panel_users u ON u.id = c.owner_id WHERE c.id = ?`,
    )
    .get(connectionId) as
    | { owner_id: number | null; archived_at: string | null; ai_allowed: number | null }
    | undefined;
  if (!c) return { active: false, owner: null, reason: 'sin_numero' };
  const owner = c.owner_id;
  if (c.archived_at) return { active: false, owner, reason: 'archivado' };
  if (owner !== null && c.ai_allowed !== 1) return { active: false, owner, reason: 'sin_permiso' };
  return { active: true, owner, dailyLimit: getAiSettings(db, owner).dailyLimit };
}

/** ¿Ya se importó el "ia" del config.json de este número? */
export function aiConfigImported(db: DB, connectionId: string): boolean {
  const r = db.prepare('SELECT ai_config_imported_at FROM connections WHERE id = ?').get(connectionId) as
    | { ai_config_imported_at: string | null }
    | undefined;
  return Boolean(r?.ai_config_imported_at);
}

export function markAiConfigImported(db: DB, connectionId: string, at: Date): void {
  db.prepare('UPDATE connections SET ai_config_imported_at = ? WHERE id = ?').run(nowIso(at), connectionId);
}

/**
 * Momentos de la conversación en «Probar la IA». `sin_flujo`: la clienta no va en ningún flujo; el
 * resto son los estados de su ejecución (la activa o, si terminó, la última).
 */
export const AI_STAGES = ['sin_flujo', 'waiting_reply', 'waiting_payment', 'paid', 'lost', 'completed', 'cancelled'] as const;
export type AiStage = (typeof AI_STAGES)[number];

export function isAiStage(value: string): value is AiStage {
  return (AI_STAGES as readonly string[]).includes(value);
}
