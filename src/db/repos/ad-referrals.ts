import { type DB, nowIso } from '../database.js';
import type { AdReferral } from '../../whatsapp/adapter.js';

/** Guarda de qué anuncio llegó un mensaje (una vez por mensaje). */
export function insertAdReferral(
  db: DB,
  r: { connectionId: string; contactId: number; waMessageId: string; ad: AdReferral; at: Date },
): void {
  db.prepare(
    `INSERT OR IGNORE INTO ad_referrals (connection_id, contact_id, wa_message_id, ad_id, ad_title, source_url, ctwa_clid, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(r.connectionId, r.contactId, r.waMessageId, r.ad.id, r.ad.title ?? null, r.ad.url ?? null, r.ad.clid ?? null, nowIso(r.at));
}

/** Primer anuncio guardado en estos números (desde cuándo hay atribución por anuncio); null si ninguno. */
export function firstAdReferralAt(db: DB, ids: string[]): Date | null {
  const r = db
    .prepare('SELECT MIN(at) at FROM ad_referrals WHERE connection_id IN (SELECT value FROM json_each(?))')
    .get(JSON.stringify(ids)) as { at: string | null };
  return r.at ? new Date(r.at) : null;
}
