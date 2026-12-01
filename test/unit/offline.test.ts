import { describe, expect, it } from 'vitest';
import { shouldProcessOffline } from '../../src/pipeline/offline.js';

const now = new Date('2026-12-01T12:00:00Z');
const min = (m: number) => new Date(now.getTime() - m * 60_000);

describe('mensajes atrasados', () => {
  it('nunca en la primera conexión (historial al vincular)', () => {
    expect(shouldProcessOffline(min(1), null, 60, now)).toBe(false);
  });

  it('sí si llegó tras la última vez en línea y dentro del margen', () => {
    expect(shouldProcessOffline(min(10), min(15), 60, now)).toBe(true);
  });

  it('no si el atraso supera el margen', () => {
    expect(shouldProcessOffline(min(90), min(120), 60, now)).toBe(false);
  });

  it('no si es anterior a la última vez en línea (ya procesado o historial)', () => {
    expect(shouldProcessOffline(min(30), min(10), 60, now)).toBe(false);
  });
});
