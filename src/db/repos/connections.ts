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
  /** Eliminado desde el panel (null = vigente). Sus datos quedan para el historial. */
  archived_at: string | null;
  /** La IA funciona en este número (si además la cuenta la tiene encendida). */
  ai_enabled: number;
};

export function createConnection(db: DB, id: string, name: string): ConnectionRow {
  // La IA viene marcada en los números nuevos (la cuenta decide si la usa).
  db.prepare('INSERT INTO connections (id, name, ai_enabled) VALUES (?, ?, 1)').run(id, name);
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

/** Olvida el teléfono vinculado (al desvincular): el próximo QR puede ser de otro teléfono. */
export function clearConnectionSelf(db: DB, id: string): void {
  db.prepare('UPDATE connections SET self_lid = NULL, self_phone = NULL, last_online_at = NULL, updated_at = ? WHERE id = ?').run(
    nowIso(),
    id,
  );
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

/**
 * Anota qué prompts/<nombre>.md pide el config.json del número (solo informativo: si la IA funciona
 * en el número lo dice ai_enabled, que se maneja en el panel).
 */
export function setConnectionAiPrompt(db: DB, id: string, promptName: string | null): void {
  db.prepare('UPDATE connections SET ai_prompt = ?, updated_at = ? WHERE id = ?').run(promptName, nowIso(), id);
}

export function listConnections(db: DB): ConnectionRow[] {
  return db.prepare('SELECT * FROM connections ORDER BY id').all() as ConnectionRow[];
}

/** Números vigentes (sin los eliminados desde el panel). */
export function listActiveConnections(db: DB): ConnectionRow[] {
  return db.prepare('SELECT * FROM connections WHERE archived_at IS NULL ORDER BY id').all() as ConnectionRow[];
}

/** Números vigentes de una cuenta (null = los números sin dueña). */
export function ownerConnections(db: DB, owner: number | null): ConnectionRow[] {
  return db.prepare('SELECT * FROM connections WHERE owner_id IS ? AND archived_at IS NULL ORDER BY name, id').all(owner) as ConnectionRow[];
}

/**
 * Identificador libre a partir del nombre visible ("Ventas Tejido" → "ventas-tejido", "ventas-tejido-2"…).
 * Considera también los números eliminados: un id nunca se reutiliza.
 */
export function connectionIdFromName(db: DB, name: string): string {
  const base =
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28)
      .replace(/-+$/, '') || 'numero';
  const taken = (id: string) => Boolean(db.prepare('SELECT 1 FROM connections WHERE id = ?').get(id));
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

/** Crea un número con su dueña. */
export function createOwnedConnection(db: DB, id: string, name: string, ownerId: number): ConnectionRow {
  db.prepare('INSERT INTO connections (id, name, owner_id, ai_enabled) VALUES (?, ?, ?, 1)').run(id, name, ownerId);
  return getConnection(db, id)!;
}

/**
 * Elimina un número desde el panel: deja de verse, de contar para el tope y de arrancar, y se
 * cancelan sus envíos pendientes. Contactos, mensajes, pagos y flujos quedan para el historial.
 */
export function archiveConnection(db: DB, id: string, at: Date): void {
  db.transaction(() => {
    db.prepare('UPDATE connections SET archived_at = ?, enabled = 0, updated_at = ? WHERE id = ? AND archived_at IS NULL').run(
      nowIso(at),
      nowIso(at),
      id,
    );
    db.prepare(
      `UPDATE scheduled_jobs SET status = 'cancelled', last_error = 'número eliminado', updated_at = ?
       WHERE connection_id = ? AND status IN ('pending', 'running')`,
    ).run(nowIso(at), id);
  })();
}
