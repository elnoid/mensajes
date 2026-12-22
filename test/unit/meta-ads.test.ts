import { describe, expect, it } from 'vitest';
import type { MetaConfig } from '../../src/ads/config.js';
import { FakeMetaAdsClient } from '../../src/ads/fake-client.js';
import { GraphMetaAdsClient } from '../../src/ads/graph-client.js';
import { adSpendForDays } from '../../src/ads/spend.js';
import { MetaAdsError, normalizeAdAccountId } from '../../src/ads/types.js';
import { migrate, openDatabase } from '../../src/db/database.js';
import { parseRate } from '../../src/panel/routes/meta-ads.js';

const TOKEN = 'EAAB-token-secreto-1234';

function fakeFetch(responses: { status?: number; body: unknown }[]) {
  const calls: { url: string; auth: string | null }[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    const r = responses.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fn, calls };
}

describe('cliente de la Graph API', () => {
  it('manda el token en la cabecera, nunca en la dirección, y sigue las páginas', async () => {
    const { fn, calls } = fakeFetch([
      {
        body: {
          data: [{ date_start: '2026-12-15', ad_id: '1', ad_name: 'A', campaign_id: '9', campaign_name: 'C', spend: '1200.50' }],
          paging: { next: 'https://graph.facebook.com/v23.0/act_123/insights?after=x&access_token=FILTRADO' },
        },
      },
      { body: { data: [{ date_start: '2026-12-16', ad_id: '2', spend: '300' }] } },
    ]);
    const rows = await new GraphMetaAdsClient(fn).dailyAdSpend('act_123', TOKEN, '2026-12-15', '2026-12-16');
    expect(rows).toEqual([
      { day: '2026-12-15', adId: '1', adName: 'A', campaignId: '9', campaignName: 'C', spend: 1200.5 },
      { day: '2026-12-16', adId: '2', adName: null, campaignId: null, campaignName: null, spend: 300 },
    ]);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.auth).toBe(`Bearer ${TOKEN}`);
      expect(c.url).not.toContain('access_token');
      expect(c.url).not.toContain(TOKEN);
    }
    expect(decodeURIComponent(calls[0]!.url)).toContain('time_range={"since":"2026-12-15","until":"2026-12-16"}');
    expect(calls[0]!.url).toContain('level=ad');
  });

  it('explica los errores de Meta', async () => {
    const err = async (body: unknown, status = 400) => {
      const { fn } = fakeFetch([{ status, body }]);
      return new GraphMetaAdsClient(fn).account('act_123', TOKEN).catch((e: MetaAdsError) => e);
    };
    expect(await err({ error: { code: 190, message: 'expired' } })).toMatchObject({ kind: 'token' });
    expect(await err({ error: { code: 200 } })).toMatchObject({ kind: 'permiso' });
    expect(await err({ error: { code: 100 } })).toMatchObject({ kind: 'cuenta' });
    expect(await err({ error: { code: 17 } })).toMatchObject({ kind: 'red' });
    const failing = (async () => {
      throw new Error('ECONNRESET');
    }) as typeof fetch;
    expect(await new GraphMetaAdsClient(failing).account('act_1', TOKEN).catch((e: MetaAdsError) => e.kind)).toBe('red');
    const { fn } = fakeFetch([{ body: { id: 'act_123', name: 'Mi cuenta', currency: 'USD', timezone_name: 'America/Santiago' } }]);
    expect(await new GraphMetaAdsClient(fn).account('act_123', TOKEN)).toEqual({
      id: 'act_123',
      name: 'Mi cuenta',
      currency: 'USD',
      timezone: 'America/Santiago',
      active: true,
    });
  });

  it('número de cuenta y tipo de cambio escritos a mano', () => {
    expect(normalizeAdAccountId(' act_1234567 ')).toBe('act_1234567');
    expect(normalizeAdAccountId('1234567')).toBe('act_1234567');
    expect(normalizeAdAccountId('act_12a')).toBeNull();
    expect(parseRate('950')).toBe(950);
    expect(parseRate('1.020,5')).toBe(1020.5);
    expect(parseRate('$ 945,30')).toBe(945.3);
    expect(parseRate('0.95')).toBe(0.95);
    expect(parseRate('cero')).toBeNull();
    expect(parseRate('0')).toBeNull();
  });
});

describe('gasto con caché', () => {
  const cfg: MetaConfig = {
    cuenta: 'act_1234567',
    token: 'token-de-prueba',
    nombre: 'Prueba',
    moneda: 'USD',
    zona: 'America/Santiago',
    pesosPorUnidad: 1000,
    conectadaEl: '2026-12-01T00:00:00Z',
  };
  const t0 = new Date('2026-12-16T18:00:00Z');
  const later = (min: number) => new Date(t0.getTime() + min * 60_000);

  it('pide a Meta solo los días que faltan, y hoy y ayer cada 15 minutos', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    const meta = new FakeMetaAdsClient();
    meta.rows = [
      { day: '2026-12-10', adId: '1', adName: 'A', campaignId: null, campaignName: null, spend: 2 },
      { day: '2026-12-10', adId: '2', adName: 'B', campaignId: null, campaignName: null, spend: 1.5 },
      { day: '2026-12-16', adId: '1', adName: 'A', campaignId: null, campaignName: null, spend: 1 },
    ];
    const days = ['2026-12-10', '2026-12-11', '2026-12-15', '2026-12-16'];
    const first = await adSpendForDays(db, meta, cfg, null, days, '2026-12-15', t0);
    expect(first).toMatchObject({ total: 4500, error: null, missing: 0 }); // (2 + 1,5 + 1) USD × 1000
    expect(first.byDay.get('2026-12-10')).toBe(3500);
    expect(meta.calls).toEqual([{ kind: 'spend', since: '2026-12-10', until: '2026-12-16' }]);

    await adSpendForDays(db, meta, cfg, null, days, '2026-12-15', later(10));
    expect(meta.calls).toHaveLength(1); // todo guardado y fresco

    meta.rows.push({ day: '2026-12-16', adId: '2', adName: 'B', campaignId: null, campaignName: null, spend: 3 });
    const fresh = await adSpendForDays(db, meta, cfg, null, days, '2026-12-15', later(20));
    expect(meta.calls.at(-1)).toEqual({ kind: 'spend', since: '2026-12-15', until: '2026-12-16' }); // solo ayer y hoy
    expect(fresh.byDay.get('2026-12-16')).toBe(4000);

    meta.failNext = new MetaAdsError('red', 'sin red');
    const failed = await adSpendForDays(db, meta, cfg, null, days, '2026-12-15', later(40));
    expect(failed.error?.kind).toBe('red');
    expect(failed.total).toBe(7500); // lo guardado

    meta.failNext = new MetaAdsError('token', 'vencido');
    const never = await adSpendForDays(db, meta, cfg, null, ['2026-11-01'], '2026-12-15', later(50));
    expect(never).toMatchObject({ total: 0, missing: 1 });
  });
});
