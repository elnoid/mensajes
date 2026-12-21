import type { MessageType } from '../../whatsapp/adapter.js';
import { type DB, nowIso } from '../database.js';

export type SentBy = 'contact' | 'flow' | 'ai' | 'human' | 'system';

export type NewMessage = {
  connectionId: string;
  contactId: number;
  waMessageId: string;
  direction: 'in' | 'out';
  type: MessageType | 'call';
  body?: string | null;
  mediaPath?: string | null;
  sentBy: SentBy;
  offline?: boolean;
  waTimestamp: Date;
};

export type MessageRow = {
  id: number;
  connection_id: string;
  contact_id: number;
  wa_message_id: string;
  direction: 'in' | 'out';
  type: string;
  body: string | null;
  media_path: string | null;
  sent_by: SentBy;
  offline: number;
  wa_timestamp: string;
};

/** Inserta el mensaje si no existe. Devuelve false si ya estaba (evento duplicado). */
export function insertMessage(db: DB, m: NewMessage): boolean {
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO messages
       (connection_id, contact_id, wa_message_id, direction, type, body, media_path, sent_by, offline, wa_timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      m.connectionId,
      m.contactId,
      m.waMessageId,
      m.direction,
      m.type,
      m.body ?? null,
      m.mediaPath ?? null,
      m.sentBy,
      m.offline ? 1 : 0,
      nowIso(m.waTimestamp),
    );
  return info.changes > 0;
}

export function listMessages(db: DB, connectionId: string, contactId?: number): MessageRow[] {
  if (contactId === undefined) {
    return db
      .prepare('SELECT * FROM messages WHERE connection_id = ? ORDER BY wa_timestamp, id')
      .all(connectionId) as MessageRow[];
  }
  return db
    .prepare('SELECT * FROM messages WHERE connection_id = ? AND contact_id = ? ORDER BY wa_timestamp, id')
    .all(connectionId, contactId) as MessageRow[];
}

export function setMessageMediaPath(db: DB, connectionId: string, waMessageId: string, mediaPath: string): void {
  db.prepare('UPDATE messages SET media_path = ? WHERE connection_id = ? AND wa_message_id = ?').run(
    mediaPath,
    connectionId,
    waMessageId,
  );
}

/** Textos que escribió la clienta después de `since` (del más antiguo al más nuevo). */
export function incomingTextsAfter(db: DB, connectionId: string, contactId: number, since: string): string[] {
  return (
    db
      .prepare(
        `SELECT body FROM messages WHERE connection_id = ? AND contact_id = ? AND direction = 'in' AND wa_timestamp > ? AND body IS NOT NULL
         ORDER BY wa_timestamp, id`,
      )
      .all(connectionId, contactId, since) as { body: string }[]
  ).map((r) => r.body);
}

/** true si el contacto escribió algo después de `since` (sin contar mensajes anteriores, como el disparador). */
export function hasIncomingAfter(db: DB, connectionId: string, contactId: number, since: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM messages WHERE connection_id = ? AND contact_id = ? AND direction = 'in' AND wa_timestamp > ? LIMIT 1`,
      )
      .get(connectionId, contactId, since),
  );
}

/** Hora del último mensaje que escribió la clienta (null si nunca escribió). */
export function lastIncomingAt(db: DB, connectionId: string, contactId: number): string | null {
  const row = db
    .prepare(`SELECT MAX(wa_timestamp) AS t FROM messages WHERE connection_id = ? AND contact_id = ? AND direction = 'in' AND type != 'call'`)
    .get(connectionId, contactId) as { t: string | null };
  return row.t;
}
