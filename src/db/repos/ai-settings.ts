import { type DB, nowIso } from '../database.js';
import type { FlowOwner } from './flows.js';

/**
 * Encendido y límite de la IA de cada cuenta (`ai_settings`, una fila por cuenta; owner null = números
 * sin dueña). En qué números funciona lo dice `connections.ai_enabled`. La administradora decide si
 * cada cuenta puede usarla (`panel_users.ai_allowed`). La IA responde en un número solo si las tres
 * cosas están en sí.
 */
export const DEFAULT_AI_DAILY_LIMIT = 20;
export const MAX_AI_DAILY_LIMIT = 500;

export type AiSettings = {
  enabled: boolean;
  /** Respuestas máximas por clienta cada 24 h (en cada número). */
  dailyLimit: number;
  /** false: la cuenta nunca guardó su configuración (valores por defecto). */
  saved: boolean;
};

type AiSettingsRow = { enabled: number; daily_limit: number };

export function getAiSettings(db: DB, owner: FlowOwner): AiSettings {
  const row = db.prepare('SELECT enabled, daily_limit FROM ai_settings WHERE owner_id IS ?').get(owner) as AiSettingsRow | undefined;
  if (!row) return { enabled: false, dailyLimit: DEFAULT_AI_DAILY_LIMIT, saved: false };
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

/** Permiso de la administradora para que una cuenta use la IA. */
export function setPanelUserAiAllowed(db: DB, userId: number, allowed: boolean): void {
  db.prepare('UPDATE panel_users SET ai_allowed = ? WHERE id = ?').run(allowed ? 1 : 0, userId);
}

export type AiStatus =
  | { active: true; owner: FlowOwner; dailyLimit: number }
  | { active: false; owner: FlowOwner; reason: 'sin_numero' | 'archivado' | 'sin_permiso' | 'apagada' | 'no_marcado' };

/**
 * ¿Responde la IA en este número? Sí si la cuenta la tiene encendida, el número está marcado, no está
 * eliminado y la administradora le dio permiso a la cuenta (los números sin dueña no lo necesitan).
 */
export function aiStatusFor(db: DB, connectionId: string): AiStatus {
  const c = db
    .prepare(
      `SELECT c.owner_id, c.ai_enabled, c.archived_at, u.ai_allowed
       FROM connections c LEFT JOIN panel_users u ON u.id = c.owner_id WHERE c.id = ?`,
    )
    .get(connectionId) as
    | { owner_id: number | null; ai_enabled: number; archived_at: string | null; ai_allowed: number | null }
    | undefined;
  if (!c) return { active: false, owner: null, reason: 'sin_numero' };
  const owner = c.owner_id;
  if (c.archived_at) return { active: false, owner, reason: 'archivado' };
  if (owner !== null && c.ai_allowed !== 1) return { active: false, owner, reason: 'sin_permiso' };
  const settings = getAiSettings(db, owner);
  if (!settings.enabled) return { active: false, owner, reason: 'apagada' };
  if (c.ai_enabled !== 1) return { active: false, owner, reason: 'no_marcado' };
  return { active: true, owner, dailyLimit: settings.dailyLimit };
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
