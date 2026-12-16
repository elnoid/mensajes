import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MetaAdsError } from '../../src/ads/types.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { insertPayment } from '../../src/db/repos/payments.js';
import { dayKey } from '../../src/panel/html.js';
import { CLIENTA } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const TOKEN = 'token-de-prueba';

async function setup() {
  env = await panelWithBot();
  await addUser(env.db, 'anto');
  await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Hola! Quiero coser', pushName: 'Ana' });
  await env.advance(60_000);
  const ana = findContactByPhone(env.db, 'ventas', CLIENTA.phone)!;
  insertPayment(env.db, { connectionId: 'ventas', contactId: ana.id, flowRunId: null, waMessageId: 'p1', amount: 30000, status: 'valid', at: env.clock.now() });
  const b = new Browser(env.app);
  await b.login('anto');
  const today = dayKey(env.clock.now(), 'America/Santiago');
  env.metaAds.rows = [{ day: today, adId: '1', adName: 'Video', campaignId: '7', campaignName: 'Invierno', spend: 10000 }];
  return { b };
}

// Los números de prueba no tienen dueña: su carpeta de cuenta es data/cuentas/sin-duena.
const configFile = () => path.join(env.dataDir, 'cuentas', 'sin-duena', 'meta.json');

describe('panel: Meta Ads', () => {
  it('sin conectar, el Resumen ofrece conectarlo', async () => {
    const { b } = await setup();
    const page = await b.get('/c/ventas');
    expect(page.body).toMatch(/Invertiste \(Meta\)<\/span><strong>—<\/strong><small><a href="\/c\/ventas\/meta-ads">Conectar Meta Ads<\/a>/);
    expect(page.body).not.toContain('<span>ROAS</span>');
    expect((await b.get('/c/ventas/meta-ads')).body).toContain('ads_read');
  });

  it('conectar verifica con Meta, guarda el token fuera de la base y el Resumen muestra inversión, lo que quedó y ROAS', async () => {
    const { b } = await setup();
    const bad = await b.post('/c/ventas/meta-ads', { cuenta: 'mi cuenta', token: TOKEN });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('Escribe el número de la cuenta publicitaria');
    const wrong = await b.post('/c/ventas/meta-ads', { cuenta: '1234567', token: 'otro-token-que-no-sirve' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.body).toContain('Meta rechazó el token');
    expect(wrong.body).not.toContain('otro-token-que-no-sirve'); // el token no vuelve al formulario
    expect(existsSync(configFile())).toBe(false);

    const ok = await b.post('/c/ventas/meta-ads', { cuenta: '1234567', token: TOKEN });
    expect(ok.headers.location).toBe('/c/ventas?aviso=meta_ads_conectada');
    const saved = JSON.parse(readFileSync(configFile(), 'utf8')) as { cuenta: string; token: string };
    expect(saved).toMatchObject({ cuenta: 'act_1234567', token: TOKEN });
    expect(statSync(configFile()).mode & 0o777).toBe(0o600);
    const dump = JSON.stringify(env.db.prepare("SELECT * FROM panel_audit").all());
    expect(dump).not.toContain(TOKEN);
    expect(listPanelAudit(env.db, 'ventas').map((a) => a.action)).toContain('meta_ads_conectar');

    const settings = await b.get('/c/ventas/meta-ads');
    expect(settings.body).toContain('Cuenta de prueba (act_1234567)');
    expect(settings.body).toContain('…ueba');
    expect(settings.body).not.toContain(TOKEN);

    const page = await b.get('/c/ventas');
    expect(page.body).toMatch(/Invertiste \(Meta\)<\/span><strong>\$10\.000<\/strong>/);
    expect(page.body).toMatch(/Te quedó<\/span><strong>\$20\.000<\/strong>/);
    expect(page.body).toContain('ventas de tus 2 números − inversión');
    expect(page.body).toContain('<span>ROAS</span><strong>3x</strong>');

    // Meta de ROAS: hoy 30.000 / 10.000 = 3 de 4
    await b.post('/c/ventas/meta', { tipo: 'roas', valor: '4' });
    const goal = await b.get('/c/ventas');
    expect(goal.body).toContain('<strong>Hoy vas en ROAS 3</strong> (75 %)');
    expect(goal.body).toContain('te falta llegar a 4');

    // Gasto mayor que las ventas: «Te quedó» negativo
    env.clock.advance(20 * 60_000);
    env.metaAds.rows[0]!.spend = 45000;
    const loss = await b.get('/c/ventas');
    expect(loss.body).toContain('conversion roas roas-bajo');
    expect(loss.body).toMatch(/kpi kpi-negativo"><span>Te quedó<\/span><strong>−\$15\.000<\/strong>/);

    // Un token vencido avisa arriba y se sigue viendo lo guardado
    env.clock.advance(20 * 60_000);
    env.metaAds.failNext = new MetaAdsError('token', 'Meta rechazó el token: venció o fue revocado. Genera uno nuevo y vuelve a conectar.');
    const expired = await b.get('/c/ventas');
    expect(expired.body).toContain('Meta rechazó el token: venció o fue revocado.');
    expect(expired.body).toContain('<a href="/c/ventas/meta-ads">Revisar la conexión</a>');
    expect(expired.body).toMatch(/Invertiste \(Meta\)<\/span><strong>\$45\.000<\/strong>/);

    const off = await b.post('/c/ventas/meta-ads/quitar');
    expect(off.headers.location).toBe('/c/ventas/meta-ads?aviso=meta_ads_desconectada');
    expect(existsSync(configFile())).toBe(false);
  });

  it('una cuenta publicitaria en dólares pide el tipo de cambio; cambiar la tasa mantiene el token', async () => {
    const { b } = await setup();
    env.metaAds.info = { ...env.metaAds.info, currency: 'USD' };
    env.metaAds.rows[0]!.spend = 10;
    const missing = await b.post('/c/ventas/meta-ads', { cuenta: 'act_1234567', token: TOKEN });
    expect(missing.statusCode).toBe(400);
    expect(missing.body).toContain('Tu cuenta publicitaria usa USD');
    await b.post('/c/ventas/meta-ads', { cuenta: 'act_1234567', token: TOKEN, tasa: '1.000' });
    expect((await b.get('/c/ventas')).body).toMatch(/Invertiste \(Meta\)<\/span><strong>\$10\.000<\/strong>/);
    const kept = await b.post('/c/ventas/meta-ads', { cuenta: 'act_1234567', token: '', tasa: '950' });
    expect(kept.statusCode).toBe(303);
    expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toMatchObject({ token: TOKEN, pesosPorUnidad: 950 });
  });

  it('otra cuenta no ve ni cambia la conexión ajena', async () => {
    await setup();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.get('/c/ventas/meta-ads')).statusCode).toBe(404);
    expect((await leo.post('/c/ventas/meta-ads', { cuenta: '1234567', token: TOKEN })).statusCode).toBe(404);
    expect((await leo.post('/c/ventas/meta-ads/quitar')).statusCode).toBe(404);
  });
});
