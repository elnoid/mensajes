import { type DB, nowIso } from '../database.js';

/** Aviso del bot para la dueña (lo que antes iba solo al chat «Yo»), visible en el panel. */
export type PanelNoticeRow = {
  id: number;
  connection_id: string;
  text: string;
  created_at: string;
  read_at: string | null;
};

export function addPanelNotice(db: DB, connectionId: string, text: string, now: Date): number {
  const info = db
    .prepare('INSERT INTO panel_notices (connection_id, text, created_at) VALUES (?, ?, ?)')
    .run(connectionId, text, nowIso(now));
  return Number(info.lastInsertRowid);
}

/** Avisos sin leer de esos números, del más nuevo al más antiguo. */
export function listUnreadNotices(db: DB, connectionIds: string[], limit = 20): PanelNoticeRow[] {
  if (connectionIds.length === 0) return [];
  const marks = connectionIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT * FROM panel_notices WHERE connection_id IN (${marks}) AND read_at IS NULL ORDER BY id DESC LIMIT ?`,
    )
    .all(...connectionIds, limit) as PanelNoticeRow[];
}

export function countUnreadNotices(db: DB, connectionIds: string[]): number {
  if (connectionIds.length === 0) return 0;
  const marks = connectionIds.map(() => '?').join(',');
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM panel_notices WHERE connection_id IN (${marks}) AND read_at IS NULL`)
    .get(...connectionIds) as { n: number };
  return row.n;
}

/** Marca como leídos los avisos de esos números. Devuelve cuántos. */
export function markNoticesRead(db: DB, connectionIds: string[], now: Date): number {
  if (connectionIds.length === 0) return 0;
  const marks = connectionIds.map(() => '?').join(',');
  return db
    .prepare(`UPDATE panel_notices SET read_at = ? WHERE connection_id IN (${marks}) AND read_at IS NULL`)
    .run(nowIso(now), ...connectionIds).changes;
}
