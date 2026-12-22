import { z } from 'zod';
import type { DB } from '../db/database.js';
import { nowIso } from '../db/database.js';
import { dayKey } from '../panel/html.js';
import type { MetaConfig } from './config.js';

/**
 * Valor en pesos de la moneda de la cuenta publicitaria (pedido del 2026-12-22): se busca solo y se
 * guarda por día en la base (`fx_rates`, migración 17). El gasto de cada día se convierte con el último
 * cierre disponible ese día (fines de semana y feriados usan el del último día hábil), así que lo pasado
 * no cambia cuando se mueve el dólar. Si no hay internet, se usa lo último guardado.
 */
export type FxClose = { day: string; clp: number };

export interface FxSource {
  /** Valores del año para esa moneda; null si esta fuente no la tiene. */
  history(currency: string, year: number): Promise<FxClose[] | null>;
  /** Último valor de cierre conocido (respaldo, y para monedas sin historial). */
  latest(currency: string): Promise<number>;
}

const TZ = 'America/Santiago';
/** Cada cuánto se vuelve a buscar el valor de hoy si todavía no sale. */
const RECHECK_MS = 3 * 3_600_000;
/** Cada cuánto se reintenta si la consulta falló y no hay valor de hoy (con el de respaldo, se espera `RECHECK_MS`). */
const RETRY_MS = 10 * 60_000;
const TIMEOUT_MS = 5000;

const SeriesSchema = z.object({ serie: z.array(z.object({ fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}/), valor: z.number().positive() })) });
const LatestSchema = z.object({ result: z.literal('success'), rates: z.record(z.string(), z.number().positive()) });

/**
 * Dólar observado y euro del Banco Central de Chile (mindicador.cl; el valor de un día es el promedio de
 * las operaciones del día hábil anterior, es decir, el último cierre). Respaldo: open.er-api.com, que
 * publica una vez al día y tiene las demás monedas. Ninguna pide clave ni recibe datos del panel.
 */
export class HttpFxSource implements FxSource {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  private async json(url: string): Promise<unknown> {
    const res = await this.fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${new URL(url).host} respondió ${res.status}`);
    return res.json();
  }

  async history(currency: string, year: number): Promise<FxClose[] | null> {
    const code = currency === 'USD' ? 'dolar' : currency === 'EUR' ? 'euro' : null;
    if (!code) return null;
    const { serie } = SeriesSchema.parse(await this.json(`https://mindicador.cl/api/${code}/${year}`));
    return serie.map((s) => ({ day: s.fecha.slice(0, 10), clp: s.valor }));
  }

  async latest(currency: string): Promise<number> {
    const { rates } = LatestSchema.parse(await this.json('https://open.er-api.com/v6/latest/USD'));
    const clp = rates.CLP;
    const other = rates[currency];
    if (!clp || !other) throw new Error(`open.er-api.com no tiene ${currency}`);
    return clp / other;
  }
}

/** Valor fijo para tests y panel:demo. */
export class FakeFxSource implements FxSource {
  closes: Record<string, FxClose[]> = {};
  latestRates: Record<string, number> = {};
  fail = false;
  calls: string[] = [];

  async history(currency: string, year: number): Promise<FxClose[] | null> {
    this.calls.push(`${currency} ${year}`);
    if (this.fail) throw new Error('sin red');
    return this.closes[currency]?.filter((c) => c.day.startsWith(String(year))) ?? null;
  }

  async latest(currency: string): Promise<number> {
    this.calls.push(`${currency} último`);
    const r = this.latestRates[currency];
    if (this.fail || !r) throw new Error('sin red');
    return r;
  }
}

function store(db: DB, currency: string, closes: FxClose[], source: 'banco' | 'respaldo'): void {
  // El valor del Banco Central reemplaza al de respaldo; nunca al revés.
  const ins = db.prepare(
    `INSERT INTO fx_rates (currency, day, clp, source) VALUES (?, ?, ?, ?)
     ON CONFLICT (currency, day) DO UPDATE SET clp = excluded.clp, source = excluded.source
     WHERE excluded.source = 'banco' OR fx_rates.source = 'respaldo'`,
  );
  db.transaction(() => {
    for (const c of closes) ins.run(currency, c.day, c.clp, source);
  })();
}

/** Busca los valores que falten para convertir desde `since` hasta hoy. No falla: devuelve los problemas. */
export async function ensureRates(db: DB, fx: FxSource | undefined, currency: string, since: string, now: Date): Promise<Error[]> {
  if (!fx || currency === 'CLP') return [];
  const problems: Error[] = [];
  const today = dayKey(now, TZ);
  const thisYear = Number(today.slice(0, 4));
  // Unos días antes, para que un feriado de principio de año tenga un cierre anterior.
  const first = new Date(`${since < today ? since : today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - 10);
  const has = db.prepare('SELECT source FROM fx_rates WHERE currency = ? AND day = ?');
  const lastCheck = db.prepare('SELECT checked_at, ok FROM fx_checks WHERE currency = ? AND year = ?');
  const mark = db.prepare('INSERT OR REPLACE INTO fx_checks (currency, year, checked_at, ok) VALUES (?, ?, ?, ?)');

  for (let year = first.getUTCFullYear(); year <= thisYear; year++) {
    const check = lastCheck.get(currency, year) as { checked_at: string; ok: number } | undefined;
    if (check) {
      const age = now.getTime() - Date.parse(check.checked_at);
      if (age < (check.ok || has.get(currency, today) ? RECHECK_MS : RETRY_MS)) continue;
      if (check.ok && year < thisYear && Number(dayKey(new Date(check.checked_at), TZ).slice(0, 4)) > year) continue;
      if (check.ok && year === thisYear && has.get(currency, today)) continue;
    }
    let ok = true;
    let closes: FxClose[] | null = null;
    try {
      closes = await fx.history(currency, year);
      if (closes) store(db, currency, closes, 'banco');
    } catch (e) {
      ok = false;
      problems.push(e as Error);
    }
    if (closes === null && year === thisYear && !has.get(currency, today)) {
      try {
        store(db, currency, [{ day: today, clp: await fx.latest(currency) }], 'respaldo');
      } catch (e) {
        ok = false;
        problems.push(e as Error);
      }
    }
    mark.run(currency, year, nowIso(now), ok ? 1 : 0);
  }
  return problems;
}

export type FxRate = FxClose & { source: 'banco' | 'respaldo' };

/** Último cierre disponible ese día; null si no hay ninguno anterior. */
export function rateOn(db: DB, currency: string, day: string): FxRate | null {
  return (
    (db.prepare('SELECT day, clp, source FROM fx_rates WHERE currency = ? AND day <= ? ORDER BY day DESC LIMIT 1').get(currency, day) as
      | FxRate
      | undefined) ?? null
  );
}

/** Pesos por unidad para el gasto de cada día (sin cierre anterior: el primero que haya; sin ninguno: el de la conexión). */
export function pesosPerUnit(db: DB, cfg: MetaConfig): (day: string) => number {
  if (cfg.moneda === 'CLP') return () => 1;
  const cache = new Map<string, number>();
  const next = db.prepare('SELECT clp FROM fx_rates WHERE currency = ? ORDER BY day LIMIT 1');
  return (day) => {
    let r = cache.get(day);
    if (r === undefined) {
      r = rateOn(db, cfg.moneda, day)?.clp ?? (next.get(cfg.moneda) as { clp: number } | undefined)?.clp ?? cfg.pesosPorUnidad;
      cache.set(day, r);
    }
    return r;
  };
}
