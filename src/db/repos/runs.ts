import { type DB, nowIso } from '../database.js';

export const ACTIVE_RUN_STATUSES = ['running', 'waiting_reply', 'waiting_payment', 'asking_when'] as const;
export type ActiveRunStatus = (typeof ACTIVE_RUN_STATUSES)[number];
export type FinalRunStatus = 'paid' | 'lost' | 'completed' | 'cancelled';
export type RunStatus = ActiveRunStatus | FinalRunStatus;

export type FlowRunRow = {
  id: number;
  connection_id: string;
  contact_id: number;
  flow_id: number;
  flow_version: number;
  current_sequence: string | null;
  current_step: string | null;
  status: RunStatus;
  end_reason: string | null;
  started_at: string;
  ended_at: string | null;
};

const ACTIVE_SQL = `status IN (${ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(', ')})`;

export function isActiveStatus(status: RunStatus): status is ActiveRunStatus {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(status);
}

export function createRun(
  db: DB,
  r: { connectionId: string; contactId: number; flowId: number; flowVersion: number; sequence: string; at: Date },
): FlowRunRow {
  const info = db
    .prepare(
      `INSERT INTO flow_runs (connection_id, contact_id, flow_id, flow_version, current_sequence, status, started_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?)`,
    )
    .run(r.connectionId, r.contactId, r.flowId, r.flowVersion, r.sequence, nowIso(r.at));
  return getRun(db, r.connectionId, Number(info.lastInsertRowid))!;
}

export function getRun(db: DB, connectionId: string, id: number): FlowRunRow | undefined {
  return db.prepare('SELECT * FROM flow_runs WHERE connection_id = ? AND id = ?').get(connectionId, id) as
    | FlowRunRow
    | undefined;
}

export function getActiveRun(db: DB, connectionId: string, contactId: number): FlowRunRow | undefined {
  return db
    .prepare(`SELECT * FROM flow_runs WHERE connection_id = ? AND contact_id = ? AND ${ACTIVE_SQL}`)
    .get(connectionId, contactId) as FlowRunRow | undefined;
}

export function listRuns(db: DB, connectionId: string, contactId?: number): FlowRunRow[] {
  if (contactId === undefined) {
    return db.prepare('SELECT * FROM flow_runs WHERE connection_id = ? ORDER BY id').all(connectionId) as FlowRunRow[];
  }
  return db
    .prepare('SELECT * FROM flow_runs WHERE connection_id = ? AND contact_id = ? ORDER BY id')
    .all(connectionId, contactId) as FlowRunRow[];
}

/** Actualiza estado y posición de una ejecución activa. Devuelve false si ya no estaba activa. */
export function updateRun(
  db: DB,
  connectionId: string,
  id: number,
  fields: { status?: ActiveRunStatus; sequence?: string; step?: string | null },
): boolean {
  const info = db
    .prepare(
      `UPDATE flow_runs SET status = COALESCE(?, status), current_sequence = COALESCE(?, current_sequence),
       current_step = CASE WHEN ? THEN ? ELSE current_step END
       WHERE connection_id = ? AND id = ? AND ${ACTIVE_SQL}`,
    )
    .run(
      fields.status ?? null,
      fields.sequence ?? null,
      fields.step !== undefined ? 1 : 0,
      fields.step ?? null,
      connectionId,
      id,
    );
  return info.changes > 0;
}

/** Cierra una ejecución activa. Devuelve false si ya estaba cerrada. */
export function endRun(
  db: DB,
  connectionId: string,
  id: number,
  status: FinalRunStatus,
  reason: string,
  at: Date,
): boolean {
  const info = db
    .prepare(
      `UPDATE flow_runs SET status = ?, end_reason = ?, ended_at = ? WHERE connection_id = ? AND id = ? AND ${ACTIVE_SQL}`,
    )
    .run(status, reason, nowIso(at), connectionId, id);
  return info.changes > 0;
}

/** Última ejecución del contacto (activa o terminada). */
export function lastRun(db: DB, connectionId: string, contactId: number): FlowRunRow | undefined {
  return db
    .prepare('SELECT * FROM flow_runs WHERE connection_id = ? AND contact_id = ? ORDER BY id DESC LIMIT 1')
    .get(connectionId, contactId) as FlowRunRow | undefined;
}

/** Reabre una ejecución que terminó sin pago (p. ej. se cortó por la pausa). Devuelve false si no se pudo. */
export function reopenRun(db: DB, connectionId: string, id: number): boolean {
  const info = db
    .prepare(
      `UPDATE flow_runs SET status = 'waiting_payment', end_reason = NULL, ended_at = NULL
       WHERE connection_id = ? AND id = ? AND status IN ('lost', 'completed', 'cancelled')`,
    )
    .run(connectionId, id);
  return info.changes > 0;
}
