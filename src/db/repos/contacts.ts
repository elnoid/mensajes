import { type ContactRef, hasIdentity } from '../../whatsapp/jid.js';
import { type DB, nowIso } from '../database.js';

export type ContactRow = {
  id: number;
  connection_id: string;
  lid: string | null;
  phone: string | null;
  name: string | null;
};

export function toRef(row: ContactRow): ContactRef {
  return { ...(row.lid ? { lid: row.lid } : {}), ...(row.phone ? { phone: row.phone } : {}) };
}

function findBy(db: DB, connectionId: string, field: 'lid' | 'phone', value: string): ContactRow | undefined {
  return db
    .prepare(`SELECT * FROM contacts WHERE connection_id = ? AND ${field} = ?`)
    .get(connectionId, value) as ContactRow | undefined;
}

export function findContactByPhone(db: DB, connectionId: string, phone: string): ContactRow | undefined {
  return findBy(db, connectionId, 'phone', phone);
}

export function getContact(db: DB, connectionId: string, id: number): ContactRow | undefined {
  return db.prepare('SELECT * FROM contacts WHERE connection_id = ? AND id = ?').get(connectionId, id) as
    | ContactRow
    | undefined;
}

/**
 * Mueve todo lo del contacto `dropId` a `keepId` y borra `dropId`.
 * Si ambos tenían una ejecución de flujo activa, se conserva la de `keepId`.
 */
function mergeInto(db: DB, connectionId: string, keepId: number, dropId: number, now: string): void {
  const args = [keepId, connectionId, dropId] as const;
  db.prepare('UPDATE messages SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  db.prepare('UPDATE OR IGNORE chat_state SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  // Si los dos tenían estado, se juntan la nota y hasta dónde se leyó (la pausa es la de keepId).
  db.prepare(
    `UPDATE chat_state SET
       note = CASE WHEN d.note IS NULL THEN chat_state.note WHEN chat_state.note IS NULL THEN d.note ELSE chat_state.note || char(10) || d.note END,
       read_message_id = NULLIF(MAX(COALESCE(chat_state.read_message_id, 0), COALESCE(d.read_message_id, 0)), 0)
     FROM (SELECT note, read_message_id FROM chat_state WHERE connection_id = ? AND contact_id = ?) d
     WHERE connection_id = ? AND contact_id = ?`,
  ).run(connectionId, dropId, connectionId, keepId);
  db.prepare('DELETE FROM chat_state WHERE connection_id = ? AND contact_id = ?').run(connectionId, dropId);
  db.prepare('UPDATE OR IGNORE contact_tags SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  db.prepare('DELETE FROM contact_tags WHERE connection_id = ? AND contact_id = ?').run(connectionId, dropId);

  const active = `status IN ('running', 'waiting_reply', 'waiting_payment', 'asking_when')`;
  const keepHasRun = db
    .prepare(`SELECT 1 FROM flow_runs WHERE connection_id = ? AND contact_id = ? AND ${active}`)
    .get(connectionId, keepId);
  if (keepHasRun) {
    db.prepare(
      `UPDATE scheduled_jobs SET status = 'cancelled', updated_at = ? WHERE connection_id = ? AND status = 'pending'
       AND flow_run_id IN (SELECT id FROM flow_runs WHERE connection_id = ? AND contact_id = ? AND ${active})`,
    ).run(now, connectionId, connectionId, dropId);
    db.prepare(
      `UPDATE flow_runs SET status = 'cancelled', end_reason = 'fusion_contacto', ended_at = ?
       WHERE connection_id = ? AND contact_id = ? AND ${active}`,
    ).run(now, connectionId, dropId);
  }
  db.prepare('UPDATE flow_runs SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  db.prepare('UPDATE scheduled_jobs SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  db.prepare('UPDATE flow_events SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  db.prepare('UPDATE ai_calls SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  db.prepare('UPDATE payments SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(...args);
  db.prepare('DELETE FROM contacts WHERE id = ?').run(dropId);
}

/**
 * Crea o actualiza un contacto por LID y/o teléfono. Si ambos identificadores apuntaban a
 * filas distintas (p. ej. primero llegó solo el número y luego solo el LID), las fusiona.
 */
export function upsertContact(db: DB, connectionId: string, ref: ContactRef, name?: string): ContactRow {
  if (!hasIdentity(ref)) throw new Error('Contacto sin identificador');
  return db.transaction((): ContactRow => {
    const byLid = ref.lid ? findBy(db, connectionId, 'lid', ref.lid) : undefined;
    const byPhone = ref.phone ? findBy(db, connectionId, 'phone', ref.phone) : undefined;
    const now = nowIso();

    if (byLid && byPhone && byLid.id !== byPhone.id) {
      mergeInto(db, connectionId, byLid.id, byPhone.id, now);
    }

    const existing = byLid ?? byPhone;
    if (!existing) {
      const info = db
        .prepare('INSERT INTO contacts (connection_id, lid, phone, name) VALUES (?, ?, ?, ?)')
        .run(connectionId, ref.lid ?? null, ref.phone ?? null, name ?? null);
      return getContact(db, connectionId, Number(info.lastInsertRowid))!;
    }

    db.prepare(
      `UPDATE contacts SET lid = COALESCE(lid, ?), phone = COALESCE(phone, ?),
       name = COALESCE(?, name), updated_at = ? WHERE id = ?`,
    ).run(ref.lid ?? null, ref.phone ?? null, name ?? null, now, existing.id);
    return getContact(db, connectionId, existing.id)!;
  })();
}

export type RecentContact = ContactRow & { last_at: string; paused_until: string | null };

/**
 * Contactos con actividad más reciente (por su último mensaje).
 * `onlyPausedAt`: solo los que están pausados en ese momento.
 */
export function listRecentContacts(
  db: DB,
  connectionId: string,
  limit: number,
  onlyPausedAt?: Date,
): RecentContact[] {
  return db
    .prepare(
      `SELECT c.*, MAX(m.wa_timestamp) AS last_at, s.paused_until
       FROM contacts c
       JOIN messages m ON m.connection_id = c.connection_id AND m.contact_id = c.id
       LEFT JOIN chat_state s ON s.connection_id = c.connection_id AND s.contact_id = c.id
       WHERE c.connection_id = ? AND (? IS NULL OR s.paused_until > ?)
       GROUP BY c.id ORDER BY last_at DESC, c.id DESC LIMIT ?`,
    )
    .all(connectionId, onlyPausedAt ? nowIso(onlyPausedAt) : null, onlyPausedAt ? nowIso(onlyPausedAt) : null, limit) as RecentContact[];
}
