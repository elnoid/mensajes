import { localParts, zonedToUtc } from '../core/time.js';

/**
 * Período del Resumen: hoy, ayer, los últimos 7 o 30 días (con hoy) o un rango de fechas elegido.
 * Un período de un solo día se muestra por hora; uno más largo, por día.
 */
export type PeriodKey = 'hoy' | 'ayer' | '7' | '30' | 'rango';

export type Period = {
  key: PeriodKey;
  /** Inicio (incluido) y fin (excluido), en UTC. */
  from: Date;
  to: Date;
  /** true: 24 columnas por hora local; false: una columna por día local. */
  byHour: boolean;
  /** Inicio de cada columna (hora o día local). */
  buckets: Date[];
  /** "Hoy", "Últimos 7 días", "Del 1 al 5 de diciembre". */
  label: string;
  /** Parámetros de la dirección que reproducen el período ("periodo=7"), vacío para hoy. */
  query: string;
  /** Fechas del rango (AAAA-MM-DD) para rellenar el formulario. */
  desde: string;
  hasta: string;
  /** Problema con el rango pedido (se muestra y se usa hoy). */
  error?: string;
};

/** Rango más largo que se acepta, en días. */
export const MAX_RANGE_DAYS = 366;

const two = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date, tz: string) => {
  const p = localParts(d, tz);
  return `${p.year}-${two(p.month)}-${two(p.day)}`;
};

/**
 * Inicio del día local. Si la medianoche no existe (el día en que se adelanta la hora), el día
 * empieza en la primera hora que sí existe.
 */
function startOfDay(year: number, month: number, day: number, tz: string): Date {
  let t = zonedToUtc(year, month, day, 0, 0, tz);
  for (let i = 0; i < 3; i++) {
    const p = localParts(t, tz);
    if (p.year === year && p.month === month && p.day === day) return t;
    t = new Date(t.getTime() + 3_600_000);
  }
  return t;
}

/** Inicio del día local de `date` + n días. */
function dayAt(date: Date, n: number, tz: string): Date {
  const p = localParts(date, tz);
  const u = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
  return startOfDay(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate(), tz);
}

/** "2026-12-03" → inicio de ese día local; null si no es una fecha válida. */
function parseDay(s: string | undefined, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '');
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return startOfDay(y, mo, d, tz);
}

function dayStarts(from: Date, to: Date, tz: string): Date[] {
  const out: Date[] = [];
  for (let i = 0; ; i++) {
    const d = dayAt(from, i, tz);
    if (d >= to) return out;
    out.push(d);
  }
}

function hourStarts(day: Date, tz: string): Date[] {
  const p = localParts(day, tz);
  return Array.from({ length: 24 }, (_, h) => zonedToUtc(p.year, p.month, p.day, h, 0, tz));
}

const RANGE_FMT = new Map<string, Intl.DateTimeFormat>();
function rangeLabel(from: Date, lastDay: Date, tz: string): string {
  let f = RANGE_FMT.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: tz });
    RANGE_FMT.set(tz, f);
  }
  return `Del ${f.format(from)} al ${f.format(lastDay)}`;
}

export function parsePeriod(q: Record<string, string | undefined>, now: Date, tz: string): Period {
  const today = dayAt(now, 0, tz);
  const tomorrow = dayAt(now, 1, tz);
  const base = { desde: isoDay(dayAt(now, -6, tz), tz), hasta: isoDay(today, tz) };
  const day = (key: PeriodKey, start: Date, label: string, query: string, extra: Partial<Period> = {}): Period => ({
    key,
    from: start,
    to: dayAt(start, 1, tz),
    byHour: true,
    buckets: hourStarts(start, tz),
    label,
    query,
    ...base,
    ...extra,
  });
  const days = (n: 7 | 30): Period => {
    const from = dayAt(now, 1 - n, tz);
    return { key: String(n) as PeriodKey, from, to: tomorrow, byHour: false, buckets: dayStarts(from, tomorrow, tz),
      label: `Últimos ${n} días`, query: `periodo=${n}`, ...base };
  };

  const key = q.periodo ?? (q.dias === '30' ? '30' : 'hoy');
  if (key === 'ayer') return day('ayer', dayAt(now, -1, tz), 'Ayer', 'periodo=ayer');
  if (key === '7' || key === '30') return days(Number(key) as 7 | 30);
  if (key === 'rango') {
    const from = parseDay(q.desde, tz);
    const last = parseDay(q.hasta, tz);
    const fail = (error: string) => day('hoy', today, 'Hoy', '', { error, desde: q.desde ?? base.desde, hasta: q.hasta ?? base.hasta });
    if (!from || !last) return fail('Elige una fecha de inicio y una de fin.');
    if (from > last) return fail('La fecha de inicio va antes que la de fin.');
    if (from > today) return fail('El rango empieza en el futuro.');
    const end = last > today ? today : last;
    const to = dayAt(end, 1, tz);
    const buckets = dayStarts(from, to, tz);
    if (buckets.length > MAX_RANGE_DAYS) return fail(`El rango puede tener hasta ${MAX_RANGE_DAYS} días.`);
    const query = `periodo=rango&desde=${isoDay(from, tz)}&hasta=${isoDay(end, tz)}`;
    const range = { desde: isoDay(from, tz), hasta: isoDay(end, tz) };
    if (buckets.length === 1) {
      const label = from.getTime() === today.getTime() ? 'Hoy' : rangeLabel(from, from, tz).replace(/^Del (.*) al .*$/, 'El $1');
      return day('rango', from, label, query, range);
    }
    return { key: 'rango', from, to, byHour: false, buckets, label: rangeLabel(from, end, tz), query, ...range };
  }
  return day('hoy', today, 'Hoy', '');
}

/** Función que da la columna en la que cae un instante (ISO), o -1 si está fuera del período. */
export function bucketer(p: Period, tz: string): (iso: string) => number {
  const days = new Map(p.buckets.map((b, i) => [isoDay(b, tz), i]));
  return (iso) => {
    const at = new Date(iso);
    if (at < p.from || at >= p.to) return -1;
    return p.byHour ? localParts(at, tz).hour : (days.get(isoDay(at, tz)) ?? -1);
  };
}
