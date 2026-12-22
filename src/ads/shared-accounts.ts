import { type AdAccountInfo, type MetaAdsClient, MetaAdsError, type MetaLogin } from './types.js';

/** Cuentas aprobadas que se consultan como máximo (una consulta por cuenta). */
const MAX_GRANTED = 50;

/**
 * Cuentas publicitarias que la persona compartió en Facebook. Con un token de usuario, Meta las lista
 * directo (`me/adaccounts`). Con uno de usuario del sistema (el de la guía, que no vence) ese pedido
 * responde «(#200) Missing Permissions» o vacío: se le pregunta a Meta qué cuentas aprobó y se lee cada una.
 */
export async function sharedAdAccounts(client: MetaAdsClient, login: MetaLogin | undefined, token: string): Promise<AdAccountInfo[]> {
  let refused: MetaAdsError | null = null;
  try {
    const listed = await client.adAccounts(token);
    if (listed.length || !login) return listed;
  } catch (e) {
    if (!login || !(e instanceof MetaAdsError) || (e.kind !== 'permiso' && e.kind !== 'cuenta')) throw e;
    refused = e;
  }
  const granted = await login.grantedAdAccounts(token);
  if (!granted.adsRead) {
    const got = granted.scopes.length ? granted.scopes.join(', ') : 'ninguno';
    throw new MetaAdsError(
      'permiso',
      'Facebook aprobó la conexión sin el permiso «ads_read».',
      `Permisos que llegaron: ${got}.${granted.problem ? ` Meta dice: «${granted.problem}».` : ''} Revisa que META_CONFIG_ID sea la configuración que tiene ads_read, quita la conexión anterior en Facebook y vuelve a conectar.`,
    );
  }
  if (granted.ids.length === 0) {
    if (refused) {
      throw new MetaAdsError('permiso', 'Facebook no compartió ninguna cuenta publicitaria.', `Vuelve a conectar y elige tu cuenta publicitaria cuando Facebook lo pida. ${refused.detail}`);
    }
    return [];
  }
  const results = await Promise.allSettled(granted.ids.slice(0, MAX_GRANTED).map((id) => client.account(id, token)));
  const ok = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (ok.length === 0) throw (results[0] as PromiseRejectedResult).reason;
  return ok;
}
