import { type AdAccountInfo, type AdSpendRow, type MetaAdsClient, MetaAdsError, type MetaLogin } from './types.js';

/** Meta Ads falso para tests y panel:demo: gasto fijado a mano y errores programables. */
export class FakeMetaAdsClient implements MetaAdsClient {
  info: AdAccountInfo = { id: 'act_1234567', name: 'Cuenta de prueba', currency: 'CLP', timezone: 'America/Santiago' };
  /** Cuentas que lista `adAccounts` (null: solo `info`). */
  accounts: AdAccountInfo[] | null = null;
  /** Como un token de usuario del sistema: Meta no deja listar las cuentas, solo leer cada una. */
  systemUser = false;
  rows: AdSpendRow[] = [];
  /** Token que acepta (otro → error de token). */
  validToken = 'token-de-prueba';
  /** Si se fija, la próxima consulta falla con este error. */
  failNext: MetaAdsError | null = null;
  calls: { kind: 'account' | 'accounts' | 'spend'; since?: string; until?: string }[] = [];

  private check(token: string): void {
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    if (token !== this.validToken) throw new MetaAdsError('token', 'Meta rechazó el token: venció o fue revocado. Genera uno nuevo y vuelve a conectar.');
  }

  async account(adAccountId: string, token: string): Promise<AdAccountInfo> {
    this.calls.push({ kind: 'account' });
    this.check(token);
    const listed = this.accounts?.find((a) => a.id === adAccountId);
    return listed ?? { ...this.info, id: adAccountId };
  }

  async adAccounts(token: string): Promise<AdAccountInfo[]> {
    this.calls.push({ kind: 'accounts' });
    this.check(token);
    if (this.systemUser) throw new MetaAdsError('permiso', 'Sin permiso.', 'Meta dice: «(#200) Missing Permissions» (código 200).');
    return this.accounts ?? [this.info];
  }

  async dailyAdSpend(_adAccountId: string, token: string, since: string, until: string): Promise<AdSpendRow[]> {
    this.calls.push({ kind: 'spend', since, until });
    this.check(token);
    return this.rows.filter((r) => r.day >= since && r.day <= until);
  }
}

/**
 * «Conectar con Facebook» falso: en vez de ir a Facebook vuelve directo al panel con un código que
 * vale por `token` (en panel:demo, el botón funciona sin salir del panel).
 */
export class FakeMetaLogin implements MetaLogin {
  validCode = 'codigo-de-prueba';
  /** Lo aprobado en Facebook, según Meta. */
  granted: { adsRead: boolean; ids: string[] } = { adsRead: true, ids: [] };
  constructor(public token = 'token-de-prueba') {}

  authorizeUrl(state: string): string {
    return `/meta-ads/retorno?${new URLSearchParams({ code: this.validCode, state })}`;
  }

  async exchangeCode(code: string): Promise<string> {
    if (code !== this.validCode) {
      throw new MetaAdsError('token', 'Facebook no aceptó la aprobación (venció o ya se usó). Vuelve a pulsar «Conectar con Facebook».');
    }
    return this.token;
  }

  async grantedAdAccounts(): Promise<{ adsRead: boolean; ids: string[] }> {
    return this.granted;
  }
}
