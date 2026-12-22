import { type DB, nowIso } from '../database.js';

/** Etiqueta un contacto (crea la etiqueta si no existe). Idempotente. */
export function addTag(db: DB, connectionId: string, contactId: number, name: string, at: Date): void {
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO tags (connection_id, name) VALUES (?, ?)').run(connectionId, name);
    const tag = db.prepare('SELECT id FROM tags WHERE connection_id = ? AND name = ?').get(connectionId, name) as {
      id: number;
    };
    db.prepare(
      'INSERT OR IGNORE INTO contact_tags (connection_id, contact_id, tag_id, created_at) VALUES (?, ?, ?, ?)',
    ).run(connectionId, contactId, tag.id, nowIso(at));
  })();
}

export function listContactTags(db: DB, connectionId: string, contactId: number): string[] {
  return (
    db
      .prepare(
        `SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
         WHERE ct.connection_id = ? AND ct.contact_id = ? ORDER BY ct.created_at, t.name`,
      )
      .all(connectionId, contactId) as { name: string }[]
  ).map((r) => r.name);
}

export function removeTag(db: DB, connectionId: string, contactId: number, name: string): boolean {
  return (
    db
      .prepare(
        `DELETE FROM contact_tags WHERE connection_id = ? AND contact_id = ?
         AND tag_id = (SELECT id FROM tags WHERE connection_id = ? AND name = ?)`,
      )
      .run(connectionId, contactId, connectionId, name).changes > 0
  );
}
