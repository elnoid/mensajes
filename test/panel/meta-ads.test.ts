import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MetaAdsError } from '../../src/ads/types.js';
import { loginState } from '../../src/panel/routes/meta-ads.js';
import { insertAdReferral } from '../../src/db/repos/ad-referrals.js';
import { findContactByPhone, upsertContact } from '../../src/db/repos/contacts.js';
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
    expect(loss.body).toContain('kpi roas roas-bajo');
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

  it('una cuenta en dólares se convierte sola: cada día con el último cierre disponible ese día', async () => {
    const { b } = await setup();
    const now = env.clock.now().getTime();
    const day = (d: number) => dayKey(new Date(now - d * 86_400_000), 'America/Santiago');
    env.metaAds.info = { ...env.metaAds.info, currency: 'USD' };
    env.metaAds.rows = [
      { day: day(0), adId: '1', adName: 'Video', campaignId: '7', campaignName: 'Invierno', spend: 10 },
      { day: day(3), adId: '1', adName: 'Video', campaignId: '7', campaignName: 'Invierno', spend: 10 },
    ];
    // Sin valor no se conecta, y se dice por qué
    env.fx.fail = true;
    const missing = await b.post('/c/ventas/meta-ads', { cuenta: 'act_1234567', token: TOKEN });
    expect(missing.statusCode).toBe(400);
    expect(missing.body).toContain('No se pudo buscar cuántos pesos vale 1 USD');
    env.fx.fail = false;
    env.clock.advance(11 * 60_000);
    env.fx.closes.USD = [{ day: day(4), clp: 900 }, { day: day(1), clp: 1000 }]; // hoy todavía no sale
    expect((await b.get('/c/ventas/meta-ads')).body).not.toContain('name="tasa"');
    expect((await b.post('/c/ventas/meta-ads', { cuenta: 'act_1234567', token: TOKEN })).statusCode).toBe(303);
    expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toMatchObject({ moneda: 'USD', pesosPorUnidad: 1000 });
    const hoy = await b.get('/c/ventas');
    expect(hoy.body).toMatch(/Invertiste \(Meta\)<\/span><strong>\$10\.000<\/strong>/);
    expect(hoy.body).toContain('dólar a $1.000');
    const semana = await b.get('/c/ventas?periodo=7');
    expect(semana.body).toMatch(/Invertiste \(Meta\)<\/span><strong>\$19\.000<\/strong>/);
    expect(semana.body).toMatch(/Video<small class="campana">Invierno<\/small><\/td>\s*<td class="num">\$19\.000<\/td>/);
    expect((await b.get('/c/ventas/meta-ads')).body).toMatch(/dólar a \$1\.000[\s\S]*Último cierre \([\d-]+, Banco Central\)/);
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

  it('guarda de qué anuncio llegó cada clienta y muestra ventas, gasto y ROAS por anuncio; avisa si uno pierde', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Hola! Quiero coser', pushName: 'Ana', ad: { id: '9001', title: 'Clases de costura' } });
    await env.advance(60_000);
    const ana = findContactByPhone(env.db, 'ventas', CLIENTA.phone)!;
    expect(env.db.prepare('SELECT ad_id, ad_title FROM ad_referrals WHERE contact_id = ?').get(ana.id)).toEqual({
      ad_id: '9001',
      ad_title: 'Clases de costura',
    });
    insertPayment(env.db, { connectionId: 'ventas', contactId: ana.id, flowRunId: null, waMessageId: 'p1', amount: 30000, status: 'valid', at: env.clock.now() });
    const b = new Browser(env.app);
    await b.login('anto');

    // Sin Meta Ads: ventas por anuncio, sin gasto ni ROAS
    const plain = await b.get('/c/ventas');
    expect(plain.body).toContain('Ventas por anuncio');
    expect(plain.body).toContain('Clases de costura');
    expect(plain.body).not.toMatch(/<th class="num">ROAS<\/th>/);

    // Con Meta Ads: un anuncio que vende y otro que solo gasta (desde hace 5 días, con atribución guardada)
    const now = env.clock.now().getTime();
    const day = (d: number) => dayKey(new Date(now - d * 86_400_000), 'America/Santiago');
    const bea = upsertContact(env.db, 'ventas', { phone: '56933333333' });
    insertAdReferral(env.db, { connectionId: 'ventas', contactId: bea.id, waMessageId: 'r-bea', ad: { id: '9002', title: 'Carrusel' }, at: new Date(now - 5 * 86_400_000) });
    env.metaAds.rows = [
      { day: day(0), adId: '9001', adName: 'Video tutorial', campaignId: '7', campaignName: 'Invierno', spend: 10000 },
      { day: day(1), adId: '9002', adName: 'Carrusel testimonios', campaignId: '7', campaignName: 'Invierno', spend: 8000 },
      { day: day(2), adId: '9002', adName: 'Carrusel testimonios', campaignId: '7', campaignName: 'Invierno', spend: 7000 },
    ];
    await b.post('/c/ventas/meta-ads', { cuenta: '1234567', token: TOKEN });
    const week = await b.get('/c/ventas?periodo=7');
    expect(week.body).toMatch(/Carrusel testimonios<small class="campana">Invierno<\/small><\/td>\s*<td class="num">\$15\.000<\/td>/);
    expect(week.body).toMatch(/Video tutorial<small class="campana">Invierno<\/small><\/td>\s*<td class="num">\$10\.000<\/td>\s*<td class="num">1<\/td>\s*<td class="num">1<\/td>\s*<td class="num">\$30\.000<\/td>\s*<td class="num">3x<\/td>/);
    expect(week.body).toContain('class="fila-pierde"');
    // El aviso solo cuenta lo de después de conectar: recién conectada, nada; conectada hace 5 días, sí
    expect(week.body).not.toContain('gasta más de lo que vende');
    const cfg = JSON.parse(readFileSync(configFile(), 'utf8')) as { conectadaEl: string };
    const conectadaEl = new Date(now - 5 * 86_400_000).toISOString();
    writeFileSync(configFile(), JSON.stringify({ ...cfg, conectadaEl }));
    await b.post('/c/ventas/meta-ads', { cuenta: '1234567', token: TOKEN }); // renovar el token no reinicia la fecha
    expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toMatchObject({ conectadaEl });
    const later = await b.get('/c/ventas?periodo=7');
    expect(later.body).toMatch(/El anuncio «Carrusel testimonios» gastó \$15\.000 desde el [^»]+ y vendió \$0 \(ROAS 0\): gasta más de lo que vende\./);
    expect(later.body).toContain('href="/c/ventas?periodo=7#anuncios">Ver anuncios</a>');
  });
  describe('Conectar con Facebook', () => {
    const pendingFile = () => path.join(env.dataDir, 'cuentas', 'sin-duena', 'meta-pendiente.json');

    /** Pulsa el botón y devuelve la dirección de vuelta que daría Facebook. */
    async function approve(b: Browser) {
      const go = await b.get('/c/ventas/meta-ads/facebook');
      expect(go.statusCode).toBe(303);
      const back = String(go.headers.location);
      expect(back).toMatch(/^\/meta-ads\/retorno\?code=codigo-de-prueba&state=ventas\./);
      return back;
    }

    it('con una sola cuenta en pesos conecta directo, sin pegar nada', async () => {
      const { b } = await setup();
      const page = await b.get('/c/ventas/meta-ads');
      expect(page.body).toContain('<a class="boton primario boton-facebook" href="/c/ventas/meta-ads/facebook" hx-boost="false">Conectar con Facebook</a>');
      expect(page.body).toContain('Conectar pegando un token');

      const done = await b.get(await approve(b));
      expect(done.headers.location).toBe('/c/ventas?aviso=meta_ads_conectada');
      expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toMatchObject({ cuenta: 'act_1234567', token: TOKEN });
      expect(statSync(configFile()).mode & 0o777).toBe(0o600);
      expect(existsSync(pendingFile())).toBe(false);
      const audit = JSON.stringify(env.db.prepare('SELECT * FROM panel_audit').all());
      expect(audit).toContain('facebook');
      expect(audit).not.toContain(TOKEN);
      expect((await b.get('/c/ventas')).body).toMatch(/Invertiste \(Meta\)<\/span><strong>\$10\.000<\/strong>/);
    });

    it('con varias cuentas deja elegir una (la que está en dólares se convierte sola)', async () => {
      const { b } = await setup();
      env.fx.closes.USD = [{ day: '2026-01-02', clp: 950 }];
      env.metaAds.accounts = [
        { ...env.metaAds.info },
        { id: 'act_7654321', name: 'Tienda USD', currency: 'USD', timezone: 'America/Santiago', active: true },
      ];
      const back = await b.get(await approve(b));
      expect(back.headers.location).toBe('/c/ventas/meta-ads/elegir');
      expect(statSync(pendingFile()).mode & 0o777).toBe(0o600);
      expect(existsSync(configFile())).toBe(false);

      const choose = await b.get('/c/ventas/meta-ads/elegir');
      expect(choose.body).toContain('Cuenta de prueba');
      expect(choose.body).toContain('Tienda USD');
      expect(choose.body).toContain('se convierte solo, con el valor del último cierre');
      expect(choose.body).not.toContain(TOKEN);

      const foreign = await b.post('/c/ventas/meta-ads/elegir', { cuenta: 'act_9999999' });
      expect(foreign.statusCode).toBe(400);
      expect(foreign.body).toContain('Elige una de las cuentas publicitarias.');

      const ok = await b.post('/c/ventas/meta-ads/elegir', { cuenta: 'act_7654321' });
      expect(ok.headers.location).toBe('/c/ventas?aviso=meta_ads_conectada');
      expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toMatchObject({ cuenta: 'act_7654321', nombre: 'Tienda USD', pesosPorUnidad: 950, token: TOKEN });
      expect(existsSync(pendingFile())).toBe(false);
      // Recargar la página de elegir ya conectada no muestra «vencido»
      expect((await b.get('/c/ventas/meta-ads/elegir')).headers.location).toBe('/c/ventas/meta-ads');
    });

    it('la elección vence a los 30 minutos y se puede cancelar', async () => {
      const { b } = await setup();
      env.metaAds.accounts = [{ ...env.metaAds.info }, { ...env.metaAds.info, id: 'act_7654321', name: 'Otra' }];
      await b.get(await approve(b));
      expect((await b.post('/c/ventas/meta-ads/elegir/cancelar')).headers.location).toBe('/c/ventas/meta-ads');
      expect(existsSync(pendingFile())).toBe(false);

      await b.get(await approve(b));
      env.clock.advance(31 * 60_000);
      expect((await b.get('/c/ventas/meta-ads/elegir')).headers.location).toBe('/c/ventas/meta-ads?aviso=meta_ads_expirada');
      expect((await b.post('/c/ventas/meta-ads/elegir', { cuenta: 'act_1234567' })).headers.location).toBe('/c/ventas/meta-ads?aviso=meta_ads_expirada');
      expect(existsSync(configFile())).toBe(false);
    });

    it('cancelar en Facebook o un código vencido no conecta nada', async () => {
      const { b } = await setup();
      const back = await approve(b);
      const state = new URL(back, 'http://x').searchParams.get('state')!;
      const cancelled = await b.get(`/meta-ads/retorno?error=access_denied&state=${encodeURIComponent(state)}`);
      expect(cancelled.headers.location).toBe('/c/ventas/meta-ads?aviso=meta_ads_cancelada');
      const stale = await b.get(`/meta-ads/retorno?code=viejo&state=${encodeURIComponent(state)}`);
      expect(stale.statusCode).toBe(400);
      expect(stale.body).toContain('Facebook no aceptó la aprobación');
      expect(existsSync(configFile())).toBe(false);
    });

    it('con un token de usuario del sistema usa las cuentas que se aprobaron en Facebook', async () => {
      const { b } = await setup();
      env.metaAds.systemUser = true;
      env.metaLogin.granted = { adsRead: true, ids: ['act_1234567', 'act_7654321'], scopes: ['ads_read'] };
      expect((await b.get(await approve(b))).headers.location).toBe('/c/ventas/meta-ads/elegir');
      expect((await b.get('/c/ventas/meta-ads/elegir')).body).toContain('act_7654321');
      expect((await b.post('/c/ventas/meta-ads/elegir', { cuenta: 'act_9999999' })).statusCode).toBe(400);
      expect((await b.post('/c/ventas/meta-ads/elegir', { cuenta: 'act_7654321' })).headers.location).toBe('/c/ventas?aviso=meta_ads_conectada');
      // Con una sola, conecta directo
      env.metaLogin.granted = { adsRead: true, ids: ['act_1234567'], scopes: ['ads_read'] };
      expect((await b.get(await approve(b))).headers.location).toBe('/c/ventas?aviso=meta_ads_conectada');
      env.metaLogin.granted = { adsRead: false, ids: [], scopes: ['public_profile'] };
      expect((await b.get(await approve(b))).body).toContain('sin el permiso «ads_read». Permisos que llegaron: public_profile.');
    });

    it('si Meta no deja ver las cuentas, muestra lo que respondió Meta', async () => {
      const { b } = await setup();
      const back = await approve(b);
      env.metaAds.failNext = new MetaAdsError('permiso', 'x', 'Meta dice: «(#200) Requires ads_read permission» (código 200).');
      const res = await b.get(back);
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain('Facebook no compartió ninguna cuenta publicitaria. Vuelve a conectar y elige tu cuenta publicitaria cuando Facebook lo pida. Meta dice: «(#200) Requires ads_read permission» (código 200).');
    });

    it('la vuelta de Facebook solo vale en la sesión que la pidió y para un número propio', async () => {
      const { b } = await setup();
      const back = await approve(b);
      // Otra sesión (aunque sea de alguien con acceso) no puede usar esa vuelta.
      const other = new Browser(env.app);
      await other.login('anto');
      expect((await other.get(back)).statusCode).toBe(400);
      // Firma inventada o de otro número
      expect((await b.get('/meta-ads/retorno?code=codigo-de-prueba&state=ventas.falsa')).statusCode).toBe(400);
      expect((await b.get(`/meta-ads/retorno?code=codigo-de-prueba&state=${encodeURIComponent(loginState(b.csrf, 'otra'))}`)).statusCode).toBe(303);
      // Una cuenta sin acceso a «ventas» no la conecta ni con una firma válida de su sesión
      await addUser(env.db, 'leo', { conns: ['otra'] });
      const leo = new Browser(env.app);
      await leo.login('leo');
      expect((await leo.get('/c/ventas/meta-ads/facebook')).statusCode).toBe(404);
      const forged = await leo.get(`/meta-ads/retorno?code=codigo-de-prueba&state=${encodeURIComponent(loginState(leo.csrf, 'ventas'))}`);
      expect(forged.statusCode).toBe(400);
      expect(existsSync(configFile())).toBe(true); // solo la conexión de «otra», hecha por anto
      // Sin sesión, pide iniciarla
      expect((await new Browser(env.app).get(back)).headers.location).toMatch(/^\/login\?siguiente=/);
    });
  });
});
