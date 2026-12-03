import type { ConnectionStatus } from '../../whatsapp/adapter.js';
import type { ContactRef } from '../../whatsapp/jid.js';
import { type DB, nowIso } from '../database.js';

export type ConnectionRow = {
  id: string;
  name: string;
  enabled: number;
  status: ConnectionStatus;
  self_lid: string | null;
  self_phone: string | null;
  last_online_at: string | null;
  call_reject_message: string | null;
  pause_default_min: number;
  late_grace_min: number;
  quiet_start: string | null;
  quiet_end: string | null;
  timezone: string;
  /** Cuenta del panel dueña del número; null = sin dueña (solo la ve la administradora). */
  owner_id: number | null;
};

export function createConnection(db: DB, id: string, name: string): ConnectionRow {
  db.prepare('INSERT INTO connections (id, name) VALUES (?, ?)').run(id, name);
  return getConnection(db, id)!;
}

export function getConnection(db: DB, id: string): ConnectionRow | undefined {
  return db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as ConnectionRow | undefined;
}

export function ensureConnection(db: DB, id: string, name = id): ConnectionRow {
  return getConnection(db, id) ?? createConnection(db, id, name);
}

export function listEnabledConnections(db: DB): ConnectionRow[] {
  return db.prepare('SELECT * FROM connections WHERE enabled = 1 ORDER BY id').all() as ConnectionRow[];
}

export function setConnectionStatus(db: DB, id: string, status: ConnectionStatus): void {
  db.prepare('UPDATE connections SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), id);
}

export function setConnectionSelf(db: DB, id: string, self: ContactRef): void {
  db.prepare(
    'UPDATE connections SET self_lid = COALESCE(?, self_lid), self_phone = COALESCE(?, self_phone), updated_at = ? WHERE id = ?',
  ).run(self.lid ?? null, self.phone ?? null, nowIso(), id);
}

/** Marca la conexión como viva en `at`. Sirve para decidir qué mensajes atrasados se procesan. */
export function touchConnectionOnline(db: DB, id: string, at: Date): void {
  db.prepare('UPDATE connections SET last_online_at = ? WHERE id = ?').run(nowIso(at), id);
}

export function setCallRejectMessage(db: DB, id: string, message: string | null): void {
  db.prepare('UPDATE connections SET call_reject_message = ?, updated_at = ? WHERE id = ?').run(
    message?.trim() || null,
    nowIso(),
    id,
  );
}

/** Horario de silencio ("HH:MM"), o null en ambos para desactivarlo. */
export function setQuietHours(db: DB, id: string, start: string | null, end: string | null): void {
  db.prepare('UPDATE connections SET quiet_start = ?, quiet_end = ?, updated_at = ? WHERE id = ?').run(
    start,
    end,
    nowIso(),
    id,
  );
}

/** Registra si la conexión usa IA y con qué prompt (el texto vive en prompts/<nombre>.md). */
export function setConnectionAi(db: DB, id: string, promptName: string | null): void {
  db.prepare('UPDATE connections SET ai_enabled = ?, ai_prompt = ?, updated_at = ? WHERE id = ?').run(
    promptName ? 1 : 0,
    promptName,
    nowIso(),
    id,
  );
}

export function listConnections(db: DB): ConnectionRow[] {
  return db.prepare('SELECT * FROM connections ORDER BY id').all() as ConnectionRow[];
}
