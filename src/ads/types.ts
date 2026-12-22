/**
 * Meta Ads (Facebook/Instagram): el panel lee cuánto se gastó por día y por anuncio para calcular la
 * inversión, lo que quedó y el ROAS del Resumen de ventas. Solo lectura: nunca crea ni cambia anuncios.
 * Todo pasa por `MetaAdsClient`; en los tests y en panel:demo se usa `FakeMetaAdsClient`.
 */

/** Datos de la cuenta publicitaria (para verificar el token y saber su moneda y zona horaria). */
export type AdAccountInfo = {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  /** false si Meta la tiene desactivada o cerrada (no gasta). */
  active?: boolean;
};

/** Gasto de un anuncio en un día (de la zona horaria de la cuenta publicitaria), en su moneda. */
export type AdSpendRow = {
  day: string;
  adId: string;
  adName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  spend: number;
};

export interface MetaAdsClient {
  account(adAccountId: string, token: string): Promise<AdAccountInfo>;
  /** Cuentas publicitarias que el token puede leer (para elegir una tras «Conectar con Facebook»). */
  adAccounts(token: string): Promise<AdAccountInfo[]>;
  /** Gasto por anuncio y día entre `since` y `until` (incluidos, "AAAA-MM-DD"). */
  dailyAdSpend(adAccountId: string, token: string, since: string, until: string): Promise<AdSpendRow[]>;
}

/** Lo que la persona aprobó en Facebook, según Meta. */
export type GrantedAds = {
  adsRead: boolean;
  /** Cuentas publicitarias compartidas (act_…). */
  ids: string[];
  /** Todos los permisos aprobados (para explicar qué falta). */
  scopes: string[];
  /** Problema que Meta informa del token, si hay. */
  problem?: string;
};

/**
 * «Conectar con Facebook» (Inicio de sesión con Facebook para empresas): la persona aprueba en
 * Facebook y vuelve al panel con un código, que se cambia por un token de solo lectura.
 */
export interface MetaLogin {
  /** Dirección de Facebook donde se aprueba; `state` vuelve igual y protege contra falsificaciones. */
  authorizeUrl(state: string): string;
  /** Cambia el código que devolvió Facebook por el token de acceso. */
  exchangeCode(code: string): Promise<string>;
  /** Qué se aprobó con este token. */
  grantedAdAccounts(token: string): Promise<GrantedAds>;
}

/** Error de Meta explicado para mostrar en el panel (`kind` para decidir qué ofrecer). */
export class MetaAdsError extends Error {
  constructor(
    readonly kind: 'token' | 'permiso' | 'cuenta' | 'red' | 'otro',
    message: string,
    /** Lo que respondió Meta tal cual (mensaje y código), para saber qué falta; nunca trae el token. */
    readonly detail = '',
  ) {
    super(detail ? `${message} ${detail}` : message);
    this.name = 'MetaAdsError';
  }
}

/** "act_123", "123" → "act_123"; null si no parece un id de cuenta publicitaria. */
export function normalizeAdAccountId(raw: string): string | null {
  const t = raw.trim().replace(/^act_/i, '');
  return /^\d{5,25}$/.test(t) ? `act_${t}` : null;
}
