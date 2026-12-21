import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeIntentClassifier, FakeReceiptReader, FakeReplyWriter, FakeWhenParser } from '../../src/ai/fakes.js';
import { FakeClock } from '../../src/core/clock.js';
import { ConnectionManager } from '../../src/connections/manager.js';
import { openDatabase } from '../../src/db/database.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { flowOwnerOf } from '../../src/db/repos/flows.js';
import { listMessages } from '../../src/db/repos/messages.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { loadConnectionSetup } from '../../src/flows/loader.js';
import { buildPanel } from '../../src/panel/server.js';
import { liveFromManager } from '../../src/panel/start.js';
import { CloudAdapter } from '../../src/whatsapp/cloud/cloud-adapter.js';
import { MetaAppConfig } from '../../src/whatsapp/cloud/app-config.js';
import { CloudWebhookHub, signBody } from '../../src/whatsapp/cloud/webhook.js';
import { FLOWS_DIR, makeDataDir } from '../fixtures.js';
import { silentLog } from '../helpers.js';
import { AHORA, fakeMeta, mensajeDeTexto, PNID } from '../cloud-fakes.js';
import { addUser, Browser } from './helpers.js';

/** App Secret de mentira (32 hexadecimales, como los de Meta). */
const SECRETO = '0123456789abcdef0123456789abcdef';
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

/** Bot con el número «ventas» por la API oficial (Meta simulada) y el panel con su webhook. */
async function iniciar(opts: { appSecret?: string | null; desdePanel?: boolean } = {}) {
  const { dataDir, cleanup } = makeDataDir(['ventas']);
  const db = openDatabase(':memory:');
  const clock = new FakeClock(AHORA.toISOString());
  const meta = fakeMeta();
  const hub = new CloudWebhookHub();
  createConnection(db, 'ventas', 'Ventas');
  const setups = new Map<string, ReturnType<typeof loadConnectionSetup>>();
  const setupFor = (id: string) => {
    if (!setups.has(id)) setups.set(id, loadConnectionSetup({ flowsDir: FLOWS_DIR, dataDir }, id, flowOwnerOf(db, id)));
    return setups.get(id)!;
  };
  const manager = new ConnectionManager({
    db,
    log: silentLog,
    clock,
    ai: { intents: new FakeIntentClassifier(), receipts: new FakeReceiptReader(), when: new FakeWhenParser(), replies: new FakeReplyWriter() },
    random: () => 0.5,
    schedulerIntervalMs: 0,
    setup: setupFor,
    factory: (connectionId) =>
      new CloudAdapter({
        connectionId,
        credentials: { phoneNumberId: PNID, token: 'EAAG-token-de-prueba-123456' },
        hub,
        logger: silentLog,
        fetch: meta.fetch,
        now: () => clock.now(),
      }),
  });
  await manager.start('ventas');
  // Por defecto, como con el .env; `desdePanel`: sin nada en el .env (se completa en «Conexión con Meta»).
  const metaApp = opts.desdePanel
    ? new MetaAppConfig(dataDir)
    : new MetaAppConfig(dataDir, { appSecret: opts.appSecret === undefined ? SECRETO : opts.appSecret, verifyToken: 'palabra-secreta' });
  metaApp.ensureVerifyToken();
  const app = await buildPanel({
    db,
    log: silentLog,
    clock,
    live: liveFromManager(manager, setupFor, 1, setupFor),
    dataDir,
    metaWebhook: { hub, app: metaApp },
  });
  cleanups.push(async () => {
    await app.close();
    await manager.stopAll();
    db.close();
    cleanup();
  });
  const post = (body: unknown, firma: string | null = signBody(JSON.stringify(body), SECRETO)) =>
    app.inject({
      method: 'POST',
      url: '/meta/webhook',
      headers: { 'content-type': 'application/json', ...(firma ? { 'x-hub-signature-256': firma } : {}) },
      payload: JSON.stringify(body),
    });
  /** El webhook responde al tiro y el bot procesa después: se espera a que termine. */
  const procesado = () => new Promise<void>((r) => setTimeout(r, 30));
  return { db, app, meta, manager, post, procesado, metaApp, dataDir };
}

describe('webhook de la API oficial (/meta/webhook)', () => {
  it('Meta verifica la URL con el token correcto; con otro, 403', async () => {
    const t = await iniciar();
    const ok = await t.app.inject({ url: '/meta/webhook?hub.mode=subscribe&hub.verify_token=palabra-secreta&hub.challenge=12345' });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('12345');
    const malo = await t.app.inject({ url: '/meta/webhook?hub.mode=subscribe&hub.verify_token=otra&hub.challenge=12345' });
    expect(malo.statusCode).toBe(403);
  });

  it('un mensaje firmado llega al bot, que responde por la API (el flujo empieza)', async () => {
    const t = await iniciar();
    const res = await t.post(mensajeDeTexto('Hola! Quiero coser 😊'));
    expect(res.statusCode).toBe(200);
    await t.procesado();
    const contacto = findContactByPhone(t.db, 'ventas', '56911111111')!;
    expect(contacto.name).toBe('Ana');
    const mensajes = listMessages(t.db, 'ventas', contacto.id);
    expect(mensajes[0]).toMatchObject({ direction: 'in', body: 'Hola! Quiero coser 😊', wa_message_id: 'wamid.ENTRA1' });
    const primero = t.meta.sends()[0]!.json!;
    expect(primero).toMatchObject({ to: '56911111111', type: 'text' });
    expect(String((primero.text as { body: string }).body)).toMatch(/^¡Hola! 👋 Somos Anto y Leo/);
    // Meta reintenta avisos: el mismo id no se procesa dos veces
    await t.post(mensajeDeTexto('Hola! Quiero coser 😊'));
    await t.procesado();
    expect(listMessages(t.db, 'ventas', contacto.id).filter((m) => m.direction === 'in')).toHaveLength(1);
  });

  it('sin firma, con firma de otro secreto o sin App Secret configurado, no se acepta nada', async () => {
    const t = await iniciar();
    expect((await t.post(mensajeDeTexto('hola'), null)).statusCode).toBe(401);
    expect((await t.post(mensajeDeTexto('hola'), signBody(JSON.stringify(mensajeDeTexto('hola')), 'otro'))).statusCode).toBe(401);
    await t.procesado();
    expect(findContactByPhone(t.db, 'ventas', '56911111111')).toBeUndefined();

    const sinSecreto = await iniciar({ appSecret: null });
    expect((await sinSecreto.post(mensajeDeTexto('hola'))).statusCode).toBe(503);
  });

  it('no pide sesión ni CSRF, y el resto del panel sigue pidiendo sesión', async () => {
    const t = await iniciar();
    expect((await t.post(mensajeDeTexto('hola'))).statusCode).toBe(200);
    const panel = await t.app.inject({ url: '/c/ventas' });
    expect(panel.statusCode).toBe(303);
  });
});

describe('panel: «Conexión con Meta» (administradora)', () => {
  it('muestra la URL y el token; el App Secret se guarda en data/ (600) y desde ahí se aceptan los avisos', async () => {
    const t = await iniciar({ desdePanel: true });
    await addUser(t.db, 'admin');
    await addUser(t.db, 'anto', { conns: ['ventas'] });
    const b = new Browser(t.app);
    await b.login('admin');
    const token = t.metaApp.verifyToken()!;
    expect(token).toMatch(/^[\w-]{24}$/);

    const pagina = await b.get('/meta');
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain('value="http://localhost:80/meta/webhook"');
    expect(pagina.body).toContain(`value="${token}"`);
    expect(pagina.body).toContain('Falta el App Secret');
    expect((await b.get('/cuentas')).body).toContain('href="/meta"');

    // Sin App Secret no entra nada; Meta sí puede verificar la URL con el token creado al azar.
    expect((await t.post(mensajeDeTexto('hola'))).statusCode).toBe(503);
    const verificacion = await t.app.inject({ url: `/meta/webhook?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=77` });
    expect(verificacion.body).toBe('77');

    expect((await b.post('/meta/app-secret', { app_secret: 'no-es-un-secreto' })).statusCode).toBe(400);
    const guardado = await b.post('/meta/app-secret', { app_secret: SECRETO });
    expect(guardado.headers.location).toBe('/meta?aviso=meta_guardado');
    const archivo = path.join(t.dataDir, 'meta-app.json');
    expect(JSON.parse(readFileSync(archivo, 'utf8'))).toEqual({ verify_token: token, app_secret: SECRETO });
    if (process.platform !== 'win32') expect(statSync(archivo).mode & 0o777).toBe(0o600);
    const despues = (await b.get('/meta')).body;
    expect(despues).not.toContain(SECRETO);
    expect(despues).toContain('App Secret guardado.');
    expect(despues).toContain('Meta verificó la dirección del webhook');

    expect((await t.post(mensajeDeTexto('Hola! Quiero coser 😊'))).statusCode).toBe(200);
    await t.procesado();
    expect(findContactByPhone(t.db, 'ventas', '56911111111')).toBeDefined();
    expect((await b.get('/meta')).body).not.toContain('ninguno desde que arrancó el bot');

    // Un token nuevo reemplaza al anterior.
    await b.post('/meta/token-nuevo', {});
    expect(t.metaApp.verifyToken()).not.toBe(token);

    // Una cuenta normal no ve ni cambia nada.
    const anto = new Browser(t.app);
    await anto.login('anto');
    expect((await anto.get('/meta')).statusCode).toBe(404);
    expect((await anto.post('/meta/app-secret', { app_secret: 'a'.repeat(32) })).statusCode).toBe(404);
    expect(t.metaApp.appSecret()).toBe(SECRETO);
  });

  it('con el App Secret y el token en el .env, el panel no los cambia', async () => {
    const t = await iniciar();
    await addUser(t.db, 'admin');
    const b = new Browser(t.app);
    await b.login('admin');
    const pagina = (await b.get('/meta')).body;
    expect(pagina).toContain('META_APP_SECRET');
    expect(pagina).not.toContain('name="app_secret"');
    await b.post('/meta/app-secret', { app_secret: 'b'.repeat(32) });
    expect(t.metaApp.appSecret()).toBe(SECRETO);
  });
});
