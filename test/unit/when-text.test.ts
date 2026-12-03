import { describe, expect, it } from 'vitest';
import { describeWhen } from '../../src/flows/when-text.js';

const NOW = new Date('2026-12-15T15:00:00Z'); // martes 15-dic 12:00 en Santiago
const at = (iso: string, explicit = false) => describeWhen(new Date(iso), explicit, NOW, 'America/Santiago');

describe('fecha del recordatorio en palabras', () => {
  it.each([
    ['2026-12-15T21:30:00Z', true, 'hoy a las 18:30'],
    ['2026-12-16T19:00:00Z', false, 'mañana en la tarde'],
    ['2026-12-16T13:00:00Z', false, 'mañana en la mañana'],
    ['2026-12-18T19:00:00Z', false, 'el viernes 18 en la tarde'],
    ['2026-12-18T23:00:00Z', false, 'el viernes 18 en la noche'],
    ['2026-12-31T13:00:00Z', false, 'el 31 de diciembre en la mañana'],
    ['2027-01-04T21:00:00Z', true, 'el 4 de enero a las 18:00'],
  ])('%s → %s', (iso, explicit, expected) => {
    expect(at(iso, explicit as boolean)).toBe(expected);
  });
});
