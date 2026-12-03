import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DB } from '../db/database.js';
import { createPanelSession, deleteExpiredSessions, deletePanelSession, getPanelSession } from '../db/repos/panel-auth.js';
import { getPanelUser } from '../db/repos/panel-users.js';

/** Duración de una sesión (absoluta: pasado el plazo hay que volver a entrar). */
export const SESSION_DAYS = 7;
const SESSION_MS = SESSION_DAYS * 86_400_000;

export function cookieName(https: boolean): string {
  // __Host-: el navegador solo la acepta con Secure, Path=/ y sin Domain.
  return https ? '__Host-sid' : 'sid';
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

/** Carga la sesión y el usuario de la cookie. Solo cuentan usuarios activos (aprobados y no desactivados). */
export function loadSession(db: DB, req: FastifyRequest, https: boolean, now: Date): void {
  req.user = null;
  req.session = null;
  const token = parseCookies(req.headers.cookie)[cookieName(https)];
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
  const session = getPanelSession(db, hashToken(token), now);
  if (!session) return;
  const user = getPanelUser(db, session.user_id);
  if (!user || user.status !== 'active') return;
  req.session = session;
  req.user = user;
}

export function startSession(db: DB, reply: FastifyReply, userId: number, https: boolean, now: Date): void {
  deleteExpiredSessions(db, now);
  const token = randomBytes(32).toString('base64url');
  createPanelSession(db, {
    tokenHash: hashToken(token),
    userId,
    csrfToken: randomBytes(24).toString('base64url'),
    at: now,
    expiresAt: new Date(now.getTime() + SESSION_MS),
  });
  reply.header('set-cookie', serializeCookie(cookieName(https), token, SESSION_MS / 1000, https));
}

export function endSession(db: DB, req: FastifyRequest, reply: FastifyReply, https: boolean): void {
  const token = parseCookies(req.headers.cookie)[cookieName(https)];
  if (token) deletePanelSession(db, hashToken(token));
  reply.header('set-cookie', serializeCookie(cookieName(https), '', 0, https));
}

function serializeCookie(name: string, value: string, maxAgeS: number, https: boolean): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${https ? '; Secure' : ''}`;
}
