import type { DeliveryStatus, MessageType } from '../../whatsapp/adapter.js';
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
  /** Nombre visible de un documento recibido. */
  fileName?: string | null;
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
  /** Entrega de lo enviado (null: no se sabe). */
  status: DeliveryStatus | null;
  /** Motivo si falló la entrega. */
  status_detail: string | null;
  file_name: string | null;
};

/** Inserta el mensaje si no existe. Devuelve false si ya estaba (evento duplicado). */
export function insertMessage(db: DB, m: NewMessage): boolean {
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO messages
       (connection_id, contact_id, wa_message_id, direction, type, body, media_path, file_name, sent_by, offline, wa_timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      m.connectionId,
      m.contactId,
      m.waMessageId,
      m.direction,
      m.type,
      m.body ?? null,
      m.mediaPath ?? null,
      m.fileName ?? null,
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

export function getMessage(db: DB, connectionId: string, contactId: number, id: number): MessageRow | undefined {
  return db.prepare('SELECT * FROM messages WHERE connection_id = ? AND contact_id = ? AND id = ?').get(connectionId, contactId, id) as
    | MessageRow
    | undefined;
}

export function getMessageByWaId(db: DB, connectionId: string, waMessageId: string): MessageRow | undefined {
  return db.prepare('SELECT * FROM messages WHERE connection_id = ? AND wa_message_id = ?').get(connectionId, waMessageId) as
    | MessageRow
    | undefined;
}

const RANK = `CASE %s WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 WHEN 'failed' THEN 4 ELSE 0 END`;

/** Anota la entrega de un mensaje enviado. Nunca retrocede (los avisos pueden llegar desordenados). */
export function setMessageStatus(db: DB, connectionId: string, waMessageId: string, status: DeliveryStatus, detail?: string): void {
  db.prepare(
    `UPDATE messages SET status = @status, status_detail = @detail
     WHERE connection_id = @conn AND wa_message_id = @id AND direction = 'out' AND ${RANK.replace('%s', 'status')} < ${RANK.replace('%s', '@status')}`,
  ).run({ status, detail: detail ?? null, conn: connectionId, id: waMessageId });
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
