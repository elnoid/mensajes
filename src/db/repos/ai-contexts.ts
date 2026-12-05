import { createHash } from 'node:crypto';
import { type DB } from '../database.js';
import type { FlowOwner } from './flows.js';

/**
 * Contextos de la IA: texto libre de la cuenta que la IA usa como «información del negocio».
 * Son de la cuenta (`owner_id`; null = números sin dueña), como los flujos, y tienen versiones (una
 * sola activa). `flow_name` null = contexto general de la cuenta; con nombre = contexto propio de ese
 * flujo. Un flujo sin contexto propio activo usa el general. El texto se guarda con sus variables
 * sin reemplazar (p. ej. `{{banco}}`): los datos bancarios nunca entran a la base.
 */
export type AiContextRow = {
  id: number;
  owner_id: number | null;
  /** null = contexto general de la cuenta. */
  flow_name: string | null;
  version: number;
  text: string;
  hash: string;
  active: number;
  /** De dónde salió la versión: un archivo prompts/<nombre>.md o una edición en el panel. */
  source: 'archivo' | 'panel';
  created_by: number | null;
  created_at: string;
};

/** null = contexto general de la cuenta. */
export type AiContextScope = string | null;

export function aiContextHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function getAiContextById(db: DB, id: number): AiContextRow | undefined {
  return db.prepare('SELECT * FROM ai_contexts WHERE id = ?').get(id) as AiContextRow | undefined;
}

export function getActiveAiContext(db: DB, owner: FlowOwner, flowName: AiContextScope): AiContextRow | undefined {
  return db
    .prepare('SELECT * FROM ai_contexts WHERE owner_id IS ? AND flow_name IS ? AND active = 1')
    .get(owner, flowName) as AiContextRow | undefined;
}

export function getAiContextVersion(db: DB, owner: FlowOwner, flowName: AiContextScope, version: number): AiContextRow | undefined {
  return db
    .prepare('SELECT * FROM ai_contexts WHERE owner_id IS ? AND flow_name IS ? AND version = ?')
    .get(owner, flowName, version) as AiContextRow | undefined;
}

export function listAiContextVersions(db: DB, owner: FlowOwner, flowName: AiContextScope): AiContextRow[] {
  return db
    .prepare('SELECT * FROM ai_contexts WHERE owner_id IS ? AND flow_name IS ? ORDER BY version DESC')
    .all(owner, flowName) as AiContextRow[];
}

/** Flujos de la cuenta que hoy usan un contexto propio (tienen una versión activa). */
export function listFlowsWithOwnAiContext(db: DB, owner: FlowOwner): string[] {
  return (
    db
      .prepare('SELECT flow_name FROM ai_contexts WHERE owner_id IS ? AND flow_name IS NOT NULL AND active = 1 ORDER BY flow_name')
      .all(owner) as { flow_name: string }[]
  ).map((r) => r.flow_name);
}

function insertVersion(
  db: DB,
  owner: FlowOwner,
  flowName: AiContextScope,
  text: string,
  source: 'archivo' | 'panel',
  createdBy: number | null,
): AiContextRow {
  const max = db
    .prepare('SELECT COALESCE(MAX(version), 0) v FROM ai_contexts WHERE owner_id IS ? AND flow_name IS ?')
    .get(owner, flowName) as { v: number };
  db.prepare('UPDATE ai_contexts SET active = 0 WHERE owner_id IS ? AND flow_name IS ?').run(owner, flowName);
  const info = db
    .prepare(
      `INSERT INTO ai_contexts (owner_id, flow_name, version, text, hash, active, source, created_by)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(owner, flowName, max.v + 1, text, aiContextHash(text), source, createdBy);
  return getAiContextById(db, Number(info.lastInsertRowid))!;
}

/** Guarda una edición del panel como versión nueva y activa (igual a la activa: devuelve null). */
export function savePanelAiContext(
  db: DB,
  owner: FlowOwner,
  flowName: AiContextScope,
  text: string,
  userId: number,
): AiContextRow | null {
  return db.transaction(() => {
    if (getActiveAiContext(db, owner, flowName)?.hash === aiContextHash(text)) return null;
    return insertVersion(db, owner, flowName, text, 'panel', userId);
  })();
}

/**
 * Importa el texto de un archivo (prompts/<nombre>.md). Si es igual a la versión activa o a la última
 * importada de archivo, no hace nada (se respeta una edición del panel); si el archivo cambió, entra
 * como versión nueva y activa. `replacedPanel`: el archivo reemplazó una edición del panel.
 */
export function syncAiContextFromFile(
  db: DB,
  owner: FlowOwner,
  flowName: AiContextScope,
  text: string,
): { row: AiContextRow; created: boolean; replacedPanel: boolean } {
  return db.transaction(() => {
    const hash = aiContextHash(text);
    const active = getActiveAiContext(db, owner, flowName);
    const lastFile = db
      .prepare(
        `SELECT * FROM ai_contexts WHERE owner_id IS ? AND flow_name IS ? AND source = 'archivo' ORDER BY version DESC LIMIT 1`,
      )
      .get(owner, flowName) as AiContextRow | undefined;
    if (active && (active.hash === hash || lastFile?.hash === hash)) return { row: active, created: false, replacedPanel: false };
    const row = insertVersion(db, owner, flowName, text, 'archivo', null);
    return { row, created: true, replacedPanel: active?.source === 'panel' };
  })();
}

/** Vuelve a activar una versión anterior. */
export function activateAiContextVersion(
  db: DB,
  owner: FlowOwner,
  flowName: AiContextScope,
  version: number,
): AiContextRow | undefined {
  return db.transaction(() => {
    const row = getAiContextVersion(db, owner, flowName, version);
    if (!row) return undefined;
    db.prepare('UPDATE ai_contexts SET active = 0 WHERE owner_id IS ? AND flow_name IS ?').run(owner, flowName);
    db.prepare('UPDATE ai_contexts SET active = 1 WHERE id = ?').run(row.id);
    return getAiContextById(db, row.id);
  })();
}

/**
 * «Usar el contexto general» en un flujo: deja su contexto propio sin versión activa (las versiones
 * quedan para volver a activarlas). No aplica al contexto general.
 */
export function useGeneralAiContext(db: DB, owner: FlowOwner, flowName: string): void {
  db.prepare('UPDATE ai_contexts SET active = 0 WHERE owner_id IS ? AND flow_name = ?').run(owner, flowName);
}

export type EffectiveAiContext = { row: AiContextRow; from: 'flujo' | 'general' };

/**
 * Contexto que usa la IA para una clienta: el propio del flujo en que va (si tiene uno activo) o, si
 * no, el general de la cuenta. Sin flujo: el general. null si la cuenta no tiene ninguno.
 */
export function effectiveAiContext(db: DB, owner: FlowOwner, flowName: string | null): EffectiveAiContext | null {
  const own = flowName ? getActiveAiContext(db, owner, flowName) : undefined;
  if (own) return { row: own, from: 'flujo' };
  const general = getActiveAiContext(db, owner, null);
  return general ? { row: general, from: 'general' } : null;
}

/**
 * Al pasar un número a otra cuenta, la IA de cada flujo acompaña al flujo (ver moveFlowsWithNumber):
 * `move` lleva todas las versiones del contexto propio y los momentos apagados; `copy` (el flujo
 * también funciona en otros números de la cuenta anterior) copia la versión activa y los momentos.
 * Si la cuenta nueva ya tenía filas con ese nombre, las versiones que llegan se numeran después.
 */
export function carryFlowAi(db: DB, from: FlowOwner, name: string, to: FlowOwner, newName: string, mode: 'move' | 'copy'): void {
  const rows = (
    mode === 'move' ? listAiContextVersions(db, from, name).reverse() : [getActiveAiContext(db, from, name)].filter((r) => r !== undefined)
  ) as AiContextRow[];
  if (rows.length > 0) {
    const max = (
      db.prepare('SELECT COALESCE(MAX(version), 0) v FROM ai_contexts WHERE owner_id IS ? AND flow_name IS ?').get(to, newName) as { v: number }
    ).v;
    const anyActive = rows.some((r) => r.active === 1);
    if (anyActive) db.prepare('UPDATE ai_contexts SET active = 0 WHERE owner_id IS ? AND flow_name IS ?').run(to, newName);
    rows.forEach((r, i) => {
      db.prepare(
        `INSERT INTO ai_contexts (owner_id, flow_name, version, text, hash, active, source, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(to, newName, max + i + 1, r.text, r.hash, r.active, r.source, r.created_by, r.created_at);
    });
    if (mode === 'move') db.prepare('DELETE FROM ai_contexts WHERE owner_id IS ? AND flow_name IS ?').run(from, name);
  }
  const stages = db.prepare('SELECT stage FROM ai_stages_off WHERE owner_id IS ? AND flow_name IS ?').all(from, name) as { stage: string }[];
  for (const s of stages) {
    db.prepare('INSERT OR IGNORE INTO ai_stages_off (owner_id, flow_name, stage) VALUES (?, ?, ?)').run(to, newName, s.stage);
  }
  if (mode === 'move') db.prepare('DELETE FROM ai_stages_off WHERE owner_id IS ? AND flow_name IS ?').run(from, name);
}

/** La cuenta que recibe un número copia el contexto general de la anterior si no tiene uno (como el banco). */
export function adoptGeneralAiContext(db: DB, from: FlowOwner, to: FlowOwner): boolean {
  if (getActiveAiContext(db, to, null)) return false;
  const general = getActiveAiContext(db, from, null);
  if (!general) return false;
  insertVersion(db, to, null, general.text, general.source, general.created_by);
  return true;
}
