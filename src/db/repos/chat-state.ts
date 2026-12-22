import { type DB, nowIso } from '../database.js';

export type ChatStateRow = {
  connection_id: string;
  contact_id: number;
  paused_until: string | null;
  paused_by: string | null;
  /** Último mensaje que se vio en el panel (id de messages). */
  read_message_id: number | null;
  /** «No requiere respuesta»: hasta esta hora no hay nada pendiente con la clienta. */
  handled_at: string | null;
  /** Nota privada de la dueña (la clienta no la ve). */
  note: string | null;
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

/** Marca el chat como leído hasta su último mensaje. */
export function markChatRead(db: DB, connectionId: string, contactId: number, at: Date): void {
  db.prepare(
    `INSERT INTO chat_state (connection_id, contact_id, read_message_id, updated_at)
     SELECT connection_id, contact_id, MAX(id), ? FROM messages WHERE connection_id = ? AND contact_id = ? GROUP BY connection_id, contact_id
     ON CONFLICT (connection_id, contact_id) DO UPDATE SET read_message_id = excluded.read_message_id
     WHERE COALESCE(chat_state.read_message_id, 0) < excluded.read_message_id`,
  ).run(nowIso(at), connectionId, contactId);
}

/** «No requiere respuesta»: sale de «Te esperan» hasta que la clienta vuelva a escribir. */
export function markChatHandled(db: DB, connectionId: string, contactId: number, at: Date): void {
  db.prepare(
    `INSERT INTO chat_state (connection_id, contact_id, handled_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (connection_id, contact_id) DO UPDATE SET handled_at = excluded.handled_at, updated_at = excluded.updated_at`,
  ).run(connectionId, contactId, nowIso(at), nowIso(at));
}

export function setChatNote(db: DB, connectionId: string, contactId: number, note: string, at: Date): void {
  db.prepare(
    `INSERT INTO chat_state (connection_id, contact_id, note, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (connection_id, contact_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`,
  ).run(connectionId, contactId, note.trim() || null, nowIso(at));
}
