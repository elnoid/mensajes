import type { QuietPolicy } from '../db/repos/jobs.js';
import { localDayAt, localParts, parseHHMM } from '../core/time.js';

/** Horario de silencio de una conexión, p. ej. 22:00–09:00 en America/Santiago. */
export type QuietHours = { start: string; end: string; timeZone: string };

function minutesOf(s: string): number {
  const { hour, minute } = parseHHMM(s);
  return hour * 60 + minute;
}

export function isQuiet(date: Date, q: QuietHours): boolean {
  const p = localParts(date, q.timeZone);
  const m = p.hour * 60 + p.minute;
  const start = minutesOf(q.start);
  const end = minutesOf(q.end);
  if (start === end) return false;
  return start < end ? m >= start && m < end : m >= start || m < end;
}

/** Primer instante posterior a `date` en que termina el silencio (la próxima hora `end` local). */
export function quietEnd(date: Date, q: QuietHours): Date {
  const { hour, minute } = parseHHMM(q.end);
  const today = localDayAt(date, 0, hour, minute, q.timeZone);
  return today.getTime() > date.getTime() ? today : localDayAt(date, 1, hour, minute, q.timeZone);
}

/**
 * Hora efectiva de un job según su política:
 * - always: se envía siempre (la clienta acaba de escribir).
 * - exact: hora pedida por la clienta; se respeta aunque caiga en silencio.
 * - defer: si cae en silencio, se corre al final del silencio.
 */
export function applyQuiet(runAt: Date, policy: QuietPolicy, q: QuietHours | null): Date {
  if (policy !== 'defer' || !q || !isQuiet(runAt, q)) return runAt;
  return quietEnd(runAt, q);
}
