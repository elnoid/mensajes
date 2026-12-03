import { type DB, nowIso } from '../database.js';

/**
 * Usuarios del panel. Sin roles: cada usuario ve solo sus conexiones (user_connections).
 * `all_connections = 1` (la dueña) ve todas, también las futuras, y aprueba solicitudes de cuenta.
 * Una cuenta pedida desde /registro queda `pending` y no puede entrar hasta que la aprueben.
 */
export type PanelUserStatus = 'pending' | 'active' | 'disabled';

export type PanelUserRow = {
  id: number;
  username: string;
  name: string;
  password_hash: string;
  status: PanelUserStatus;
  all_connections: number;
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
  allConnections?: boolean;
  requestNote?: string | null;
  at: Date;
};

export function createPanelUser(db: DB, u: NewPanelUser): PanelUserRow {
  const info = db
    .prepare(
      `INSERT INTO panel_users (username, name, password_hash, status, all_connections, request_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(u.username, u.name, u.passwordHash, u.status, u.allConnections ? 1 : 0, u.requestNote ?? null, nowIso(u.at));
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

/** Define a qué conexiones entra el usuario (reemplaza las anteriores). */
export function setUserConnections(
  db: DB,
  userId: number,
  access: { all: boolean; connectionIds: string[] },
): void {
  db.transaction(() => {
    db.prepare('UPDATE panel_users SET all_connections = ? WHERE id = ?').run(access.all ? 1 : 0, userId);
    db.prepare('DELETE FROM user_connections WHERE user_id = ?').run(userId);
    if (access.all) return;
    const insert = db.prepare('INSERT INTO user_connections (user_id, connection_id) VALUES (?, ?)');
    for (const id of new Set(access.connectionIds)) insert.run(userId, id);
  })();
}

/** Activa una cuenta pendiente con su acceso. Devuelve false si ya no estaba pendiente. */
export function approvePanelUser(
  db: DB,
  userId: number,
  approverId: number | null,
  access: { all: boolean; connectionIds: string[] },
  at: Date,
): boolean {
  return db.transaction((): boolean => {
    const info = db
      .prepare(
        `UPDATE panel_users SET status = 'active', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'pending'`,
      )
      .run(approverId, nowIso(at), userId);
    if (info.changes === 0) return false;
    setUserConnections(db, userId, access);
    return true;
  })();
}

/** Rechaza una solicitud: se borra (el nombre de usuario queda libre). */
export function rejectPanelUser(db: DB, userId: number): boolean {
  return db.prepare(`DELETE FROM panel_users WHERE id = ? AND status = 'pending'`).run(userId).changes > 0;
}

/** Quita o devuelve el acceso a una cuenta activa. Al desactivarla se cierran sus sesiones. */
export function setPanelUserStatus(db: DB, userId: number, status: 'active' | 'disabled'): void {
  db.transaction(() => {
    db.prepare('UPDATE panel_users SET status = ? WHERE id = ?').run(status, userId);
    if (status === 'disabled') db.prepare('DELETE FROM panel_sessions WHERE user_id = ?').run(userId);
  })();
}

/** Conexiones que puede ver el usuario (todas si tiene all_connections). */
export function userConnectionIds(db: DB, user: Pick<PanelUserRow, 'id' | 'all_connections'>): string[] {
  const rows = user.all_connections
    ? db.prepare('SELECT id FROM connections ORDER BY id').all()
    : db
        .prepare(
          `SELECT c.id FROM connections c JOIN user_connections uc ON uc.connection_id = c.id
           WHERE uc.user_id = ? ORDER BY c.id`,
        )
        .all(user.id);
  return (rows as { id: string }[]).map((r) => r.id);
}

export function canAccessConnection(
  db: DB,
  user: Pick<PanelUserRow, 'id' | 'all_connections'>,
  connectionId: string,
): boolean {
  if (user.all_connections) {
    return Boolean(db.prepare('SELECT 1 FROM connections WHERE id = ?').get(connectionId));
  }
  return Boolean(
    db.prepare('SELECT 1 FROM user_connections WHERE user_id = ? AND connection_id = ?').get(user.id, connectionId),
  );
}
