import { type DB, nowIso } from '../database.js';

/** Sesiones del panel: en la base solo se guarda el hash del token de la cookie. */
export type PanelSessionRow = {
  token_hash: string;
  user_id: number;
  csrf_token: string;
  created_at: string;
  expires_at: string;
};

export function createPanelSession(
  db: DB,
  s: { tokenHash: string; userId: number; csrfToken: string; at: Date; expiresAt: Date },
): void {
  db.prepare(
    'INSERT INTO panel_sessions (token_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).run(s.tokenHash, s.userId, s.csrfToken, nowIso(s.at), nowIso(s.expiresAt));
}

/** Sesión vigente en `now` (las vencidas no cuentan). */
export function getPanelSession(db: DB, tokenHash: string, now: Date): PanelSessionRow | undefined {
  return db
    .prepare('SELECT * FROM panel_sessions WHERE token_hash = ? AND expires_at > ?')
    .get(tokenHash, nowIso(now)) as PanelSessionRow | undefined;
}

export function extendPanelSession(db: DB, tokenHash: string, expiresAt: Date): void {
  db.prepare('UPDATE panel_sessions SET expires_at = ? WHERE token_hash = ?').run(nowIso(expiresAt), tokenHash);
}

export function deletePanelSession(db: DB, tokenHash: string): void {
  db.prepare('DELETE FROM panel_sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteExpiredSessions(db: DB, now: Date): void {
  db.prepare('DELETE FROM panel_sessions WHERE expires_at <= ?').run(nowIso(now));
}

export type AttemptKind = 'login_failed' | 'signup';

export function recordAttempt(db: DB, kind: AttemptKind, ip: string, username: string | null, at: Date): void {
  db.prepare('INSERT INTO auth_attempts (kind, username, ip, created_at) VALUES (?, ?, ?, ?)').run(
    kind,
    username?.toLowerCase() ?? null,
    ip,
    nowIso(at),
  );
}

/** Intentos desde `since` por IP o por usuario (lo que sea mayor). */
export function countAttempts(
  db: DB,
  kind: AttemptKind,
  since: Date,
  by: { ip: string; username?: string | null },
): number {
  const s = nowIso(since);
  const byIp = (
    db.prepare('SELECT COUNT(*) n FROM auth_attempts WHERE kind = ? AND created_at >= ? AND ip = ?').get(kind, s, by.ip) as {
      n: number;
    }
  ).n;
  if (!by.username) return byIp;
  const byUser = (
    db
      .prepare('SELECT COUNT(*) n FROM auth_attempts WHERE kind = ? AND created_at >= ? AND username = ?')
      .get(kind, s, by.username.toLowerCase()) as { n: number }
  ).n;
  return Math.max(byIp, byUser);
}

/** Tras un login correcto se olvidan los fallos de ese usuario. */
export function clearFailedLogins(db: DB, username: string): void {
  db.prepare(`DELETE FROM auth_attempts WHERE kind = 'login_failed' AND username = ?`).run(username.toLowerCase());
}

export function pruneAttempts(db: DB, before: Date): void {
  db.prepare('DELETE FROM auth_attempts WHERE created_at < ?').run(nowIso(before));
}

/** Registro de acciones hechas desde el panel (quién pausó, editó, exportó o aprobó). */
export function logPanelAction(
  db: DB,
  a: { userId: number | null; connectionId?: string | null; action: string; detail?: unknown; at: Date },
): void {
  db.prepare('INSERT INTO panel_audit (user_id, connection_id, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?)').run(
    a.userId,
    a.connectionId ?? null,
    a.action,
    a.detail === undefined ? null : JSON.stringify(a.detail),
    nowIso(a.at),
  );
}

export type PanelAuditRow = {
  id: number;
  user_id: number | null;
  connection_id: string | null;
  action: string;
  detail_json: string | null;
  created_at: string;
};

export function listPanelAudit(db: DB, connectionId?: string): PanelAuditRow[] {
  return db
    .prepare('SELECT * FROM panel_audit WHERE (? IS NULL OR connection_id = ?) ORDER BY id')
    .all(connectionId ?? null, connectionId ?? null) as PanelAuditRow[];
}

/** Últimas acciones de todo el panel (de la más nueva a la más antigua), con el usuario que las hizo. */
export function listRecentAudit(db: DB, limit: number, username?: string): (PanelAuditRow & { username: string | null })[] {
  return db
    .prepare(
      `SELECT a.*, u.username FROM panel_audit a LEFT JOIN panel_users u ON u.id = a.user_id
       WHERE (@username IS NULL OR u.username = @username) ORDER BY a.id DESC LIMIT @limit`,
    )
    .all({ limit, username: username ?? null }) as (PanelAuditRow & { username: string | null })[];
}
