import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readPendingToken, savePendingToken } from '../../src/ads/config.js';
import { GraphMetaAdsClient } from '../../src/ads/graph-client.js';
import { GraphMetaLogin } from '../../src/ads/login.js';
import { sharedAdAccounts } from '../../src/ads/shared-accounts.js';
import { MetaAdsError } from '../../src/ads/types.js';
import { loadConfig } from '../../src/core/config.js';

const SETTINGS = { appId: '111', appSecret: 'secreto-app', configId: '222', redirectUri: 'https://panel.ejemplo.cl/meta-ads/retorno' };

function fakeFetch(responses: { status?: number; body: unknown }[]) {
  const calls: { url: string; auth: string | null }[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    const r = responses.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fn, calls };
}

describe('Conectar con Facebook', () => {
  it('arma la dirección de Facebook con la configuración de empresas y sin la clave secreta', () => {
    const url = new URL(new GraphMetaLogin(SETTINGS).authorizeUrl('ventas.firma'));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v23.0/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '111',
      redirect_uri: SETTINGS.redirectUri,
      config_id: '222',
      response_type: 'code',
      override_default_response_type: 'true',
      state: 'ventas.firma',
    });
    expect(url.toString()).not.toContain('secreto-app');
  });

  it('cambia el código por el token; un código vencido se explica', async () => {
    const { fn, calls } = fakeFetch([{ body: { access_token: 'EAAB-nuevo', token_type: 'bearer' } }, { status: 400, body: { error: { code: 100, message: 'code expired' } } }]);
    const login = new GraphMetaLogin(SETTINGS, fn);
    expect(await login.exchangeCode('abc')).toBe('EAAB-nuevo');
    const u = new URL(calls[0]!.url);
    expect(u.pathname).toBe('/v23.0/oauth/access_token');
    expect(u.searchParams.get('code')).toBe('abc');
    expect(u.searchParams.get('redirect_uri')).toBe(SETTINGS.redirectUri);
    await expect(login.exchangeCode('viejo')).rejects.toThrow('Facebook no aceptó la aprobación');
  });

  it('lista las cuentas publicitarias que se compartieron (con el token en la cabecera)', async () => {
    const { fn, calls } = fakeFetch([
      {
        body: {
          data: [{ id: 'act_1', name: 'Costura', currency: 'CLP', timezone_name: 'America/Santiago', account_status: 1 }],
          paging: { next: 'https://graph.facebook.com/v23.0/me/adaccounts?after=x&access_token=FILTRADO' },
        },
      },
      { body: { data: [{ id: 'act_2', name: 'Vieja', currency: 'USD', account_status: 2 }] } },
    ]);
    const accounts = await new GraphMetaAdsClient(fn).adAccounts('EAAB-token');
    expect(accounts).toEqual([
      { id: 'act_1', name: 'Costura', currency: 'CLP', timezone: 'America/Santiago', active: true },
      { id: 'act_2', name: 'Vieja', currency: 'USD', timezone: '', active: false },
    ]);
    for (const c of calls) {
      expect(c.auth).toBe('Bearer EAAB-token');
      expect(c.url).not.toContain('access_token');
    }
  });

  it('un error de permiso trae lo que dijo Meta, para saber qué falta', async () => {
    const { fn } = fakeFetch([{ status: 403, body: { error: { code: 200, error_subcode: 1815694, message: '(#200) Requires ads_read permission' } } }]);
    await expect(new GraphMetaAdsClient(fn).adAccounts('EAAB-token')).rejects.toSatisfy(
      (e) => e instanceof MetaAdsError && e.kind === 'permiso' && e.detail === 'Meta dice: «(#200) Requires ads_read permission» (código 200/1815694).',
    );
  });

  it('con un token de usuario del sistema lee las cuentas que se aprobaron (debug_token)', async () => {
    const { fn, calls } = fakeFetch([
      { status: 403, body: { error: { code: 200, message: '(#200) Missing Permissions' } } },
      { body: { data: { scopes: ['ads_read'], granular_scopes: [{ scope: 'business_management', target_ids: ['999999'] }, { scope: 'ads_read', target_ids: ['1234567', '7654321'] }] } } },
      { body: { name: 'Costura', currency: 'CLP', timezone_name: 'America/Santiago', account_status: 1 } },
      { status: 403, body: { error: { code: 200, message: 'no' } } },
    ]);
    const accounts = await sharedAdAccounts(new GraphMetaAdsClient(fn), new GraphMetaLogin(SETTINGS, fn), 'SYS-token');
    expect(accounts).toEqual([{ id: 'act_1234567', name: 'Costura', currency: 'CLP', timezone: 'America/Santiago', active: true }]);
    const debug = new URL(calls[1]!.url);
    expect(debug.pathname).toBe('/v23.0/debug_token');
    expect(debug.searchParams.get('input_token')).toBe('SYS-token');
    expect(calls[1]!.auth).toBe('Bearer 111|secreto-app');
    expect(calls.map((c) => c.url).join()).not.toContain('secreto-app');
    expect(calls[2]!.url).toContain('/act_1234567?');
    expect(calls[2]!.auth).toBe('Bearer SYS-token');
  });

  it('si no se aprobó ads_read o ninguna cuenta, dice qué hacer', async () => {
    const denied = { status: 403, body: { error: { code: 200, message: '(#200) Missing Permissions' } } };
    const run = (granular_scopes: unknown[]) => {
      const { fn } = fakeFetch([denied, { body: { data: { granular_scopes } } }]);
      return sharedAdAccounts(new GraphMetaAdsClient(fn), new GraphMetaLogin(SETTINGS, fn), 't');
    };
    await expect(run([{ scope: 'public_profile' }])).rejects.toThrow('sin el permiso «ads_read»');
    await expect(run([{ scope: 'ads_read' }])).rejects.toThrow('no compartió ninguna cuenta publicitaria');
  });

  it('un error de red no se confunde con un código vencido', async () => {
    const fn = (async () => {
      throw new Error('sin red');
    }) as typeof fetch;
    await expect(new GraphMetaLogin(SETTINGS, fn).exchangeCode('abc')).rejects.toSatisfy((e) => e instanceof MetaAdsError && e.kind === 'red');
  });
});

describe('token pendiente mientras se elige la cuenta', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('se guarda con permisos 600 y vence a los 30 minutos', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'meta-pendiente-'));
    const t0 = new Date('2026-12-16T12:00:00Z');
    savePendingToken(dir, 'EAAB-pendiente', t0);
    expect(statSync(path.join(dir, 'meta-pendiente.json')).mode & 0o777).toBe(0o600);
    expect(readPendingToken(dir, new Date(t0.getTime() + 29 * 60_000))).toBe('EAAB-pendiente');
    expect(readPendingToken(dir, new Date(t0.getTime() + 30 * 60_000))).toBeNull();
    expect(readPendingToken(dir, t0)).toBeNull(); // al vencer se borra
  });
});

describe('configuración de «Conectar con Facebook» en .env', () => {
  const base = { DATA_DIR: './data' };
  const full = { ...base, META_APP_ID: '111', META_APP_SECRET: 's', META_CONFIG_ID: '222', PANEL_URL: 'https://panel.ejemplo.cl/' };

  it('sin variables no se ofrece; con las 4 arma la dirección de vuelta', () => {
    expect(loadConfig(base).metaLogin).toBeNull();
    expect(loadConfig(full).metaLogin).toEqual({
      appId: '111',
      appSecret: 's',
      configId: '222',
      redirectUri: 'https://panel.ejemplo.cl/meta-ads/retorno',
    });
    expect(loadConfig({ ...full, PANEL_URL: 'http://localhost:3000' }).metaLogin?.redirectUri).toBe('http://localhost:3000/meta-ads/retorno');
  });

  it('a medias o sin https no arranca y dice qué falta', () => {
    expect(() => loadConfig({ ...base, META_APP_ID: '111' })).toThrow('falta META_APP_SECRET, META_CONFIG_ID, PANEL_URL');
    expect(() => loadConfig({ ...full, PANEL_URL: 'http://panel.ejemplo.cl' })).toThrow('PANEL_URL debe empezar con https://');
    expect(() => loadConfig({ ...full, PANEL_URL: 'panel' })).toThrow('PANEL_URL no es una dirección válida');
  });

  it('META_APP_SECRET sola (firma del webhook de la API oficial de WhatsApp) no exige las demás', () => {
    const cfg = loadConfig({ ...base, META_APP_SECRET: 'a'.repeat(32) });
    expect(cfg.metaLogin).toBeNull();
    expect(cfg.meta.appSecret).toBe('a'.repeat(32));
  });
});
