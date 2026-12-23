import { type DB, nowIso } from '../database.js';

export type JobKind = 'step' | 'wait_timeout' | 'followup' | 'ai_reply';
export type QuietPolicy = 'always' | 'defer';
export type JobStatus = 'pending' | 'running' | 'done' | 'cancelled' | 'discarded' | 'expired' | 'failed';

export type JobRow = {
  id: number;
  connection_id: string;
  contact_id: number;
  flow_run_id: number | null;
  kind: JobKind;
  step_id: string | null;
  run_at: string;
  quiet_policy: QuietPolicy;
  payload_json: string;
  status: JobStatus;
  attempts: number;
  last_error: string | null;
  dedupe_key: string;
};

export type NewJob = {
  connectionId: string;
  contactId: number;
  flowRunId: number | null;
  kind: JobKind;
  stepId?: string | null;
  runAt: Date;
  quietPolicy: QuietPolicy;
  payload?: unknown;
  dedupeKey: string;
};

/** Agenda un job. Idempotente por dedupe_key: si ya existía devuelve undefined. */
export function insertJob(db: DB, j: NewJob): number | undefined {
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO scheduled_jobs
       (connection_id, contact_id, flow_run_id, kind, step_id, run_at, quiet_policy, payload_json, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      j.connectionId,
      j.contactId,
      j.flowRunId,
      j.kind,
      j.stepId ?? null,
      nowIso(j.runAt),
      j.quietPolicy,
      JSON.stringify(j.payload ?? {}),
      j.dedupeKey,
    );
  return info.changes > 0 ? Number(info.lastInsertRowid) : undefined;
}

export function getJob(db: DB, connectionId: string, id: number): JobRow | undefined {
  return db.prepare('SELECT * FROM scheduled_jobs WHERE connection_id = ? AND id = ?').get(connectionId, id) as
    | JobRow
    | undefined;
}

export function listDueJobs(db: DB, connectionId: string, now: Date, limit = 50): JobRow[] {
  return db
    .prepare(
      `SELECT * FROM scheduled_jobs WHERE status = 'pending' AND run_at <= ? AND connection_id = ?
       ORDER BY run_at, id LIMIT ?`,
    )
    .all(nowIso(now), connectionId, limit) as JobRow[];
}

export function nextPendingRunAt(db: DB, connectionId: string): Date | null {
  const row = db
    .prepare(`SELECT MIN(run_at) t FROM scheduled_jobs WHERE status = 'pending' AND connection_id = ?`)
    .get(connectionId) as { t: string | null };
  return row.t ? new Date(row.t) : null;
}

export function listJobs(db: DB, connectionId: string, filter: { runId?: number; status?: JobStatus } = {}): JobRow[] {
  return db
    .prepare(
      `SELECT * FROM scheduled_jobs WHERE connection_id = ?
       AND (? IS NULL OR flow_run_id = ?) AND (? IS NULL OR status = ?) ORDER BY run_at, id`,
    )
    .all(connectionId, filter.runId ?? null, filter.runId ?? null, filter.status ?? null, filter.status ?? null) as JobRow[];
}

/** Toma un job vencido para ejecutarlo. Solo uno gana aunque se llame dos veces; si lo movieron a más tarde, no se toma. */
export function claimJob(db: DB, connectionId: string, id: number, at: Date): boolean {
  const info = db
    .prepare(
      `UPDATE scheduled_jobs SET status = 'running', attempts = attempts + 1, updated_at = ?
       WHERE connection_id = ? AND id = ? AND status = 'pending' AND run_at <= ?`,
    )
    .run(nowIso(at), connectionId, id, nowIso(at));
  return info.changes > 0;
}

export function finishJob(
  db: DB,
  connectionId: string,
  id: number,
  status: Exclude<JobStatus, 'pending' | 'running'>,
  at: Date,
  error?: string,
): void {
  db.prepare(
    `UPDATE scheduled_jobs SET status = ?, last_error = COALESCE(?, last_error), updated_at = ?
     WHERE connection_id = ? AND id = ?`,
  ).run(status, error ?? null, nowIso(at), connectionId, id);
}

/** Devuelve un job a pendiente (reintento) con nueva hora. */
export function retryJob(db: DB, connectionId: string, id: number, runAt: Date, error: string, at: Date): void {
  db.prepare(
    `UPDATE scheduled_jobs SET status = 'pending', run_at = ?, last_error = ?, updated_at = ?
     WHERE connection_id = ? AND id = ?`,
  ).run(nowIso(runAt), error, nowIso(at), connectionId, id);
}

/** Cancela un job pendiente. Devuelve false si ya no estaba pendiente (p. ej. ya se estaba ejecutando). */
export function cancelJob(db: DB, connectionId: string, id: number, at: Date): boolean {
  const info = db
    .prepare(
      `UPDATE scheduled_jobs SET status = 'cancelled', updated_at = ?
       WHERE connection_id = ? AND id = ? AND status = 'pending'`,
    )
    .run(nowIso(at), connectionId, id);
  return info.changes > 0;
}

/** Cancela los jobs pendientes de una ejecución (todos o solo de ciertos tipos). Devuelve cuántos. */
export function cancelRunJobs(db: DB, connectionId: string, runId: number, at: Date, kinds?: JobKind[]): number {
  const kindSql = kinds ? `AND kind IN (${kinds.map(() => '?').join(', ')})` : '';
  const info = db
    .prepare(
      `UPDATE scheduled_jobs SET status = 'cancelled', updated_at = ?
       WHERE connection_id = ? AND flow_run_id = ? AND status = 'pending' ${kindSql}`,
    )
    .run(nowIso(at), connectionId, runId, ...(kinds ?? []));
  return info.changes;
}

/**
 * Tras un reinicio del proceso: los jobs que quedaron "running" vuelven a pendiente para
 * reintentarse (preferimos un posible duplicado a perder un envío). Devuelve cuántos.
 */
export function resetStuckJobs(db: DB, connectionId: string, at: Date): number {
  const info = db
    .prepare(
      `UPDATE scheduled_jobs SET status = 'pending', last_error = 'interrumpido por reinicio', updated_at = ?
       WHERE connection_id = ? AND status = 'running'`,
    )
    .run(nowIso(at), connectionId);
  return info.changes;
}

/** Mueve un job tomado a otra hora sin contarlo como intento (p. ej. cayó en horario de silencio). */
export function rescheduleJob(db: DB, connectionId: string, id: number, runAt: Date, at: Date): void {
  db.prepare(
    `UPDATE scheduled_jobs SET status = 'pending', run_at = ?, attempts = MAX(attempts - 1, 0), updated_at = ?
     WHERE connection_id = ? AND id = ?`,
  ).run(nowIso(runAt), nowIso(at), connectionId, id);
}

/** Pendientes de un contacto de cierto tipo (p. ej. la respuesta de la IA que se está agrupando). */
export function listPendingForContact(db: DB, connectionId: string, contactId: number, kind: JobKind): JobRow[] {
  return db
    .prepare(
      `SELECT * FROM scheduled_jobs WHERE connection_id = ? AND contact_id = ? AND kind = ? AND status = 'pending'
       ORDER BY run_at, id`,
    )
    .all(connectionId, contactId, kind) as JobRow[];
}

/** Cambia la hora de un job pendiente (agrupar mensajes seguidos). Devuelve false si ya no estaba pendiente. */
export function moveJob(db: DB, connectionId: string, id: number, runAt: Date, at: Date): boolean {
  const info = db
    .prepare(
      `UPDATE scheduled_jobs SET run_at = ?, updated_at = ? WHERE connection_id = ? AND id = ? AND status = 'pending'`,
    )
    .run(nowIso(runAt), nowIso(at), connectionId, id);
  return info.changes > 0;
}

/** Cambia los datos de un job (p. ej. la respuesta de la IA que quedó para el final de la secuencia). */
export function setJobPayload(db: DB, connectionId: string, id: number, payload: unknown): void {
  db.prepare('UPDATE scheduled_jobs SET payload_json = ? WHERE connection_id = ? AND id = ?').run(JSON.stringify(payload), connectionId, id);
}
