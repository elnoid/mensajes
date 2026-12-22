import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { registerMigrationFunctions } from './functions.js';
import { migrations } from './migrations.js';

export type DB = Database.Database;

/** Abre la base de datos (o ':memory:' en tests) y aplica las migraciones pendientes. */
export function openDatabase(file: string): DB {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

/**
 * Aplica las migraciones pendientes, cada una en su transacción. Las claves foráneas se apagan
 * mientras tanto (para poder reconstruir tablas, como recomienda SQLite) y se revisan al final de
 * cada migración: si alguna quedó rota, la migración se deshace.
 */
export function migrate(db: DB): number {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current >= migrations.length) return migrations.length;
  registerMigrationFunctions(db);
  const fk = db.pragma('foreign_keys', { simple: true }) as number;
  db.pragma('foreign_keys = OFF');
  try {
    for (let v = current; v < migrations.length; v++) {
      const sql = migrations[v]!;
      db.transaction(() => {
        db.exec(sql);
        const broken = db.pragma('foreign_key_check') as unknown[];
        if (broken.length > 0) throw new Error(`la migración ${v + 1} deja claves foráneas rotas: ${JSON.stringify(broken.slice(0, 5))}`);
        db.pragma(`user_version = ${v + 1}`);
      })();
    }
  } finally {
    db.pragma(`foreign_keys = ${fk ? 'ON' : 'OFF'}`);
  }
  return migrations.length;
}

export function nowIso(date: Date = new Date()): string {
  return date.toISOString();
}
