import { existsSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * Cuenta dueña de un número según data/app.db, leída sin modificar la base (para scripts que no
 * deben migrarla ni escribirla). null si no hay base, no existe el número o no tiene dueña.
 */
export function ownerFromDataDir(dataDir: string, connectionId: string): number | null {
  const file = path.join(dataDir, 'app.db');
  if (!existsSync(file)) return null;
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const row = db.prepare('SELECT owner_id FROM connections WHERE id = ?').get(connectionId) as { owner_id: number | null } | undefined;
      return row?.owner_id ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null; // base sin la columna owner_id (anterior a las cuentas) u otro problema: sin dueña
  }
}
