import { type DB } from '../database.js';

export type FlowRow = {
  id: number;
  connection_id: string;
  name: string;
  version: number;
  definition_json: string;
  hash: string;
  active: number;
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
