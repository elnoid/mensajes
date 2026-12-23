import { describe, expect, it } from 'vitest';
import { ensureRates, FakeFxSource, HttpFxSource, pesosPerUnit, rateOn } from '../../src/ads/fx.js';
import type { MetaConfig } from '../../src/ads/config.js';
import { migrate, openDatabase } from '../../src/db/database.js';

const cfg: MetaConfig = { cuenta: 'act_1', token: 'token-de-prueba', nombre: 'P', moneda: 'USD', zona: '', pesosPorUnidad: 777, conectadaEl: '2026-12-01T00:00:00Z' };
const db0 = () => {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
};
const t0 = new Date('2026-12-22T15:00:00Z');
const later = (min: number) => new Date(t0.getTime() + min * 60_000);

describe('valor del dólar', () => {
  it('lee el historial del Banco Central y el respaldo diario', async () => {
    const urls: string[] = [];
    const fx = new HttpFxSource((async (url: string) => {
      urls.push(url);
      return new Response(
        JSON.stringify(
          url.includes('mindicador')
            ? { codigo: 'dolar', serie: [{ fecha: '2026-12-22T03:00:00.000Z', valor: 952.31 }] }
            : { result: 'success', rates: { USD: 1, CLP: 950, PEN: 3.8 } },
        ),
      );
    }) as typeof fetch);
    expect(await fx.history('USD', 2026)).toEqual([{ day: '2026-12-22', clp: 952.31 }]);
    expect(await fx.history('PEN', 2026)).toBeNull();
    expect(await fx.latest('PEN')).toBeCloseTo(250);
    await expect(fx.latest('XXX')).rejects.toThrow('no tiene XXX');
    expect(urls[0]).toBe('https://mindicador.cl/api/dolar/2026');
  });

  it('fin de semana y feriados usan el último cierre; no repite consultas y reintenta si falla', async () => {
    const db = db0();
    const fx = new FakeFxSource();
    fx.closes.USD = [{ day: '2026-12-18', clp: 900 }, { day: '2026-12-21', clp: 950 }, { day: '2026-12-23', clp: 999 }];
    expect(await ensureRates(db, fx, 'USD', '2026-12-10', t0)).toEqual([]);
    const rate = pesosPerUnit(db, cfg);
    expect(['2026-12-01', '2026-12-18', '2026-12-20', '2026-12-22'].map(rate)).toEqual([900, 900, 900, 950]);
    await ensureRates(db, fx, 'USD', '2026-12-10', later(60));
    expect(fx.calls).toEqual(['USD 2026']);
    fx.fail = true;
    expect(await ensureRates(db, fx, 'USD', '2026-12-10', later(200))).toHaveLength(2); // Banco Central y respaldo
    expect(pesosPerUnit(db, cfg)('2026-12-22')).toBe(950); // sigue con lo guardado
    const n = fx.calls.length;
    await ensureRates(db, fx, 'USD', '2026-12-10', later(205));
    expect(fx.calls).toHaveLength(n);
    fx.fail = false;
    fx.closes.USD.push({ day: '2026-12-22', clp: 960 });
    await ensureRates(db, fx, 'USD', '2026-12-10', later(211));
    expect(rateOn(db, 'USD', '2026-12-22')).toEqual({ day: '2026-12-22', clp: 960, source: 'banco' });
  });

  it('si el Banco Central no responde usa el respaldo, y después lo reemplaza', async () => {
    const db = db0();
    const fx = new FakeFxSource();
    fx.latestRates.USD = 940;
    const history = fx.history.bind(fx);
    fx.history = async () => {
      throw new Error('caído');
    };
    await ensureRates(db, fx, 'USD', '2026-12-22', t0);
    expect(rateOn(db, 'USD', '2026-12-22')).toMatchObject({ clp: 940, source: 'respaldo' });
    fx.history = history;
    fx.closes.USD = [{ day: '2026-12-22', clp: 951 }];
    await ensureRates(db, fx, 'USD', '2026-12-22', later(60));
    expect(rateOn(db, 'USD', '2026-12-22')).toMatchObject({ clp: 940 }); // con valor de hoy no insiste a cada rato
    await ensureRates(db, fx, 'USD', '2026-12-22', later(181));
    expect(rateOn(db, 'USD', '2026-12-22')).toMatchObject({ clp: 951, source: 'banco' });
  });

  it('a principio de año busca también el año anterior; en pesos no busca nada', async () => {
    const db = db0();
    const fx = new FakeFxSource();
    fx.closes.USD = [{ day: '2026-12-31', clp: 980 }];
    await ensureRates(db, fx, 'USD', '2027-01-01', new Date('2027-01-01T15:00:00Z'));
    expect(fx.calls).toEqual(['USD 2026', 'USD 2027']);
    expect(pesosPerUnit(db, cfg)('2027-01-01')).toBe(980);
    fx.calls = [];
    await ensureRates(db, fx, 'CLP', '2027-01-01', t0);
    expect(fx.calls).toEqual([]);
    expect(pesosPerUnit(db0(), cfg)('2027-01-01')).toBe(777); // sin ningún valor: el de la conexión
  });
});
