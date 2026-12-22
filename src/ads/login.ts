import { GRAPH_BASE, GRAPH_VERSION, graphGet } from './graph-client.js';
import { type GrantedAds, type MetaLogin, MetaAdsError, normalizeAdAccountId } from './types.js';

/** Datos de la app de Meta para «Conectar con Facebook» (salen del .env; la clave secreta nunca se muestra). */
export type MetaLoginSettings = {
  appId: string;
  appSecret: string;
  /** Configuración del «Inicio de sesión con Facebook para empresas» (permiso ads_read, token que no vence). */
  configId: string;
  /** Dirección pública del panel a la que vuelve Facebook: https://<dominio>/meta-ads/retorno. */
  redirectUri: string;
};

/** Ruta del panel a la que vuelve Facebook (la misma para todos los números). */
export const META_LOGIN_RETURN_PATH = '/meta-ads/retorno';

/** Inicio de sesión real con Facebook. */
export class GraphMetaLogin implements MetaLogin {
  constructor(
    private readonly s: MetaLoginSettings,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  authorizeUrl(state: string): string {
    const q = new URLSearchParams({
      client_id: this.s.appId,
      redirect_uri: this.s.redirectUri,
      config_id: this.s.configId,
      response_type: 'code',
      override_default_response_type: 'true',
      state,
    });
    return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${q}`;
  }

  async exchangeCode(code: string): Promise<string> {
    const q = new URLSearchParams({
      client_id: this.s.appId,
      client_secret: this.s.appSecret,
      redirect_uri: this.s.redirectUri,
      code,
    });
    const r = (await graphGet(this.fetchFn, `${GRAPH_BASE}/oauth/access_token?${q}`).catch((e: unknown) => {
      // El código vence en minutos y sirve una sola vez: un error aquí casi siempre es eso.
      if (e instanceof MetaAdsError && e.kind !== 'red') {
        throw new MetaAdsError('token', 'Facebook no aceptó la aprobación (venció o ya se usó). Vuelve a pulsar «Conectar con Facebook».');
      }
      throw e;
    })) as { access_token?: string };
    if (!r.access_token) throw new MetaAdsError('otro', 'Facebook no entregó el acceso. Vuelve a pulsar «Conectar con Facebook».');
    return r.access_token;
  }

  async grantedAdAccounts(token: string): Promise<GrantedAds> {
    // Meta exige el token a revisar en la dirección; la de la app va en la cabecera. Nada de esto se registra.
    const r = (await graphGet(
      this.fetchFn,
      `${GRAPH_BASE}/debug_token?${new URLSearchParams({ input_token: token })}`,
      `${this.s.appId}|${this.s.appSecret}`,
    )) as { data?: { error?: { message?: string }; scopes?: string[]; granular_scopes?: { scope?: string; target_ids?: string[] }[] } };
    const isAds = (s: string | undefined) => s === 'ads_read' || s === 'ads_management';
    const granular = (r.data?.granular_scopes ?? []).filter((g) => isAds(g.scope));
    const ids = granular.flatMap((g) => g.target_ids ?? []).flatMap((id) => normalizeAdAccountId(String(id)) ?? []);
    const scopes = [...new Set([...(r.data?.scopes ?? []), ...(r.data?.granular_scopes ?? []).flatMap((g) => g.scope ?? [])])];
    const problem = r.data?.error?.message;
    return { adsRead: scopes.some(isAds), ids: [...new Set(ids)], scopes, ...(problem ? { problem } : {}) };
  }
}
