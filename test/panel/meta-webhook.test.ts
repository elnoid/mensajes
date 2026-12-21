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
import { CloudWebhookHub, signBody } from '../../src/whatsapp/cloud/webhook.js';
import { FLOWS_DIR, makeDataDir } from '../fixtures.js';
import { silentLog } from '../helpers.js';
import { AHORA, fakeMeta, mensajeDeTexto, PNID } from '../cloud-fakes.js';

const SECRETO = 'app-secret-de-prueba';
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

/** Bot con el número «ventas» por la API oficial (Meta simulada) y el panel con su webhook. */
async function iniciar(opts: { appSecret?: string | null } = {}) {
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
  const app = await buildPanel({
    db,
    log: silentLog,
    clock,
    live: liveFromManager(manager, setupFor, 1, setupFor),
    dataDir,
    metaWebhook: { hub, appSecret: opts.appSecret === undefined ? SECRETO : opts.appSecret, verifyToken: 'palabra-secreta' },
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
  return { db, app, meta, manager, post, procesado };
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
