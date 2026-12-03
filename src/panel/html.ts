import { localParts } from '../core/time.js';

/**
 * HTML con escape automático: todo lo que se interpola se escapa, salvo otro `Html`.
 *   html`<p>${nombre}</p>` → seguro aunque `nombre` traiga "<script>".
 */
export class Html {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

type Part = Html | string | number | boolean | null | undefined | Part[];

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

function render(p: Part): string {
  if (p === null || p === undefined || p === false || p === true) return '';
  if (p instanceof Html) return p.value;
  if (Array.isArray(p)) return p.map(render).join('');
  return escapeHtml(String(p));
}

export function html(strings: TemplateStringsArray, ...values: Part[]): Html {
  let out = strings[0]!;
  values.forEach((v, i) => {
    out += render(v) + strings[i + 1]!;
  });
  return new Html(out);
}

/** Solo para HTML generado por el propio programa (p. ej. el SVG del QR). */
export function raw(s: string): Html {
  return new Html(s);
}

const TZ = 'America/Santiago';
const two = (n: number): string => String(n).padStart(2, '0');

/** "03-12-2026 15:30" en hora de Chile. */
export function fmtDateTime(iso: string | Date | null | undefined, timeZone = TZ): string {
  if (!iso) return '—';
  const p = localParts(new Date(iso), timeZone);
  return `${two(p.day)}-${two(p.month)}-${p.year} ${two(p.hour)}:${two(p.minute)}`;
}

/** "hoy 15:30", "ayer 09:10" o "28-11 18:00". */
export function fmtShort(iso: string | Date | null | undefined, now: Date, timeZone = TZ): string {
  if (!iso) return '—';
  const p = localParts(new Date(iso), timeZone);
  const n = localParts(now, timeZone);
  const y = localParts(new Date(now.getTime() - 86_400_000), timeZone);
  const hm = `${two(p.hour)}:${two(p.minute)}`;
  if (p.year === n.year && p.month === n.month && p.day === n.day) return `hoy ${hm}`;
  if (p.year === y.year && p.month === y.month && p.day === y.day) return `ayer ${hm}`;
  return `${two(p.day)}-${two(p.month)}${p.year === n.year ? '' : `-${p.year}`} ${hm}`;
}

/** "45 s", "30 min", "24 h", "7 días". */
export function fmtDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const min = seconds / 60;
  if (min < 60) return `${+min.toFixed(1)} min`;
  const h = min / 60;
  if (h < 48) return `${+h.toFixed(1)} h`;
  return `${+(h / 24).toFixed(1)} días`;
}
