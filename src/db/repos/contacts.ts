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
      db.prepare('UPDATE messages SET contact_id = ? WHERE connection_id = ? AND contact_id = ?').run(
        byLid.id,
        connectionId,
        byPhone.id,
      );
      db.prepare('DELETE FROM contacts WHERE id = ?').run(byPhone.id);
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
