import { type DB, nowIso } from '../database.js';
import { connectionIdFromName, createOwnedConnection } from './connections.js';

/**
 * Usuarios del panel. Cada cuenta es dueña de sus números (`connections.owner_id`), hasta
 * `max_connections` (5 por defecto). El administrador (`is_admin = 1`) ve todas las cuentas y todos
 * los números (también los sin dueña), aprueba solicitudes y cambia topes.
 * Una cuenta pedida desde /registro queda `pending` y no puede entrar hasta que la aprueben.
 */
export type PanelUserStatus = 'pending' | 'active' | 'disabled';

export type PanelUserRow = {
  id: number;
  username: string;
  name: string;
  password_hash: string;
  status: PanelUserStatus;
  is_admin: number;
  max_connections: number;
  /** El administrador le permite usar la IA (1 por defecto). */
  ai_allowed: number;
  request_note: string | null;
  approved_by: number | null;
  approved_at: string | null;
  last_login_at: string | null;
  created_at: string;
};

export type NewPanelUser = {
  username: string;
  name: string;
  passwordHash: string;
  status: PanelUserStatus;
  admin?: boolean;
  requestNote?: string | null;
  at: Date;
};

export function createPanelUser(db: DB, u: NewPanelUser): PanelUserRow {
  const info = db
    .prepare(
      `INSERT INTO panel_users (username, name, password_hash, status, is_admin, request_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(u.username, u.name, u.passwordHash, u.status, u.admin ? 1 : 0, u.requestNote ?? null, nowIso(u.at));
  return getPanelUser(db, Number(info.lastInsertRowid))!;
}

export function getPanelUser(db: DB, id: number): PanelUserRow | undefined {
  return db.prepare('SELECT * FROM panel_users WHERE id = ?').get(id) as PanelUserRow | undefined;
}

export function findPanelUser(db: DB, username: string): PanelUserRow | undefined {
  return db.prepare('SELECT * FROM panel_users WHERE username = ?').get(username) as PanelUserRow | undefined;
}

export function listPanelUsers(db: DB, status?: PanelUserStatus): PanelUserRow[] {
  return db
    .prepare('SELECT * FROM panel_users WHERE (? IS NULL OR status = ?) ORDER BY created_at, id')
    .all(status ?? null, status ?? null) as PanelUserRow[];
}

export function countPanelUsers(db: DB, status: PanelUserStatus): number {
  return (db.prepare('SELECT COUNT(*) n FROM panel_users WHERE status = ?').get(status) as { n: number }).n;
}

export function setPanelUserPassword(db: DB, id: number, passwordHash: string): void {
  db.prepare('UPDATE panel_users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
}

export function touchPanelUserLogin(db: DB, id: number, at: Date): void {
  db.prepare('UPDATE panel_users SET last_login_at = ? WHERE id = ?').run(nowIso(at), id);
}

/** Tope de números por cuenta que se puede elegir en el panel. */
export const MAX_CONNECTIONS_LIMIT = 50;

export function isAdmin(user: Pick<PanelUserRow, 'is_admin'> | null | undefined): boolean {
  return Boolean(user?.is_admin);
}

/** Activa una cuenta pendiente (sin números: se le asignan después). Devuelve false si ya no estaba pendiente. */
export function approvePanelUser(db: DB, userId: number, approverId: number | null, at: Date): boolean {
  return (
    db
      .prepare(
        `UPDATE panel_users SET status = 'active', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'pending'`,
      )
      .run(approverId, nowIso(at), userId).changes > 0
  );
}

/** Rechaza una solicitud: se borra (el nombre de usuario queda libre). */
export function rejectPanelUser(db: DB, userId: number): boolean {
  return db.prepare(`DELETE FROM panel_users WHERE id = ? AND status = 'pending'`).run(userId).changes > 0;
}

/** Quita o devuelve el acceso a una cuenta activa. Al desactivarla se cierran sus sesiones y se quitan sus permisos del MCP. */
export function setPanelUserStatus(db: DB, userId: number, status: 'active' | 'disabled'): void {
  db.transaction(() => {
    db.prepare('UPDATE panel_users SET status = ? WHERE id = ?').run(status, userId);
    if (status !== 'disabled') return;
    for (const table of ['panel_sessions', 'mcp_codes', 'mcp_grants']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
  })();
}

export function setPanelUserAdmin(db: DB, userId: number, admin: boolean): void {
  db.prepare('UPDATE panel_users SET is_admin = ? WHERE id = ?').run(admin ? 1 : 0, userId);
}

/** Cuántos números tiene la cuenta. */
export function countOwnedConnections(db: DB, userId: number): number {
  return (
    db.prepare('SELECT COUNT(*) n FROM connections WHERE owner_id = ? AND archived_at IS NULL').get(userId) as { n: number }
  ).n;
}

export type SetLimitResult = { ok: true } | { ok: false; reason: 'rango' | 'bajo_uso'; owned: number };

/** Cambia el tope de números de la cuenta. No puede quedar por debajo de los que ya tiene. */
export function setMaxConnections(db: DB, userId: number, max: number): SetLimitResult {
  return db.transaction((): SetLimitResult => {
    const owned = countOwnedConnections(db, userId);
    if (!Number.isInteger(max) || max < 0 || max > MAX_CONNECTIONS_LIMIT) return { ok: false, reason: 'rango', owned };
    if (max < owned) return { ok: false, reason: 'bajo_uso', owned };
    db.prepare('UPDATE panel_users SET max_connections = ? WHERE id = ?').run(max, userId);
    return { ok: true };
  })();
}

export type AssignResult =
  | { ok: true }
  | { ok: false; reason: 'sin_numero' | 'sin_cuenta' | 'tope'; owned?: number; max?: number };

/**
 * Asigna el número a una cuenta (o lo deja sin dueña con `ownerId = null`). Respeta el tope de la
 * cuenta que lo recibe; si ya era suyo no cambia nada.
 */
export function setConnectionOwner(db: DB, connectionId: string, ownerId: number | null): AssignResult {
  return db.transaction((): AssignResult => {
    const conn = db.prepare('SELECT owner_id FROM connections WHERE id = ? AND archived_at IS NULL').get(connectionId) as
      | { owner_id: number | null }
      | undefined;
    if (!conn) return { ok: false, reason: 'sin_numero' };
    if (ownerId !== null) {
      const owner = getPanelUser(db, ownerId);
      if (!owner || owner.status === 'pending') return { ok: false, reason: 'sin_cuenta' };
      if (conn.owner_id === ownerId) return { ok: true };
      const owned = countOwnedConnections(db, ownerId);
      if (owned >= owner.max_connections) return { ok: false, reason: 'tope', owned, max: owner.max_connections };
    }
    db.prepare('UPDATE connections SET owner_id = ? WHERE id = ?').run(ownerId, connectionId);
    return { ok: true };
  })();
}

/** Números que puede ver el usuario: el administrador, todos (también los futuros); una cuenta, los suyos. Nunca los eliminados. */
export function userConnectionIds(db: DB, user: Pick<PanelUserRow, 'id' | 'is_admin'>): string[] {
  const rows = user.is_admin
    ? db.prepare('SELECT id FROM connections WHERE archived_at IS NULL ORDER BY id').all()
    : db.prepare('SELECT id FROM connections WHERE owner_id = ? AND archived_at IS NULL ORDER BY id').all(user.id);
  return (rows as { id: string }[]).map((r) => r.id);
}

export function canAccessConnection(
  db: DB,
  user: Pick<PanelUserRow, 'id' | 'is_admin'>,
  connectionId: string,
): boolean {
  const row = db.prepare('SELECT owner_id FROM connections WHERE id = ? AND archived_at IS NULL').get(connectionId) as
    | { owner_id: number | null }
    | undefined;
  if (!row) return false;
  return Boolean(user.is_admin) || row.owner_id === user.id;
}

export type CreateNumberResult =
  | { ok: true; id: string }
  | { ok: false; reason: 'tope'; owned: number; max: number }
  | { ok: false; reason: 'sin_cuenta' };

/** Crea un número nuevo de la cuenta (id a partir del nombre), respetando su tope, en una sola transacción. */
export function createNumberFor(db: DB, ownerId: number, name: string): CreateNumberResult {
  return db.transaction((): CreateNumberResult => {
    const owner = getPanelUser(db, ownerId);
    if (!owner || owner.status !== 'active') return { ok: false, reason: 'sin_cuenta' };
    const owned = countOwnedConnections(db, ownerId);
    if (owned >= owner.max_connections) return { ok: false, reason: 'tope', owned, max: owner.max_connections };
    const id = connectionIdFromName(db, name);
    createOwnedConnection(db, id, name, ownerId);
    return { ok: true, id };
  })();
}
