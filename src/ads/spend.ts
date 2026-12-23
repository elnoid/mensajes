import type { DB } from '../db/database.js';
import { nowIso } from '../db/database.js';
import type { FlowOwner } from '../db/repos/flows.js';
import type { MetaConfig } from './config.js';
import { pesosPerUnit } from './fx.js';
import { type AdSpendRow, type MetaAdsClient, MetaAdsError } from './types.js';

/**
 * Gasto de Meta Ads del Resumen, con caché en la base: un día ya consultado no se vuelve a pedir,
 * salvo hoy y ayer (Meta los sigue ajustando), que se refrescan si la consulta tiene más de 15 minutos.
 * Si Meta falla, se usa lo que haya guardado y se informa el error.
 */
export const REFRESH_MS = 15 * 60_000;

export type SpendResult = {
  /** Gasto del período en pesos chilenos. */
  total: number;
  /** Gasto por día ("AAAA-MM-DD") en pesos chilenos. */
  byDay: Map<string, number>;
  /** Error de la última consulta (el total usa lo guardado). */
  error: MetaAdsError | null;
  /** Días del período que nunca se pudieron consultar (el total los cuenta como 0). */
  missing: number;
};

function fetchedAt(db: DB, owner: FlowOwner, account: string, days: string[]): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT day, fetched_at FROM ad_spend_days WHERE owner_id IS ? AND ad_account = ? AND day IN (SELECT value FROM json_each(?))`,
    )
    .all(owner, account, JSON.stringify(days)) as { day: string; fetched_at: string }[];
  return new Map(rows.map((r) => [r.day, r.fetched_at]));
}

/** Guarda el gasto de los días consultados (reemplaza lo anterior de esos días). */
export function storeAdSpend(db: DB, owner: FlowOwner, account: string, days: string[], rows: AdSpendRow[], at: Date): void {
  const inDays = new Set(days);
  db.transaction(() => {
    const del = db.prepare('DELETE FROM ad_spend WHERE owner_id IS ? AND ad_account = ? AND day = ?');
    const mark = db.prepare('DELETE FROM ad_spend_days WHERE owner_id IS ? AND ad_account = ? AND day = ?');
    const insDay = db.prepare('INSERT INTO ad_spend_days (owner_id, ad_account, day, fetched_at) VALUES (?, ?, ?, ?)');
    for (const d of days) {
      del.run(owner, account, d);
      mark.run(owner, account, d);
      insDay.run(owner, account, d, nowIso(at));
    }
    // Meta puede repetir un anuncio en un día (p. ej., entre páginas): se suman.
    const merged = new Map<string, AdSpendRow>();
    for (const r of rows) {
      if (!inDays.has(r.day)) continue;
      const key = `${r.day}|${r.adId}`;
      const prev = merged.get(key);
      merged.set(key, prev ? { ...prev, spend: prev.spend + r.spend } : r);
    }
    const ins = db.prepare(
      `INSERT INTO ad_spend (owner_id, ad_account, day, ad_id, ad_name, campaign_id, campaign_name, spend)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of merged.values()) ins.run(owner, account, r.day, r.adId, r.adName, r.campaignId, r.campaignName, r.spend);
  })();
}

/** Días consecutivos de `since` a `until` ("AAAA-MM-DD", incluidos). */
function dayRange(since: string, until: string): string[] {
  const out: string[] = [];
  const d = new Date(`${since}T00:00:00Z`);
  const end = new Date(`${until}T00:00:00Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/**
 * Gasto de los días pedidos (claves "AAAA-MM-DD"). `recentFrom`: desde qué día (ayer) se refresca lo
 * guardado si es más viejo que 15 minutos.
 */
export async function adSpendForDays(
  db: DB,
  client: MetaAdsClient,
  cfg: MetaConfig,
  owner: FlowOwner,
  days: string[],
  recentFrom: string,
  now: Date,
): Promise<SpendResult> {
  const account = cfg.cuenta;
  const seen = fetchedAt(db, owner, account, days);
  const stale = days.filter((d) => {
    const at = seen.get(d);
    if (!at) return true;
    return d >= recentFrom && now.getTime() - new Date(at).getTime() > REFRESH_MS;
  });
  let error: MetaAdsError | null = null;
  if (stale.length > 0) {
    const since = stale.reduce((a, b) => (a < b ? a : b));
    const until = stale.reduce((a, b) => (a > b ? a : b));
    try {
      const rows = await client.dailyAdSpend(account, cfg.token, since, until);
      storeAdSpend(db, owner, account, dayRange(since, until), rows, now);
    } catch (e) {
      error = e instanceof MetaAdsError ? e : new MetaAdsError('otro', 'No se pudo leer el gasto de Meta.');
    }
  }
  const byDay = new Map<string, number>();
  const rate = pesosPerUnit(db, cfg);
  for (const r of db
    .prepare(
      `SELECT day, SUM(spend) spend FROM ad_spend WHERE owner_id IS ? AND ad_account = ? AND day IN (SELECT value FROM json_each(?))
       GROUP BY day`,
    )
    .all(owner, account, JSON.stringify(days)) as { day: string; spend: number }[]) {
    byDay.set(r.day, r.spend * rate(r.day));
  }
  const known = fetchedAt(db, owner, account, days);
  return {
    total: [...byDay.values()].reduce((a, b) => a + b, 0),
    byDay,
    error,
    missing: days.filter((d) => !known.has(d)).length,
  };
}
