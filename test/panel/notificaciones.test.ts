import { afterEach, describe, expect, it } from 'vitest';
import { setPause } from '../../src/db/repos/chat-state.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { logFlowEvent, SALE_TO_LABEL } from '../../src/db/repos/events.js';
import { setPanelUserStatus } from '../../src/db/repos/panel-users.js';
import { listPushSubscriptions } from '../../src/db/repos/push.js';
import { DOWN_AFTER_MS, PushWatcher } from '../../src/push/watcher.js';
import { silentLog } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const HORA = 3_600_000;
const equipo = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) });
const persona = (n: number) => ({ lid: `7000000000000${n}`, phone: `5693333333${n}` });

/** Leo es dueño de «otra»; Vale, de «ventas». Cada quien con su teléfono suscrito. */
async function preparar() {
  env = await panelWithBot();
  await addUser(env.db, 'leo', { conns: ['otra'] });
  await addUser(env.db, 'vale', { conns: ['ventas'] });
  const entrar = async (u: string) => {
    const b = new Browser(env.app);
    await b.login(u);
    expect((await b.post('/notificaciones/dispositivo', equipo(u))).statusCode).toBe(204);
    return b;
  };
  const leo = await entrar('leo');
  const vale = await entrar('vale');
  const nuevo = () => new PushWatcher({ db: env.db, log: silentLog, clock: env.clock, sender: env.push, live: env.live });
  return { leo, vale, watcher: nuevo(), nuevo };
}
/** Una clienta que le toca a la dueña (bot en pausa). */
async function escribe(n: number, conn = 'otra', text = 'secreto') {
  await env.adapter(conn).simulateMessage({ contact: persona(n), text, pushName: `P${n}` });
  const id = findContactByPhone(env.db, conn, persona(n).phone)!.id;
  setPause(env.db, conn, id, new Date(env.clock.now().getTime() + 100 * HORA), 'test', env.clock.now());
  return id;
}
const enviadas = () => env.push.sent.splice(0).map((s) => ({ a: s.endpoint.split('/').at(-1), ...s.message }));

describe('notificaciones: qué y a quién', () => {
  it('avisa una vez a la dueña del número, tras un minuto, sin mostrar lo que le escribieron', async () => {
    const { watcher, nuevo } = await preparar();
    const id = await escribe(1);
    await watcher.tick();
    expect(enviadas()).toEqual([]); // el bot podría estar por responder
    await env.advance(61_000);
    await watcher.tick();
    const [n, ...mas] = enviadas();
    expect(mas).toEqual([]);
    expect(n).toMatchObject({ a: 'leo', title: 'P1', body: 'Espera tu respuesta en «otra»', url: `/c/otra/chats/${id}` });
    expect(JSON.stringify(n)).not.toContain('secreto');
    // Insistir o reiniciar el servidor no la repite.
    await escribe(1);
    await env.advance(61_000);
    await watcher.tick();
    await nuevo().tick();
    expect(enviadas()).toEqual([]);
  });

  it('no avisa lo anterior a activarlas ni lo que ya se vio en el panel', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    await escribe(1);
    await env.advance(5 * 60_000);
    const b = new Browser(env.app);
    await b.login('leo');
    await b.post('/notificaciones/dispositivo', equipo('leo'));
    const id = await escribe(2);
    await b.get(`/c/otra/chats/${id}`);
    await env.advance(61_000);
    await new PushWatcher({ db: env.db, log: silentLog, clock: env.clock, sender: env.push, live: env.live }).tick();
    expect(enviadas()).toEqual([]);
  });

  it('muchos chats a la vez van en una sola', async () => {
    const { watcher } = await preparar();
    for (const n of [1, 2, 3, 4]) await escribe(n);
    await env.advance(61_000);
    await watcher.tick();
    expect(enviadas()).toMatchObject([{ a: 'leo', title: '4 chats te necesitan', url: '/c/otra/chats?vista=esperan' }]);
    await watcher.tick();
    expect(enviadas()).toEqual([]);
  });

  it('venta nueva: avisa una por una, una sola vez, con el chat al que ponerle «Pagado»', async () => {
    const { leo, watcher, nuevo } = await preparar();
    const ids = [];
    for (const n of [1, 2, 3, 4]) {
      const id = await escribe(n);
      ids.push(id);
      await leo.get(`/c/otra/chats/${id}`);
      logFlowEvent(env.db, { connectionId: 'otra', contactId: id, event: SALE_TO_LABEL, at: env.clock.now() });
    }
    await watcher.tick();
    const e = enviadas();
    expect(e).toHaveLength(4);
    expect(e[0]).toMatchObject({ a: 'leo', title: 'Venta nueva: ponle «Pagado»', body: 'P1 en «otra»', url: `/c/otra/chats/${ids[0]}` });
    await nuevo().tick();
    expect(enviadas()).toEqual([]);

    await leo.post('/notificaciones/preferencias', { tipo: ['venta'], ocultar: '1' });
    logFlowEvent(env.db, { connectionId: 'otra', contactId: ids[0]!, event: SALE_TO_LABEL, at: env.clock.now() });
    await watcher.tick();
    expect(enviadas()).toMatchObject([{ a: 'leo', body: 'En «otra»' }]);
  });

  it('por vencer: cuando a la ventana de 24 h le quedan menos de 4 h', async () => {
    const { watcher } = await preparar();
    env.adapter('otra').official = true;
    await escribe(1);
    await env.advance(2 * 60_000);
    await watcher.tick();
    enviadas();
    await env.advance(20 * HORA);
    await watcher.tick();
    await watcher.tick();
    expect(enviadas()).toMatchObject([{ a: 'leo', title: 'P1', body: 'Te quedan menos de 4 h para escribirle en «otra»' }]);
  });

  it('número desconectado más de 5 minutos: una vez por corte; desvinculado a propósito, nunca', async () => {
    const { leo, watcher } = await preparar();
    await env.advance(HORA);
    env.manager.heartbeat('otra');
    env.manager.heartbeat('ventas');
    await env.adapter('otra').simulateStatus('reconnecting');
    await env.advance(DOWN_AFTER_MS - 60_000);
    env.manager.heartbeat('ventas');
    await watcher.tick();
    expect(enviadas()).toEqual([]);
    await env.advance(2 * 60_000);
    await watcher.tick();
    await watcher.tick();
    expect(enviadas()).toMatchObject([{ a: 'leo', title: '«otra» está desconectado', url: '/c/otra/numero' }]);

    await env.adapter('otra').simulateStatus('open');
    await leo.get('/c/otra/desvincular');
    await leo.post('/c/otra/desvincular');
    await env.advance(HORA);
    env.manager.heartbeat('ventas');
    await watcher.tick();
    expect(enviadas()).toEqual([]);
  });

  it('cada cuenta elige qué recibir y si se ven los nombres', async () => {
    const { leo, vale, watcher } = await preparar();
    await leo.post('/notificaciones/preferencias', { tipo: ['comprobante'] });
    await vale.post('/notificaciones/preferencias', { tipo: ['espera', 'vencer'], ocultar: '1' });
    await escribe(1);
    await escribe(2, 'ventas');
    await env.advance(61_000);
    await watcher.tick();
    const e = enviadas();
    expect(e).toMatchObject([{ a: 'vale', title: 'Un chat te necesita' }]);
    expect(JSON.stringify(e)).not.toContain('P2');
    expect((await vale.get('/notificaciones')).body).toMatch(/name="ocultar" value="1" checked/);
  });

  it('los números sin dueña avisan a la administradora, no a las demás cuentas', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto', { admin: true });
    await addUser(env.db, 'leo', { conns: ['otra'] });
    for (const u of ['anto', 'leo']) {
      const b = new Browser(env.app);
      await b.login(u);
      await b.post('/notificaciones/dispositivo', equipo(u));
    }
    await escribe(1, 'ventas'); // sin dueña
    await escribe(2, 'otra'); // de Leo: a la administradora no le llega
    await env.advance(61_000);
    await new PushWatcher({ db: env.db, log: silentLog, clock: env.clock, sender: env.push, live: env.live }).tick();
    expect(enviadas().map((e) => [e.a, e.title]).sort()).toEqual([['anto', 'P1'], ['leo', 'P2']]);
  });
});

describe('notificaciones: teléfonos', () => {
  it('al salir, vencer la sesión o desactivar la cuenta, ese teléfono deja de recibir', async () => {
    const { leo, vale } = await preparar();
    const quienes = () => listPushSubscriptions(env.db, env.clock.now()).map((s) => s.endpoint.split('/').at(-1));
    expect(quienes()).toEqual(['leo', 'vale']);
    await leo.post('/logout');
    expect(quienes()).toEqual(['vale']);
    setPanelUserStatus(env.db, listPushSubscriptions(env.db, env.clock.now())[0]!.user_id, 'disabled');
    expect(quienes()).toEqual([]);
    expect(env.db.prepare('SELECT COUNT(*) n FROM push_subscriptions').get()).toEqual({ n: 0 });
    void vale;
  });

  it('el mismo teléfono con otra cuenta pasa a la nueva', async () => {
    await preparar();
    const b = new Browser(env.app);
    await b.login('vale');
    await b.post('/notificaciones/dispositivo', equipo('leo'));
    const rows = listPushSubscriptions(env.db, env.clock.now());
    expect(new Set(rows.map((r) => r.user_id)).size).toBe(1);
  });

  it('una falla pasajera se reintenta; un teléfono que ya no existe se borra', async () => {
    const { watcher } = await preparar();
    await escribe(1);
    await env.advance(61_000);
    env.push.result = 'retry';
    await watcher.tick();
    env.push.result = 'ok';
    await watcher.tick();
    expect(enviadas()).toHaveLength(2);
    await watcher.tick();
    expect(enviadas()).toEqual([]);
    env.push.result = 'gone';
    await escribe(2);
    await env.advance(61_000);
    await watcher.tick();
    expect(listPushSubscriptions(env.db, env.clock.now()).map((s) => s.endpoint.split('/').at(-1))).toEqual(['vale']);
  });

  it('solo acepta servicios de notificaciones conocidos y con sesión', async () => {
    const { leo } = await preparar();
    for (const endpoint of ['https://malo.example/x', 'http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.malo.example/x', 'https://fcm.googleapis.com:8443/x', '']) {
      expect((await leo.post('/notificaciones/dispositivo', { ...equipo('x'), endpoint })).statusCode).toBe(400);
    }
    expect((await leo.post('/notificaciones/dispositivo', { ...equipo('x'), endpoint: 'https://web.push.apple.com/abc' })).statusCode).toBe(204);
    expect((await leo.post('/notificaciones/dispositivo', equipo('x'), { csrf: false })).statusCode).toBe(403);
    expect((await new Browser(env.app).post('/notificaciones/dispositivo', equipo('x'))).statusCode).toBe(401);
  });

  it('la prueba va solo al teléfono que la pide y no a uno ajeno', async () => {
    const { leo } = await preparar();
    expect((await leo.post('/notificaciones/probar', { endpoint: equipo('leo').endpoint })).statusCode).toBe(204);
    expect(enviadas().map((e) => e.a)).toEqual(['leo']);
    expect((await leo.post('/notificaciones/probar', { endpoint: equipo('vale').endpoint })).statusCode).toBe(502);
    expect(enviadas()).toEqual([]);
  });
});
