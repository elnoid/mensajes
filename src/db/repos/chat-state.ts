import { type DB, nowIso } from '../database.js';

export type ChatStateRow = {
  connection_id: string;
  contact_id: number;
  paused_until: string | null;
  paused_by: string | null;
};

export function getChatState(db: DB, connectionId: string, contactId: number): ChatStateRow | undefined {
  return db
    .prepare('SELECT * FROM chat_state WHERE connection_id = ? AND contact_id = ?')
    .get(connectionId, contactId) as ChatStateRow | undefined;
}

/** true si el chat está pausado en `now` (la pausa expira sola al pasar paused_until). */
export function isPaused(db: DB, connectionId: string, contactId: number, now: Date): boolean {
  const until = getChatState(db, connectionId, contactId)?.paused_until;
  return Boolean(until && until > nowIso(now));
}

export function setPause(db: DB, connectionId: string, contactId: number, until: Date, by: string, at: Date): void {
  db.prepare(
    `INSERT INTO chat_state (connection_id, contact_id, paused_until, paused_by, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (connection_id, contact_id) DO UPDATE SET
       paused_until = excluded.paused_until, paused_by = excluded.paused_by, updated_at = excluded.updated_at`,
  ).run(connectionId, contactId, nowIso(until), by, nowIso(at));
}

export function clearPause(db: DB, connectionId: string, contactId: number, at: Date): void {
  db.prepare(
    `UPDATE chat_state SET paused_until = NULL, paused_by = NULL, updated_at = ? WHERE connection_id = ? AND contact_id = ?`,
  ).run(nowIso(at), connectionId, contactId);
}
