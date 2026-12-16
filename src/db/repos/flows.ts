import { createHash } from 'node:crypto';
import { type DB } from '../database.js';
import { carryFlowAi } from './ai-contexts.js';

/**
 * Flujos de la cuenta. Cada flujo es de una cuenta del panel (`owner_id`; null = el grupo de los
 * números sin dueña), tiene versiones (`UNIQUE (owner, name, version)`, una sola activa) y una lista
 * de números donde funciona (`flow_targets`). Las ejecuciones (`flow_runs`) siguen guardando en qué
 * número ocurrió cada conversación.
 */
export type FlowOwner = number | null;

export type FlowRow = {
  id: number;
  owner_id: number | null;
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

export function getFlowById(db: DB, id: number): FlowRow | undefined {
  return db.prepare('SELECT * FROM flows WHERE id = ?').get(id) as FlowRow | undefined;
}

export function getActiveFlow(db: DB, owner: FlowOwner, name: string): FlowRow | undefined {
  return db.prepare('SELECT * FROM flows WHERE owner_id IS ? AND name = ? AND active = 1').get(owner, name) as
    | FlowRow
    | undefined;
}

export function getFlowVersion(db: DB, owner: FlowOwner, name: string, version: number): FlowRow | undefined {
  return db.prepare('SELECT * FROM flows WHERE owner_id IS ? AND name = ? AND version = ?').get(owner, name, version) as
    | FlowRow
    | undefined;
}

export function listFlowVersions(db: DB, owner: FlowOwner, name: string): FlowRow[] {
  return db.prepare('SELECT * FROM flows WHERE owner_id IS ? AND name = ? ORDER BY version DESC').all(owner, name) as FlowRow[];
}

/** Nombres de los flujos de la cuenta. */
export function listFlowNames(db: DB, owner: FlowOwner): string[] {
  return (db.prepare('SELECT DISTINCT name FROM flows WHERE owner_id IS ? ORDER BY name').all(owner) as { name: string }[]).map(
    (r) => r.name,
  );
}

function insertVersion(
  db: DB,
  owner: FlowOwner,
  name: string,
  definitionJson: string,
  hash: string,
  source: 'archivo' | 'panel',
  createdBy: number | null,
): FlowRow {
  const max = db.prepare('SELECT COALESCE(MAX(version), 0) v FROM flows WHERE owner_id IS ? AND name = ?').get(owner, name) as {
    v: number;
  };
  db.prepare('UPDATE flows SET active = 0 WHERE owner_id IS ? AND name = ?').run(owner, name);
  const info = db
    .prepare(
      `INSERT INTO flows (owner_id, name, version, definition_json, hash, active, source, created_by)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(owner, name, max.v + 1, definitionJson, hash, source, createdBy);
  return getFlowById(db, Number(info.lastInsertRowid))!;
}

/**
 * Guarda la definición como versión activa. Si la activa ya tiene el mismo hash no hace nada; si
 * cambió, crea una versión nueva. (Para tests y scripts: no toca los números donde funciona.)
 */
export function upsertFlowVersion(db: DB, owner: FlowOwner, name: string, definitionJson: string, hash: string): FlowRow {
  return db.transaction((): FlowRow => {
    const active = getActiveFlow(db, owner, name);
    if (active?.hash === hash) return active;
    return insertVersion(db, owner, name, definitionJson, hash, 'archivo', null);
  })();
}

/**
 * Al arrancar un número cuyo config.json lista el flujo: si flows/<nombre>.json cambió desde la
 * última importación (p. ej. tras un git pull), se guarda como versión nueva y activa de la cuenta;
 * si no cambió, se respeta la versión activa aunque venga del panel. Además el flujo queda marcado
 * en ese número. `replacedPanel`: el archivo reemplazó una edición del panel.
 */
export function syncFlowFromFile(
  db: DB,
  owner: FlowOwner,
  connectionId: string,
  name: string,
  definitionJson: string,
  hash: string,
  /** El mismo archivo con "enabled": false: se usa si el flujo está apagado, para que el archivo no lo encienda. */
  off?: { json: string; hash: string },
): { row: FlowRow; replacedPanel: boolean; keptOff: boolean } {
  return db.transaction(() => {
    addFlowTarget(db, owner, name, connectionId);
    const active = getActiveFlow(db, owner, name);
    const lastFile = db
      .prepare(`SELECT * FROM flows WHERE owner_id IS ? AND name = ? AND source = 'archivo' ORDER BY version DESC LIMIT 1`)
      .get(owner, name) as FlowRow | undefined;
    const known = [hash, off?.hash].filter(Boolean);
    if (active && (known.includes(active.hash) || (lastFile && known.includes(lastFile.hash)))) {
      return { row: active, replacedPanel: false, keptOff: false };
    }
    // Un flujo apagado (en el panel o en su versión anterior) sigue apagado aunque cambie el archivo.
    const wasOff = active ? (JSON.parse(active.definition_json) as { enabled?: boolean }).enabled === false : false;
    const keptOff = Boolean(wasOff && off && off.hash !== hash);
    const row = keptOff
      ? insertVersion(db, owner, name, off!.json, off!.hash, 'archivo', null)
      : insertVersion(db, owner, name, definitionJson, hash, 'archivo', null);
    return { row, replacedPanel: active?.source === 'panel', keptOff };
  })();
}

/** Guarda una edición del panel como versión nueva y activa (sin cambios: devuelve null). */
export function savePanelFlowVersion(
  db: DB,
  owner: FlowOwner,
  name: string,
  definitionJson: string,
  hash: string,
  userId: number,
): FlowRow | null {
  return db.transaction(() => {
    if (getActiveFlow(db, owner, name)?.hash === hash) return null;
    return insertVersion(db, owner, name, definitionJson, hash, 'panel', userId);
  })();
}

/** Vuelve a activar una versión anterior (las ejecuciones en curso siguen con la suya). */
export function activateFlowVersion(db: DB, owner: FlowOwner, name: string, version: number): FlowRow | undefined {
  return db.transaction(() => {
    const row = getFlowVersion(db, owner, name, version);
    if (!row) return undefined;
    db.prepare('UPDATE flows SET active = 0 WHERE owner_id IS ? AND name = ?').run(owner, name);
    db.prepare('UPDATE flows SET active = 1 WHERE id = ?').run(row.id);
    return getFlowById(db, row.id);
  })();
}

// ───────────────────────────── dónde funciona ─────────────────────────────

/** Números donde funciona el flujo (incluye números eliminados solo si siguen marcados). */
export function listFlowTargets(db: DB, owner: FlowOwner, name: string): string[] {
  return (
    db
      .prepare('SELECT connection_id FROM flow_targets WHERE owner_id IS ? AND flow_name = ? ORDER BY connection_id')
      .all(owner, name) as { connection_id: string }[]
  ).map((r) => r.connection_id);
}

export function addFlowTarget(db: DB, owner: FlowOwner, name: string, connectionId: string): void {
  db.prepare(
    `INSERT INTO flow_targets (owner_id, flow_name, connection_id) SELECT ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM flow_targets WHERE owner_id IS ? AND flow_name = ? AND connection_id = ?)`,
  ).run(owner, name, connectionId, owner, name, connectionId);
}

/** Reemplaza los números donde funciona el flujo. */
export function setFlowTargets(db: DB, owner: FlowOwner, name: string, connectionIds: string[]): void {
  db.transaction(() => {
    db.prepare('DELETE FROM flow_targets WHERE owner_id IS ? AND flow_name = ?').run(owner, name);
    for (const id of new Set(connectionIds)) addFlowTarget(db, owner, name, id);
  })();
}

/**
 * Versiones activas de los flujos que corren en un número: los de su dueña marcados para él
 * (orden alfabético; si dos comparten una frase, gana el primero).
 */
export function activeFlowsForConnection(db: DB, connectionId: string): FlowRow[] {
  return db
    .prepare(
      `SELECT f.* FROM flows f
       JOIN connections c ON c.id = ?
       JOIN flow_targets t ON t.owner_id IS f.owner_id AND t.flow_name = f.name AND t.connection_id = c.id
       WHERE f.active = 1 AND f.owner_id IS c.owner_id
       ORDER BY f.name`,
    )
    .all(connectionId) as FlowRow[];
}

/** Dueña de un número (null = sin dueña); los flujos que puede usar son los de esa cuenta. */
export function flowOwnerOf(db: DB, connectionId: string): FlowOwner {
  const row = db.prepare('SELECT owner_id FROM connections WHERE id = ?').get(connectionId) as { owner_id: number | null } | undefined;
  return row?.owner_id ?? null;
}

/** Cambia el "name" dentro de la definición guardada (y su hash). */
function renamedDefinition(definitionJson: string, name: string): { json: string; hash: string } {
  const def = JSON.parse(definitionJson) as Record<string, unknown>;
  const json = JSON.stringify({ ...def, name });
  return { json, hash: createHash('sha256').update(json).digest('hex') };
}

/** Nombre libre para la cuenta: el mismo, o "<nombre>_<número>" (y un número más si hace falta). */
function freeFlowName(db: DB, owner: FlowOwner, name: string, connectionId: string): string {
  const taken = (n: string) => Boolean(db.prepare('SELECT 1 FROM flows WHERE owner_id IS ? AND name = ?').get(owner, n));
  if (!taken(name)) return name;
  const base = `${name}_${connectionId.replace(/-/g, '_')}`;
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}_${i}`)) return `${base}_${i}`;
}

/**
 * Al pasar un número a otra cuenta, sus flujos lo acompañan para que el bot siga respondiendo igual:
 * un flujo que solo funcionaba en ese número se mueve con todas sus versiones; uno que también
 * funciona en otros números de la cuenta anterior se copia (su versión activa) para la cuenta nueva.
 * Si la cuenta nueva ya tiene un flujo con ese nombre, el que llega se renombra (salvo que sea idéntico:
 * entonces solo se marca el número en el suyo). La IA del flujo (contexto propio y momentos) lo acompaña
 * (carryFlowAi). Devuelve los nombres con que quedaron en la cuenta nueva.
 */
export function moveFlowsWithNumber(db: DB, connectionId: string, from: FlowOwner, to: FlowOwner): string[] {
  return moveFlowsWithNumberDetail(db, connectionId, from, to).map((m) => m.to);
}

/** Como moveFlowsWithNumber, pero dice con qué nombre llegó cada flujo y si se juntó con uno igual de la cuenta nueva. */
export function moveFlowsWithNumberDetail(
  db: DB,
  connectionId: string,
  from: FlowOwner,
  to: FlowOwner,
): { from: string; to: string; merged: boolean }[] {
  if (from === to) return [];
  return db.transaction((): { from: string; to: string; merged: boolean }[] => {
    const names = (
      db.prepare('SELECT flow_name FROM flow_targets WHERE owner_id IS ? AND connection_id = ? ORDER BY flow_name').all(from, connectionId) as {
        flow_name: string;
      }[]
    ).map((r) => r.flow_name);
    const moved: { from: string; to: string; merged: boolean }[] = [];
    for (const name of names) {
      // La cuenta nueva ya tiene ese mismo flujo (igual contenido): solo se marca también ese número.
      const same = getActiveFlow(db, to, name);
      if (same && same.hash === getActiveFlow(db, from, name)?.hash) {
        db.prepare('DELETE FROM flow_targets WHERE owner_id IS ? AND flow_name = ? AND connection_id = ?').run(from, name, connectionId);
        addFlowTarget(db, to, name, connectionId);
        moved.push({ from: name, to: name, merged: true });
        continue;
      }
      const newName = freeFlowName(db, to, name, connectionId);
      const shared = listFlowTargets(db, from, name).some((c) => c !== connectionId);
      if (!shared) {
        for (const v of listFlowVersions(db, from, name)) {
          const { json, hash } = newName === name ? { json: v.definition_json, hash: v.hash } : renamedDefinition(v.definition_json, newName);
          db.prepare('UPDATE flows SET owner_id = ?, name = ?, definition_json = ?, hash = ? WHERE id = ?').run(to, newName, json, hash, v.id);
        }
        db.prepare('DELETE FROM flow_targets WHERE owner_id IS ? AND flow_name = ?').run(from, name);
        carryFlowAi(db, from, name, to, newName, 'move');
      } else {
        const active = getActiveFlow(db, from, name);
        if (active) {
          const { json, hash } = renamedDefinition(active.definition_json, newName);
          insertVersion(db, to, newName, json, hash, active.source, active.created_by);
        }
        carryFlowAi(db, from, name, to, newName, 'copy');
        db.prepare('DELETE FROM flow_targets WHERE owner_id IS ? AND flow_name = ? AND connection_id = ?').run(from, name, connectionId);
      }
      addFlowTarget(db, to, newName, connectionId);
      moved.push({ from: name, to: newName, merged: false });
    }
    return moved;
  })();
}
