import type { DB } from '../db/database.js';
import { nowIso } from '../db/database.js';
import type { ConnectionRow } from '../db/repos/connections.js';

/**
 * Avisos de arriba del Resumen de ventas, calculados sobre todos los números de la cuenta en este
 * momento (no dependen del período que se esté mirando).
 */
export type SalesAlert = { kind: 'numero_desconectado' | 'flujo_sin_ventas' | 'meta_ads' | 'anuncio_pierde'; text: string; href: string; action: string };

/** Ventana en la que se busca un flujo que dejó de vender. */
export const STALL_HOURS = 6;
/** Llegadas mínimas en la ventana para avisar (con menos, cero ventas puede ser normal). */
export const STALL_MIN_ARRIVALS = 5;
/** Ventas mínimas en los 7 días anteriores para decir que el flujo «vendía». */
export const STALL_MIN_PAST_SALES = 3;
/** Ventas que se esperaban en la ventana, con la conversión de los 7 días anteriores, para avisar. */
export const STALL_MIN_EXPECTED = 1.5;

/** Estados en los que el número no responde y alguien tiene que hacer algo (no un corte pasajero). */
const DOWN = new Set(['qr', 'logged_out', 'stopped']);

type FlowCounts = { name: string; arrived: number; paid: number };

function flowCounts(db: DB, ids: string[], from: Date, to: Date): Map<string, FlowCounts> {
  const params = [JSON.stringify(ids), nowIso(from), nowIso(to)];
  const out = new Map<string, FlowCounts>();
  const row = (name: string) => {
    let r = out.get(name);
    if (!r) out.set(name, (r = { name, arrived: 0, paid: 0 }));
    return r;
  };
  for (const r of db
    .prepare(
      `SELECT f.name, COUNT(*) n FROM flow_runs r JOIN flows f ON f.id = r.flow_id
       WHERE r.connection_id IN (SELECT value FROM json_each(?)) AND r.started_at >= ? AND r.started_at < ? GROUP BY f.name`,
    )
    .all(...params) as { name: string; n: number }[]) {
    row(r.name).arrived = r.n;
  }
  for (const r of db
    .prepare(
      `SELECT f.name, COUNT(*) n FROM payments p JOIN flow_runs r ON r.id = p.flow_run_id JOIN flows f ON f.id = r.flow_id
       WHERE p.connection_id IN (SELECT value FROM json_each(?)) AND p.status = 'valid' AND p.created_at >= ? AND p.created_at < ?
       GROUP BY f.name`,
    )
    .all(...params) as { name: string; n: number }[]) {
    row(r.name).paid = r.n;
  }
  return out;
}

export function salesAlerts(
  db: DB,
  numbers: ConnectionRow[],
  status: (id: string) => string,
  now: Date,
  conn: string,
): SalesAlert[] {
  const alerts: SalesAlert[] = [];
  for (const n of numbers) {
    if (!DOWN.has(status(n.id))) continue;
    alerts.push({
      kind: 'numero_desconectado',
      text: `«${n.name}» está desconectado: el bot no responde a nadie en ese número.`,
      href: `/c/${n.id}/numero`,
      action: 'Conectar',
    });
  }

  const ids = numbers.map((n) => n.id);
  const windowStart = new Date(now.getTime() - STALL_HOURS * 3_600_000);
  const recent = flowCounts(db, ids, windowStart, now);
  const before = flowCounts(db, ids, new Date(windowStart.getTime() - 7 * 86_400_000), windowStart);
  for (const r of recent.values()) {
    const past = before.get(r.name);
    if (!past || r.paid > 0 || r.arrived < STALL_MIN_ARRIVALS || past.paid < STALL_MIN_PAST_SALES || past.arrived === 0) continue;
    const rate = past.paid / past.arrived;
    if (rate * r.arrived < STALL_MIN_EXPECTED) continue;
    const oneIn = Math.max(1, Math.round(1 / rate));
    alerts.push({
      kind: 'flujo_sin_ventas',
      text: `«${r.name}» lleva ${STALL_HOURS} horas sin ventas: llegaron ${r.arrived.toLocaleString('es-CL')} clientas y en los 7 días anteriores compraba 1 de cada ${oneIn}.`,
      href: `/c/${conn}/embudo?flujo=${encodeURIComponent(r.name)}`,
      action: 'Ver el embudo',
    });
  }
  return alerts;
}
