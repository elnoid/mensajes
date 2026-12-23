import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DB } from '../db/database.js';
import {
  deleteMcpGrant,
  getMcpClient,
  getMcpCode,
  getMcpGrant,
  getMcpToken,
  insertMcpCode,
  insertMcpToken,
  markMcpTokenUsed,
  type McpClientRow,
  type McpGrantRow,
  type McpKind,
  pruneMcp,
  redeemMcpCode,
  touchMcpGrant,
} from '../db/repos/mcp.js';
import { getPanelUser, isAdmin, type PanelUserRow } from '../db/repos/panel-users.js';

/**
 * Permisos del MCP con OAuth 2.1 (registro dinámico, PKCE S256, tokens de renovación de un solo uso).
 * El token dice a cuál de los dos MCP sirve; la cuenta y su rol se revisan de nuevo en cada pedido.
 */
export const MCP_PATHS: Record<McpKind, string> = { cliente: '/mcp', admin: '/mcp/admin' };
export const SCOPES = ['leer', 'escribir'] as const;

const CODE_MS = 5 * 60_000;
export const ACCESS_MS = 60 * 60_000;
export const REFRESH_MS = 60 * 86_400_000;
/** Si la respuesta de una renovación se pierde, el mismo token se puede volver a usar por este rato. */
const REUSE_GRACE_MS = 60_000;

const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const secret = (prefix: string): string => `${prefix}_${randomBytes(32).toString('base64url')}`;

const CLAUDE_HOSTS = new Set(['claude.ai', 'claude.com']);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const parseUrl = (s: string): URL | null => {
  try {
    return new URL(s);
  } catch {
    return null;
  }
};

/** Solo se vuelve a Claude o a un programa del mismo computador (Claude Code): nadie más puede pedir permiso. */
export function allowedRedirect(uri: string): boolean {
  const u = parseUrl(uri);
  if (!u || u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return CLAUDE_HOSTS.has(u.host);
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

/** ¿Es una de las direcciones registradas? En el mismo computador el puerto puede cambiar (RFC 8252). */
export function matchesRedirect(client: McpClientRow, uri: string): boolean {
  if (!allowedRedirect(uri)) return false;
  const u = new URL(uri);
  return (JSON.parse(client.redirect_json) as string[]).some((r) => {
    if (r === uri) return true;
    const x = new URL(r);
    return LOOPBACK.has(x.hostname) && x.protocol === u.protocol && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search;
  });
}

/** Qué MCP pide (`resource`); sin él, el de cuentas normales, que es el de menos permisos. */
export function kindOfResource(resource: string, base: string): McpKind | null {
  if (!resource) return 'cliente';
  const clean = resource.replace(/\/+$/, '');
  return (Object.keys(MCP_PATHS) as McpKind[]).find((k) => clean === base + MCP_PATHS[k]) ?? null;
}

export function createCode(
  db: DB,
  c: { userId: number; clientId: string; kind: McpKind; canWrite: boolean; redirectUri: string; challenge: string; at: Date },
): string {
  const code = secret('cod');
  insertMcpCode(db, {
    code_hash: hash(code),
    user_id: c.userId,
    client_id: c.clientId,
    kind: c.kind,
    can_write: c.canWrite,
    redirect_uri: c.redirectUri,
    challenge: c.challenge,
    expiresAt: new Date(c.at.getTime() + CODE_MS),
  });
  return code;
}

export type TokenResponse = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string };
export type TokenError = { error: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'invalid_target' | 'unsupported_grant_type' };

export const scopeText = (canWrite: boolean): string => (canWrite ? 'leer escribir' : 'leer');

/** La cuenta del permiso, si todavía puede usarlo. */
function userOf(db: DB, g: Pick<McpGrantRow, 'user_id' | 'kind'>): PanelUserRow | null {
  const u = getPanelUser(db, g.user_id);
  return u && u.status === 'active' && (g.kind !== 'admin' || isAdmin(u)) ? u : null;
}

function issue(db: DB, g: McpGrantRow, now: Date): TokenResponse {
  const access = secret('alo');
  const refresh = secret('alr');
  insertMcpToken(db, { hash: hash(access), grantId: g.id, type: 'access', expiresAt: new Date(now.getTime() + ACCESS_MS) });
  insertMcpToken(db, { hash: hash(refresh), grantId: g.id, type: 'refresh', expiresAt: new Date(now.getTime() + REFRESH_MS) });
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: scopeText(g.can_write === 1) };
}

/** `POST /oauth/token`: cambia un código por tokens, o renueva. */
export function exchange(db: DB, get: (name: string) => string, base: string, now: Date): TokenResponse | TokenError {
  return db.transaction((): TokenResponse | TokenError => {
    pruneMcp(db, now);
    const client = getMcpClient(db, get('client_id'));
    if (!client) return { error: 'invalid_client' };
    const wants = get('resource');
    const wrongTarget = (kind: McpKind) => Boolean(wants) && kindOfResource(wants, base) !== kind;

    if (get('grant_type') === 'authorization_code') {
      const code = getMcpCode(db, hash(get('code')));
      if (!code || code.client_id !== client.id) return { error: 'invalid_grant' };
      if (code.grant_id !== null) {
        // Un código usado dos veces pudo ser robado: se quita el permiso que creó.
        deleteMcpGrant(db, code.grant_id);
        return { error: 'invalid_grant' };
      }
      const verifier = get('code_verifier');
      const challenge = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
      const expected = Buffer.from(code.challenge);
      const pkce = /^[\w.~-]{43,128}$/.test(verifier) && challenge.length === expected.length && timingSafeEqual(challenge, expected);
      if (!pkce || get('redirect_uri') !== code.redirect_uri || !userOf(db, code)) return { error: 'invalid_grant' };
      if (wrongTarget(code.kind)) return { error: 'invalid_target' };
      return issue(db, redeemMcpCode(db, code, now), now);
    }

    if (get('grant_type') === 'refresh_token') {
      const token = getMcpToken(db, hash(get('refresh_token')));
      const grant = token?.type === 'refresh' ? getMcpGrant(db, token.grant_id) : undefined;
      if (!token || !grant || grant.client_id !== client.id) return { error: 'invalid_grant' };
      if (token.used_at && now.getTime() - new Date(token.used_at).getTime() > REUSE_GRACE_MS) {
        deleteMcpGrant(db, grant.id);
        return { error: 'invalid_grant' };
      }
      if (!userOf(db, grant)) return { error: 'invalid_grant' };
      if (wrongTarget(grant.kind)) return { error: 'invalid_target' };
      markMcpTokenUsed(db, token.token_hash, now);
      return issue(db, grant, now);
    }
    return { error: get('grant_type') ? 'unsupported_grant_type' : 'invalid_request' };
  })();
}

/** `POST /oauth/revocar`: Claude avisa que se desconectó. */
export function revoke(db: DB, clientId: string, token: string): void {
  const row = getMcpToken(db, hash(token));
  const grant = row && getMcpGrant(db, row.grant_id);
  if (grant && grant.client_id === clientId) deleteMcpGrant(db, grant.id);
}

export type McpSession = { user: PanelUserRow; grant: McpGrantRow };

/** Quién hace el pedido, si el token sirve para ese MCP y la cuenta sigue teniendo acceso. */
export function authenticate(db: DB, header: string | undefined, kind: McpKind, now: Date): McpSession | null {
  const m = /^Bearer (alo_[\w-]{43})$/i.exec(header ?? '');
  const token = m ? getMcpToken(db, hash(m[1]!)) : undefined;
  if (!token || token.type !== 'access' || token.expires_at <= now.toISOString()) return null;
  const grant = getMcpGrant(db, token.grant_id);
  const user = grant?.kind === kind ? userOf(db, grant) : null;
  if (!grant || !user) return null;
  touchMcpGrant(db, grant, now);
  return { user, grant };
}
