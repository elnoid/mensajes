import { type DB, nowIso } from '../database.js';

/** Selección pendiente en el chat "Yo" (p. ej. lista de #pausa esperando un número). */
export type PendingCommand = { command: string; contactIds: number[]; expiresAt: Date };

export function setPendingCommand(db: DB, connectionId: string, p: PendingCommand): void {
  db.prepare(
    `INSERT INTO pending_commands (connection_id, command, options_json, expires_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (connection_id) DO UPDATE SET
       command = excluded.command, options_json = excluded.options_json, expires_at = excluded.expires_at`,
  ).run(connectionId, p.command, JSON.stringify(p.contactIds), nowIso(p.expiresAt));
}

/** Devuelve la selección pendiente si no venció. */
export function getPendingCommand(db: DB, connectionId: string, now: Date): PendingCommand | undefined {
  const row = db
    .prepare('SELECT * FROM pending_commands WHERE connection_id = ? AND expires_at > ?')
    .get(connectionId, nowIso(now)) as { command: string; options_json: string; expires_at: string } | undefined;
  if (!row) return undefined;
  return { command: row.command, contactIds: JSON.parse(row.options_json) as number[], expiresAt: new Date(row.expires_at) };
}

export function clearPendingCommand(db: DB, connectionId: string): void {
  db.prepare('DELETE FROM pending_commands WHERE connection_id = ?').run(connectionId);
}
