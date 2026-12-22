import type { DB } from '../db/database.js';
import { nowIso } from '../db/database.js';
import type { FlowOwner } from '../db/repos/flows.js';
import type { MetaConfig } from './config.js';
import { pesosPerUnit } from './fx.js';

/**
 * Ventas por anuncio. Una clienta «llegó» de un anuncio si escribió desde él (Click to WhatsApp) en el
 * período. Una venta (comprobante válido) es del último anuncio desde el que escribió esa clienta en
 * los 28 días anteriores al pago; si no escribió desde ninguno, es «sin anuncio».
 */
export const ATTRIBUTION_DAYS = 28;

export type AdSales = { adId: string | null; title: string | null; arrived: number; paid: number; amount: number };

export function salesByAd(db: DB, ids: string[], from: Date, to: Date): Map<string | null, AdSales> {
  const params = [JSON.stringify(ids), nowIso(from), nowIso(to)];
  const out = new Map<string | null, AdSales>();
  const row = (adId: string | null) => {
    let r = out.get(adId);
    if (!r) out.set(adId, (r = { adId, title: null, arrived: 0, paid: 0, amount: 0 }));
    return r;
  };
  for (const r of db
    .prepare(
      `SELECT ad_id, MAX(ad_title) title, COUNT(DISTINCT connection_id || ':' || contact_id) n FROM ad_referrals
       WHERE connection_id IN (SELECT value FROM json_each(?)) AND at >= ? AND at < ? GROUP BY ad_id`,
    )
    .all(...params) as { ad_id: string; title: string | null; n: number }[]) {
    const x = row(r.ad_id);
    x.arrived = r.n;
    x.title = r.title;
  }
  for (const r of db
    .prepare(
      `SELECT ad_id, COUNT(*) n, SUM(amount) amount FROM (
         SELECT COALESCE(p.amount, 0) amount,
           (SELECT a.ad_id FROM ad_referrals a WHERE a.connection_id = p.connection_id AND a.contact_id = p.contact_id
              AND a.at <= p.created_at AND a.at >= strftime('%Y-%m-%dT%H:%M:%fZ', p.created_at, '-${ATTRIBUTION_DAYS} days')
              ORDER BY a.at DESC, a.id DESC LIMIT 1) ad_id
         FROM payments p
         WHERE p.connection_id IN (SELECT value FROM json_each(?)) AND p.status = 'valid' AND p.created_at >= ? AND p.created_at < ?)
       GROUP BY ad_id`,
    )
    .all(...params) as { ad_id: string | null; n: number; amount: number }[]) {
    const x = row(r.ad_id);
    x.paid = r.n;
    x.amount = r.amount;
  }
  for (const r of out.values()) {
    if (r.adId !== null && r.title === null) {
      const t = db.prepare('SELECT ad_title FROM ad_referrals WHERE ad_id = ? AND ad_title IS NOT NULL ORDER BY at DESC LIMIT 1').get(r.adId) as
        | { ad_title: string }
        | undefined;
      r.title = t?.ad_title ?? null;
    }
  }
  return out;
}

export type AdSpend = { adId: string; adName: string | null; campaignName: string | null; spend: number };

/** Gasto guardado por anuncio en esos días (en pesos chilenos). */
export function spendByAd(db: DB, cfg: MetaConfig, owner: FlowOwner, days: string[]): Map<string, AdSpend> {
  const rows = db
    .prepare(
      `SELECT ad_id, day, MAX(ad_name) ad_name, MAX(campaign_name) campaign_name, SUM(spend) spend FROM ad_spend
       WHERE owner_id IS ? AND ad_account = ? AND day IN (SELECT value FROM json_each(?)) GROUP BY ad_id, day`,
    )
    .all(owner, cfg.cuenta, JSON.stringify(days)) as { ad_id: string; day: string; ad_name: string | null; campaign_name: string | null; spend: number }[];
  // Cada día con el valor de la moneda de ese día.
  const rate = pesosPerUnit(db, cfg);
  const larger = (a: string | null, b: string | null) => (a === null || (b !== null && b > a) ? b : a);
  const out = new Map<string, AdSpend>();
  for (const r of rows) {
    const prev = out.get(r.ad_id);
    out.set(r.ad_id, {
      adId: r.ad_id,
      adName: larger(prev?.adName ?? null, r.ad_name),
      campaignName: larger(prev?.campaignName ?? null, r.campaign_name),
      spend: (prev?.spend ?? 0) + r.spend * rate(r.day),
    });
  }
  return out;
}

/** Fila de la tabla «Ventas por anuncio»: ventas atribuidas y, si Meta Ads está conectado, gasto y ROAS. */
export type AdRow = {
  adId: string | null;
  name: string;
  campaign: string | null;
  spend: number | null;
  arrived: number;
  paid: number;
  amount: number;
  roas: number | null;
};

/** Junta ventas y gasto por anuncio: primero los que más gastaron, después los que más vendieron; «sin anuncio» al final. */
export function adRows(sales: Map<string | null, AdSales>, spend: Map<string, AdSpend> | null): AdRow[] {
  const ids = new Set<string>([...spend?.keys() ?? [], ...[...sales.keys()].filter((k): k is string => k !== null)]);
  const rows: AdRow[] = [...ids].map((id) => {
    const s = sales.get(id);
    const g = spend?.get(id);
    const cost = spend ? (g?.spend ?? 0) : null;
    return {
      adId: id,
      name: g?.adName ?? s?.title ?? `Anuncio ${id}`,
      campaign: g?.campaignName ?? null,
      spend: cost,
      arrived: s?.arrived ?? 0,
      paid: s?.paid ?? 0,
      amount: s?.amount ?? 0,
      roas: cost ? (s?.amount ?? 0) / cost : null,
    };
  });
  rows.sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0) || b.amount - a.amount || b.arrived - a.arrived || a.name.localeCompare(b.name));
  const none = sales.get(null);
  if (none && none.paid > 0) {
    rows.push({ adId: null, name: 'Sin anuncio', campaign: null, spend: null, arrived: 0, paid: none.paid, amount: none.amount, roas: null });
  }
  return rows;
}

/** Gasto mínimo en la ventana para avisar que un anuncio pierde (con menos, es ruido). */
export const LOSING_MIN_SPEND = 10_000;
/** Días de la ventana del aviso. */
export const LOSING_DAYS = 7;
/** Días mínimos con atribución guardada antes de avisar (si no, las ventas de antes no se cuentan). */
export const LOSING_MIN_TRACKED_DAYS = 3;

/** Anuncios con ROAS menor que 1 en la ventana (gasto ≥ mínimo), del que más pierde al que menos. */
export function losingAds(rows: AdRow[]): AdRow[] {
  return rows
    .filter((r) => r.adId !== null && r.spend !== null && r.spend >= LOSING_MIN_SPEND && r.amount < r.spend)
    .sort((a, b) => b.spend! - b.amount - (a.spend! - a.amount));
}
