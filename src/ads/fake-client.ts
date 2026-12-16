import { type AdAccountInfo, type AdSpendRow, type MetaAdsClient, MetaAdsError } from './types.js';

/** Meta Ads falso para tests y panel:demo: gasto fijado a mano y errores programables. */
export class FakeMetaAdsClient implements MetaAdsClient {
  info: AdAccountInfo = { id: 'act_1234567', name: 'Cuenta de prueba', currency: 'CLP', timezone: 'America/Santiago' };
  rows: AdSpendRow[] = [];
  /** Token que acepta (otro → error de token). */
  validToken = 'token-de-prueba';
  /** Si se fija, la próxima consulta falla con este error. */
  failNext: MetaAdsError | null = null;
  calls: { kind: 'account' | 'spend'; since?: string; until?: string }[] = [];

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
    return { ...this.info, id: adAccountId };
  }

  async dailyAdSpend(_adAccountId: string, token: string, since: string, until: string): Promise<AdSpendRow[]> {
    this.calls.push({ kind: 'spend', since, until });
    this.check(token);
    return this.rows.filter((r) => r.day >= since && r.day <= until);
  }
}
