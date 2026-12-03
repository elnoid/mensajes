import { type DB } from '../database.js';

export type FlowRow = {
  id: number;
  connection_id: string;
  name: string;
  version: number;
  definition_json: string;
  hash: string;
  active: number;
  created_at: string;
  /** De dónde salió la versión: el archivo flows/<nombre>.json o una edición en el panel. */
  source: 'archivo' | 'panel';
  created_by: number | null;
};

/**
 * Guarda la definición de un flujo como versión activa. Si la versión activa ya tiene el mismo
 * hash no hace nada; si cambió, crea una versión nueva y desactiva las anteriores.
 */
export function upsertFlowVersion(
  db: DB,
  connectionId: string,
  name: string,
  definitionJson: string,
  hash: string,
): FlowRow {
  return db.transaction((): FlowRow => {
    const active = getActiveFlow(db, connectionId, name);
    if (active?.hash === hash) return active;
    const max = db
      .prepare('SELECT COALESCE(MAX(version), 0) v FROM flows WHERE connection_id = ? AND name = ?')
      .get(connectionId, name) as { v: number };
    db.prepare('UPDATE flows SET active = 0 WHERE connection_id = ? AND name = ?').run(connectionId, name);
    const info = db
      .prepare(
        'INSERT INTO flows (connection_id, name, version, definition_json, hash, active) VALUES (?, ?, ?, ?, ?, 1)',
      )
      .run(connectionId, name, max.v + 1, definitionJson, hash);
    return getFlow(db, connectionId, Number(info.lastInsertRowid))!;
  })();
}

export function getFlow(db: DB, connectionId: string, id: number): FlowRow | undefined {
  return db.prepare('SELECT * FROM flows WHERE connection_id = ? AND id = ?').get(connectionId, id) as
    | FlowRow
    | undefined;
}

export function getActiveFlow(db: DB, connectionId: string, name: string): FlowRow | undefined {
  return db
    .prepare('SELECT * FROM flows WHERE connection_id = ? AND name = ? AND active = 1')
    .get(connectionId, name) as FlowRow | undefined;
}

function insertVersion(
  db: DB,
  connectionId: string,
  name: string,
  definitionJson: string,
  hash: string,
  source: 'archivo' | 'panel',
  createdBy: number | null,
): FlowRow {
  const max = db
    .prepare('SELECT COALESCE(MAX(version), 0) v FROM flows WHERE connection_id = ? AND name = ?')
    .get(connectionId, name) as { v: number };
  db.prepare('UPDATE flows SET active = 0 WHERE connection_id = ? AND name = ?').run(connectionId, name);
  const info = db
    .prepare(
      `INSERT INTO flows (connection_id, name, version, definition_json, hash, active, source, created_by)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(connectionId, name, max.v + 1, definitionJson, hash, source, createdBy);
  return getFlow(db, connectionId, Number(info.lastInsertRowid))!;
}

/**
 * Al arrancar: si flows/<nombre>.json cambió desde la última vez que se importó (p. ej. tras un
 * git pull), se guarda como versión nueva y activa. Si no cambió, se respeta la versión activa,
 * aunque venga de una edición en el panel. `replacedPanel`: el archivo reemplazó una edición del panel.
 */
export function syncFlowFromFile(
  db: DB,
  connectionId: string,
  name: string,
  definitionJson: string,
  hash: string,
): { row: FlowRow; replacedPanel: boolean } {
  return db.transaction(() => {
    const active = getActiveFlow(db, connectionId, name);
    const lastFile = db
      .prepare(
        `SELECT * FROM flows WHERE connection_id = ? AND name = ? AND source = 'archivo' ORDER BY version DESC LIMIT 1`,
      )
      .get(connectionId, name) as FlowRow | undefined;
    if (active && (active.hash === hash || lastFile?.hash === hash)) return { row: active, replacedPanel: false };
    const row = insertVersion(db, connectionId, name, definitionJson, hash, 'archivo', null);
    return { row, replacedPanel: active?.source === 'panel' };
  })();
}

/** Guarda una edición del panel como versión nueva y activa (sin cambios: devuelve null). */
export function savePanelFlowVersion(
  db: DB,
  connectionId: string,
  name: string,
  definitionJson: string,
  hash: string,
  userId: number,
): FlowRow | null {
  return db.transaction(() => {
    if (getActiveFlow(db, connectionId, name)?.hash === hash) return null;
    return insertVersion(db, connectionId, name, definitionJson, hash, 'panel', userId);
  })();
}

/** Vuelve a activar una versión anterior (las ejecuciones en curso siguen con la suya). */
export function activateFlowVersion(db: DB, connectionId: string, name: string, version: number): FlowRow | undefined {
  return db.transaction(() => {
    const row = getFlowVersion(db, connectionId, name, version);
    if (!row) return undefined;
    db.prepare('UPDATE flows SET active = 0 WHERE connection_id = ? AND name = ?').run(connectionId, name);
    db.prepare('UPDATE flows SET active = 1 WHERE id = ?').run(row.id);
    return getFlow(db, connectionId, row.id);
  })();
}

export function getFlowVersion(db: DB, connectionId: string, name: string, version: number): FlowRow | undefined {
  return db
    .prepare('SELECT * FROM flows WHERE connection_id = ? AND name = ? AND version = ?')
    .get(connectionId, name, version) as FlowRow | undefined;
}

export function listFlowVersions(db: DB, connectionId: string, name: string): FlowRow[] {
  return db
    .prepare('SELECT * FROM flows WHERE connection_id = ? AND name = ? ORDER BY version DESC')
    .all(connectionId, name) as FlowRow[];
}

/** Flujos creados en el panel (ninguna versión vino de un archivo): el motor los carga además de los de config.json. */
export function listPanelOnlyFlowNames(db: DB, connectionId: string): string[] {
  return (
    db
      .prepare(
        `SELECT name FROM flows WHERE connection_id = ? GROUP BY name
         HAVING SUM(source = 'archivo') = 0 AND SUM(active) = 1 ORDER BY MIN(id)`,
      )
      .all(connectionId) as { name: string }[]
  ).map((r) => r.name);
}

export function listFlowNames(db: DB, connectionId: string): string[] {
  return (
    db.prepare('SELECT DISTINCT name FROM flows WHERE connection_id = ? ORDER BY name').all(connectionId) as {
      name: string;
    }[]
  ).map((r) => r.name);
}
