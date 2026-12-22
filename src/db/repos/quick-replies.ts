import { type DB, nowIso } from '../database.js';

/** Respuesta rápida de un número: un texto que la dueña manda seguido desde «Chats». */
export type QuickReplyRow = { id: number; connection_id: string; title: string; text: string };

export function listQuickReplies(db: DB, connectionId: string): QuickReplyRow[] {
  return db.prepare('SELECT id, connection_id, title, text FROM quick_replies WHERE connection_id = ? ORDER BY id').all(connectionId) as QuickReplyRow[];
}

/** Crea la respuesta; si ya hay una con ese nombre, cambia su texto. */
export function saveQuickReply(db: DB, connectionId: string, title: string, text: string, at: Date): void {
  db.prepare(
    `INSERT INTO quick_replies (connection_id, title, text, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (connection_id, title) DO UPDATE SET text = excluded.text`,
  ).run(connectionId, title, text, nowIso(at));
}

export function deleteQuickReply(db: DB, connectionId: string, id: number): boolean {
  return db.prepare('DELETE FROM quick_replies WHERE connection_id = ? AND id = ?').run(connectionId, id).changes > 0;
}
