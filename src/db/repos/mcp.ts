import { type DB, nowIso } from '../database.js';

/**
 * Permisos del MCP. Una cuenta autoriza a un programa (Claude) a usar uno de los dos MCP: `cliente`
 * (sus números) o `admin` (todo; solo administradores). `can_write`: además de consultar, hace cambios.
 */
export type McpKind = 'cliente' | 'admin';

export type McpClientRow = { id: string; name: string; redirect_json: string; used: number; created_at: string };

export type McpGrantRow = {
  id: number;
  user_id: number;
  client_id: string;
  kind: McpKind;
  can_write: number;
  created_at: string;
  last_used_at: string | null;
};

export type McpCodeRow = {
  code_hash: string;
  user_id: number;
  client_id: string;
  kind: McpKind;
  can_write: number;
  redirect_uri: string;
  challenge: string;
  grant_id: number | null;
  expires_at: string;
};

export type McpTokenRow = { token_hash: string; grant_id: number; type: 'access' | 'refresh'; used_at: string | null; expires_at: string };

/** Registros que se aceptan por hora sin que nadie los haya usado (el registro es público). */
export const MAX_UNUSED_CLIENTS_PER_HOUR = 60;

/** Registra un programa; null si hay demasiados registros recientes sin usar. Los que nadie usó en un día se borran. */
export function registerMcpClient(db: DB, c: { id: string; name: string; redirectUris: string[]; at: Date }): McpClientRow | null {
  return db.transaction((): McpClientRow | null => {
    const ago = (h: number) => nowIso(new Date(c.at.getTime() - h * 3_600_000));
    db.prepare('DELETE FROM mcp_clients WHERE used = 0 AND created_at < ?').run(ago(24));
    const { n } = db.prepare('SELECT COUNT(*) n FROM mcp_clients WHERE used = 0 AND created_at >= ?').get(ago(1)) as { n: number };
    if (n >= MAX_UNUSED_CLIENTS_PER_HOUR) return null;
    db.prepare('INSERT INTO mcp_clients (id, name, redirect_json, created_at) VALUES (?, ?, ?, ?)').run(
      c.id,
      c.name,
      JSON.stringify(c.redirectUris),
      nowIso(c.at),
    );
    return getMcpClient(db, c.id)!;
  })();
}

export function getMcpClient(db: DB, id: string): McpClientRow | undefined {
  return db.prepare('SELECT * FROM mcp_clients WHERE id = ?').get(id) as McpClientRow | undefined;
}

export function insertMcpCode(db: DB, c: Omit<McpCodeRow, 'grant_id' | 'expires_at' | 'can_write'> & { can_write: boolean; expiresAt: Date }): void {
  db.transaction(() => {
    db.prepare('UPDATE mcp_clients SET used = 1 WHERE id = ?').run(c.client_id);
    db.prepare(
      `INSERT INTO mcp_codes (code_hash, user_id, client_id, kind, can_write, redirect_uri, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(c.code_hash, c.user_id, c.client_id, c.kind, c.can_write ? 1 : 0, c.redirect_uri, c.challenge, nowIso(c.expiresAt));
  })();
}

export function getMcpCode(db: DB, hash: string): McpCodeRow | undefined {
  return db.prepare('SELECT * FROM mcp_codes WHERE code_hash = ?').get(hash) as McpCodeRow | undefined;
}

/** Usa el código: crea el permiso (reemplaza el que ese programa tuviera de la misma cuenta en el mismo MCP). */
export function redeemMcpCode(db: DB, code: McpCodeRow, at: Date): McpGrantRow {
  return db.transaction(() => {
    db.prepare('DELETE FROM mcp_grants WHERE user_id = ? AND client_id = ? AND kind = ?').run(code.user_id, code.client_id, code.kind);
    const info = db
      .prepare('INSERT INTO mcp_grants (user_id, client_id, kind, can_write, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(code.user_id, code.client_id, code.kind, code.can_write, nowIso(at));
    const id = Number(info.lastInsertRowid);
    db.prepare('UPDATE mcp_codes SET grant_id = ? WHERE code_hash = ?').run(id, code.code_hash);
    return getMcpGrant(db, id)!;
  })();
}

export function getMcpGrant(db: DB, id: number): McpGrantRow | undefined {
  return db.prepare('SELECT * FROM mcp_grants WHERE id = ?').get(id) as McpGrantRow | undefined;
}

/** Permisos vigentes de una cuenta, con el nombre del programa. */
export function listMcpGrants(db: DB, userId: number, now: Date): (McpGrantRow & { client_name: string })[] {
  return db
    .prepare(
      `SELECT g.*, c.name AS client_name FROM mcp_grants g JOIN mcp_clients c ON c.id = g.client_id
       WHERE g.user_id = ? AND EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.grant_id = g.id AND t.used_at IS NULL AND t.expires_at > ?)
       ORDER BY g.id DESC`,
    )
    .all(userId, nowIso(now)) as (McpGrantRow & { client_name: string })[];
}

/** Quita un permiso (y con él, sus tokens). */
export function deleteMcpGrant(db: DB, id: number, userId?: number): boolean {
  return db.prepare('DELETE FROM mcp_grants WHERE id = ? AND (? IS NULL OR user_id = ?)').run(id, userId ?? null, userId ?? null).changes > 0;
}

/** Anota el uso, a lo más una vez por minuto. */
export function touchMcpGrant(db: DB, g: McpGrantRow, at: Date): void {
  if (g.last_used_at && at.getTime() - new Date(g.last_used_at).getTime() < 60_000) return;
  db.prepare('UPDATE mcp_grants SET last_used_at = ? WHERE id = ?').run(nowIso(at), g.id);
}

export function insertMcpToken(db: DB, t: { hash: string; grantId: number; type: 'access' | 'refresh'; expiresAt: Date }): void {
  db.prepare('INSERT INTO mcp_tokens (token_hash, grant_id, type, expires_at) VALUES (?, ?, ?, ?)').run(t.hash, t.grantId, t.type, nowIso(t.expiresAt));
}

export function getMcpToken(db: DB, hash: string): McpTokenRow | undefined {
  return db.prepare('SELECT * FROM mcp_tokens WHERE token_hash = ?').get(hash) as McpTokenRow | undefined;
}

export function markMcpTokenUsed(db: DB, hash: string, at: Date): void {
  db.prepare('UPDATE mcp_tokens SET used_at = COALESCE(used_at, ?) WHERE token_hash = ?').run(nowIso(at), hash);
}

/** Borra códigos y tokens vencidos. */
export function pruneMcp(db: DB, now: Date): void {
  db.prepare('DELETE FROM mcp_codes WHERE expires_at <= ?').run(nowIso(now));
  db.prepare('DELETE FROM mcp_tokens WHERE expires_at <= ?').run(nowIso(now));
}
