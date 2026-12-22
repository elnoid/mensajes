import { type AdAccountInfo, type AdSpendRow, type MetaAdsClient, MetaAdsError } from './types.js';

/** Versión de la Graph API de Meta. Meta retira cada versión unos dos años después de publicarla. */
export const GRAPH_VERSION = 'v23.0';
export const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
const TIMEOUT_MS = 8000;
/** Páginas de resultados como máximo (500 filas cada una). */
const MAX_PAGES = 40;

type GraphError = { error?: { message?: string; code?: number; error_subcode?: number } };

/**
 * GET a la Graph API con los errores de Meta explicados. El token va en la cabecera Authorization
 * (nunca en la dirección, para que no quede en logs) y cada pedido se corta a los 8 segundos.
 */
export async function graphGet(fetchFn: typeof fetch, url: string, token?: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new MetaAdsError('red', 'No se pudo conectar con Meta. Intenta de nuevo en unos minutos.');
  }
  const body = (await res.json().catch(() => ({}))) as GraphError;
  if (res.ok && !body.error) return body;
  const code = body.error?.code;
  const said = body.error?.message?.replace(/\s+/g, ' ').trim().slice(0, 240);
  const detail = said ? `Meta dice: «${said}»${code !== undefined ? ` (código ${code}${body.error?.error_subcode ? `/${body.error.error_subcode}` : ''})` : ''}.` : '';
  if (code === 190) throw new MetaAdsError('token', 'Meta rechazó el token: venció o fue revocado. Genera uno nuevo y vuelve a conectar.');
  if (code === 10 || code === 200 || (code !== undefined && code >= 200 && code < 300)) {
    throw new MetaAdsError('permiso', 'El token no tiene permiso para leer esta cuenta publicitaria (necesita «ads_read»).', detail);
  }
  if (code === 100 || res.status === 404) throw new MetaAdsError('cuenta', 'Meta no encontró esa cuenta publicitaria. Revisa el número de cuenta.', detail);
  if (code === 4 || code === 17 || code === 613) throw new MetaAdsError('red', 'Meta pidió esperar (demasiadas consultas). Intenta en unos minutos.');
  throw new MetaAdsError('otro', 'Meta respondió con un error.', detail);
}

/** Cliente real de la Graph API (solo lectura). */
export class GraphMetaAdsClient implements MetaAdsClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  private get(url: string, token: string): Promise<unknown> {
    return graphGet(this.fetchFn, url, token);
  }

  async account(adAccountId: string, token: string): Promise<AdAccountInfo> {
    const r = (await this.get(`${GRAPH_BASE}/${adAccountId}?fields=name,currency,timezone_name,account_status`, token)) as {
      id?: string;
      name?: string;
      currency?: string;
      timezone_name?: string;
      account_status?: number;
    };
    return {
      id: adAccountId,
      name: r.name ?? adAccountId,
      currency: r.currency ?? 'CLP',
      timezone: r.timezone_name ?? '',
      active: r.account_status === undefined || r.account_status === 1,
    };
  }

  async adAccounts(token: string): Promise<AdAccountInfo[]> {
    const out: AdAccountInfo[] = [];
    let url: string | undefined = `${GRAPH_BASE}/me/adaccounts?fields=name,currency,timezone_name,account_status&limit=100`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const r = (await this.get(url, token)) as {
        data?: { id?: string; name?: string; currency?: string; timezone_name?: string; account_status?: number }[];
        paging?: { next?: string };
      };
      for (const d of r.data ?? []) {
        if (!d.id) continue;
        out.push({
          id: d.id,
          name: d.name ?? d.id,
          currency: d.currency ?? 'CLP',
          timezone: d.timezone_name ?? '',
          active: d.account_status === undefined || d.account_status === 1,
        });
      }
      url = r.paging?.next ? stripToken(r.paging.next) : undefined;
    }
    return out;
  }

  async dailyAdSpend(adAccountId: string, token: string, since: string, until: string): Promise<AdSpendRow[]> {
    const params = new URLSearchParams({
      level: 'ad',
      fields: 'ad_id,ad_name,campaign_id,campaign_name,spend',
      time_range: JSON.stringify({ since, until }),
      time_increment: '1',
      limit: '500',
    });
    const out: AdSpendRow[] = [];
    let url: string | undefined = `${GRAPH_BASE}/${adAccountId}/insights?${params}`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const r = (await this.get(url, token)) as {
        data?: { date_start?: string; ad_id?: string; ad_name?: string; campaign_id?: string; campaign_name?: string; spend?: string }[];
        paging?: { next?: string };
      };
      for (const d of r.data ?? []) {
        if (!d.date_start || !d.ad_id) continue;
        out.push({
          day: d.date_start,
          adId: d.ad_id,
          adName: d.ad_name ?? null,
          campaignId: d.campaign_id ?? null,
          campaignName: d.campaign_name ?? null,
          spend: Number(d.spend ?? 0) || 0,
        });
      }
      // La página siguiente trae el token en la dirección: se quita (va en la cabecera).
      url = r.paging?.next ? stripToken(r.paging.next) : undefined;
    }
    return out;
  }
}

function stripToken(next: string): string {
  const u = new URL(next);
  u.searchParams.delete('access_token');
  return u.toString();
}
