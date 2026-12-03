import { localParts } from '../core/time.js';

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * Cuándo se le escribirá a la clienta, en palabras: "hoy a las 18:30", "mañana en la tarde",
 * "el viernes 18 en la tarde", "el 3 de enero en la mañana".
 */
export function describeWhen(at: Date, explicitTime: boolean, now: Date, timeZone: string): string {
  const a = localParts(at, timeZone);
  const n = localParts(now, timeZone);
  const dayIndex = (p: { year: number; month: number; day: number }) => Date.UTC(p.year, p.month - 1, p.day) / 86_400_000;
  const diff = dayIndex(a) - dayIndex(n);
  const day =
    diff === 0 ? 'hoy' : diff === 1 ? 'mañana' : diff < 7 ? `el ${DAYS[a.weekday]} ${a.day}` : `el ${a.day} de ${MONTHS[a.month - 1]}`;
  if (explicitTime) return `${day} a las ${String(a.hour).padStart(2, '0')}:${String(a.minute).padStart(2, '0')}`;
  const part = a.hour < 12 ? 'en la mañana' : a.hour < 19 ? 'en la tarde' : 'en la noche';
  return `${day} ${part}`;
}
