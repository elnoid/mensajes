import { describe, expect, it } from 'vitest';
import { bucketer, parsePeriod } from '../../src/panel/period.js';

const TZ = 'America/Santiago';
// Miércoles 16 de diciembre de 2026, 15:30 en Santiago (UTC−3 en verano).
const NOW = new Date('2026-12-16T18:30:00Z');

describe('período del resumen', () => {
  it('hoy por hora (por defecto) y ayer', () => {
    const hoy = parsePeriod({}, NOW, TZ);
    expect(hoy).toMatchObject({ key: 'hoy', byHour: true, label: 'Hoy', query: '' });
    expect(hoy.from.toISOString()).toBe('2026-12-16T03:00:00.000Z');
    expect(hoy.buckets).toHaveLength(24);
    const at = bucketer(hoy, TZ);
    expect(at('2026-12-16T11:15:00Z')).toBe(8); // 08:15 en Santiago
    expect(at('2026-12-15T11:15:00Z')).toBe(-1);
    const ayer = parsePeriod({ periodo: 'ayer' }, NOW, TZ);
    expect(ayer.from.toISOString()).toBe('2026-12-15T03:00:00.000Z');
    expect(ayer.to.toISOString()).toBe('2026-12-16T03:00:00.000Z');
  });

  it('7 y 30 días por día, con hoy al final; «dias=30» sigue funcionando', () => {
    const siete = parsePeriod({ periodo: '7' }, NOW, TZ);
    expect(siete).toMatchObject({ byHour: false, label: 'Últimos 7 días', query: 'periodo=7' });
    expect(siete.buckets).toHaveLength(7);
    expect(bucketer(siete, TZ)('2026-12-16T20:00:00Z')).toBe(6);
    expect(bucketer(siete, TZ)('2026-12-10T04:00:00Z')).toBe(0);
    expect(parsePeriod({ dias: '30' }, NOW, TZ).buckets).toHaveLength(30);
  });

  it('rango: recorta el futuro, un solo día va por hora y avisa si las fechas no sirven', () => {
    const r = parsePeriod({ periodo: 'rango', desde: '2026-12-01', hasta: '2027-01-10' }, NOW, TZ);
    expect(r).toMatchObject({ key: 'rango', byHour: false, desde: '2026-12-01', hasta: '2026-12-16' });
    expect(r.buckets).toHaveLength(16);
    expect(r.label).toBe('Del 1 de diciembre de 2026 al 16 de diciembre de 2026');
    const uno = parsePeriod({ periodo: 'rango', desde: '2026-12-03', hasta: '2026-12-03' }, NOW, TZ);
    expect(uno).toMatchObject({ byHour: true, label: 'El 3 de diciembre de 2026' });
    expect(parsePeriod({ periodo: 'rango', desde: '2026-02-30', hasta: '2026-03-01' }, NOW, TZ).error).toMatch(/Elige/);
    expect(parsePeriod({ periodo: 'rango', desde: '2026-12-10', hasta: '2026-12-01' }, NOW, TZ).error).toMatch(/antes/);
    expect(parsePeriod({ periodo: 'rango', desde: '2024-01-01', hasta: '2026-12-01' }, NOW, TZ).error).toMatch(/366/);
    expect(parsePeriod({ periodo: 'rango', desde: '2027-01-01', hasta: '2027-01-02' }, NOW, TZ)).toMatchObject({ key: 'hoy' });
  });

  it('el día del cambio de hora sigue teniendo 24 columnas', () => {
    // Chile adelanta la hora el primer sábado de septiembre (2026-09-06 a las 00:00 → 01:00).
    const p = parsePeriod({ periodo: 'rango', desde: '2026-09-06', hasta: '2026-09-06' }, NOW, TZ);
    expect(p.buckets).toHaveLength(24);
    expect(bucketer(p, TZ)('2026-09-06T15:00:00Z')).toBe(12);
  });
});
