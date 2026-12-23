import type { PushTarget } from '../../push/types.js';
import { type DB, nowIso } from '../database.js';

/** Qué se notifica (cada cuenta elige). */
export const PUSH_KINDS = ['venta', 'espera', 'comprobante', 'vencer', 'desconectado'] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

export type PushSubscriptionRow = PushTarget & { id: number; user_id: number; created_at: string };

export type PushPrefs = { off: PushKind[]; hideNames: boolean };

/**
 * Guarda el teléfono en la cuenta que lo usa ahora. Va atado a su sesión: al salir (o si la sesión vence o se
 * cierra desde «Cuentas») se borra y deja de recibir.
 */
export function savePushSubscription(db: DB, s: PushTarget & { userId: number; sessionHash: string; at: Date }): void {
  db.prepare(
    `INSERT INTO push_subscriptions (user_id, session_hash, endpoint, p256dh, auth, subject, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET session_hash = excluded.session_hash, p256dh = excluded.p256dh, auth = excluded.auth,
       subject = excluded.subject,
       created_at = CASE WHEN user_id = excluded.user_id THEN created_at ELSE excluded.created_at END, user_id = excluded.user_id`,
  ).run(s.userId, s.sessionHash, s.endpoint, s.p256dh, s.auth, s.subject, nowIso(s.at));
}

/** Teléfonos de cuentas activas con la sesión vigente (de una cuenta o de todas). */
export function listPushSubscriptions(db: DB, now: Date, userId?: number): PushSubscriptionRow[] {
  return db
    .prepare(
      `SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth, p.subject, p.created_at FROM push_subscriptions p
       JOIN panel_sessions s ON s.token_hash = p.session_hash AND s.user_id = p.user_id AND s.expires_at > ?
       JOIN panel_users u ON u.id = p.user_id AND u.status = 'active'
       WHERE (? IS NULL OR p.user_id = ?) ORDER BY p.id`,
    )
    .all(nowIso(now), userId ?? null, userId ?? null) as PushSubscriptionRow[];
}

export function deletePushSubscription(db: DB, id: number): void {
  db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
}

export function deletePushEndpoint(db: DB, userId: number, endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
}

export function getPushPrefs(db: DB, userId: number): PushPrefs {
  const row = db.prepare('SELECT kinds_off, hide_names FROM push_prefs WHERE user_id = ?').get(userId) as
    | { kinds_off: string; hide_names: number }
    | undefined;
  return { off: row ? (JSON.parse(row.kinds_off) as PushKind[]) : [], hideNames: Boolean(row?.hide_names) };
}

export function setPushPrefs(db: DB, userId: number, p: PushPrefs): void {
  db.prepare(
    `INSERT INTO push_prefs (user_id, kinds_off, hide_names) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET kinds_off = excluded.kinds_off, hide_names = excluded.hide_names`,
  ).run(userId, JSON.stringify(p.off), p.hideNames ? 1 : 0);
}

export function wasPushed(db: DB, userId: number, key: string): boolean {
  return db.prepare('SELECT 1 FROM push_sent WHERE user_id = ? AND key = ?').get(userId, key) !== undefined;
}

export function markPushed(db: DB, userId: number, connectionId: string, key: string, at: Date): void {
  db.prepare('INSERT OR IGNORE INTO push_sent (user_id, connection_id, key, created_at) VALUES (?, ?, ?, ?)').run(
    userId, connectionId, key, nowIso(at),
  );
}

export function prunePushed(db: DB, before: Date): void {
  db.prepare('DELETE FROM push_sent WHERE created_at < ?').run(nowIso(before));
}
