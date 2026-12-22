import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getConnection } from '../../src/db/repos/connections.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { countOwnedConnections, setMaxConnections } from '../../src/db/repos/panel-users.js';
import { CLIENTA } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const pendingJobs = (conn: string) =>
  (env.db.prepare(`SELECT COUNT(*) n FROM scheduled_jobs WHERE connection_id = ? AND status = 'pending'`).get(conn) as { n: number }).n;

describe('panel: agregar números', () => {
  it('una cuenta agrega un número: queda suyo, con configuración por defecto, encendido y con su resumen', async () => {
    env = await panelWithBot();
    const leo = await addUser(env.db, 'leo', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('leo');

    const home = await b.get('/');
    expect(home.body).toContain('href="/numeros/nuevo"');
    expect(home.body).toContain('Te quedan 4 de 5');
    expect((await b.get('/numeros/nuevo')).body).toContain('Tienes 1 de 5 números');

    const res = await b.post('/numeros/nuevo', { nombre: '  Ventas Tejido  ' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/c/ventas-tejido/numero?aviso=numero_creado');
    expect(getConnection(env.db, 'ventas-tejido')).toMatchObject({ name: 'Ventas Tejido', owner_id: leo.id, archived_at: null });
    expect(env.manager.isRunning('ventas-tejido')).toBe(true);
    const config = path.join(env.dataDir, 'conexiones', 'ventas-tejido', 'config.json');
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ flujos: [], silencio: '22:00-09:00' });
    expect(existsSync(path.join(env.dataDir, 'media', 'ventas-tejido'))).toBe(true);

    const page = await b.get(String(res.headers.location));
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Número agregado');
    expect(page.body).toContain('href="/c/ventas-tejido/eliminar"');
    expect(listPanelAudit(env.db).map((a) => a.action)).toContain('crear_numero');

    // El id no se repite (tampoco con números de otras cuentas)
    await b.post('/numeros/nuevo', { nombre: 'Ventas' });
    expect(getConnection(env.db, 'ventas-2')?.owner_id).toBe(leo.id);
  });

  it('respeta el tope y valida el nombre', async () => {
    env = await panelWithBot();
    const leo = await addUser(env.db, 'leo', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('leo');
    const bad = await b.post('/numeros/nuevo', { nombre: '  ¿? ' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('Escribe un nombre');
    expect((await b.post('/numeros/nuevo', { nombre: 'x'.repeat(41) })).statusCode).toBe(400);

    setMaxConnections(env.db, leo.id, 1);
    const full = await b.post('/numeros/nuevo', { nombre: 'Otro más' });
    expect(full.statusCode).toBe(400);
    expect(full.body).toContain('Llegaste a tu tope');
    expect(countOwnedConnections(env.db, leo.id)).toBe(1);
    expect((await b.get('/')).body).toContain('Llegaste a tu tope');
  });
});

describe('panel: desvincular, conectar y eliminar', () => {
  it('desvincular cierra la sesión y olvida el teléfono; conectar lo vuelve a encender', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('leo');
    const adapter = env.adapter('otra');
    expect(getConnection(env.db, 'otra')!.self_phone).not.toBeNull();

    const confirm = await b.get('/c/otra/desvincular');
    expect(confirm.body).toContain('Sí, desvincular');
    expect(env.manager.isRunning('otra')).toBe(true); // ver la confirmación no cambia nada
    const res = await b.post('/c/otra/desvincular');
    expect(res.headers.location).toBe('/c/otra/numero?aviso=desvinculado');
    expect(adapter.loggedOut).toBe(1);
    expect(env.manager.isRunning('otra')).toBe(false);
    expect(getConnection(env.db, 'otra')).toMatchObject({ status: 'stopped', self_phone: null, last_online_at: null });
    const page = await b.get('/c/otra/numero');
    expect(page.body).toContain('todavía no está vinculado');
    expect(page.body).toContain('action="/c/otra/conectar"');
    // Sin conectar, la tarjeta de la lista lleva a la página del número (con el QR), no al resumen.
    expect((await b.get('/')).body).toContain('href="/c/otra/numero"');

    expect((await b.post('/c/otra/conectar')).headers.location).toBe('/c/otra/numero?aviso=conectando');
    expect(env.manager.status('otra')).toBe('open');
  });

  it('si la sesión se cerró desde el teléfono, «Vincular de nuevo» borra las credenciales y vuelve a empezar', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    await env.adapter('otra').simulateStatus('logged_out');
    expect((await b.get('/c/otra/numero')).body).toContain('Vincular de nuevo');
    const old = env.adapter('otra');
    await b.post('/c/otra/conectar');
    expect(old.loggedOut).toBe(1);
    expect(env.adapter('otra')).not.toBe(old);
    expect(env.manager.status('otra')).toBe('open');
  });

  it('eliminar saca el número del panel, libera el tope y cancela envíos; los datos quedan', async () => {
    env = await panelWithBot();
    const leo = await addUser(env.db, 'leo', { conns: ['ventas'] });
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Quiero coser', pushName: 'Ana' });
    expect(pendingJobs('ventas')).toBeGreaterThan(0);
    const b = new Browser(env.app);
    await b.login('leo');

    expect((await b.get('/c/ventas/eliminar')).body).toContain('Sí, eliminar número');
    const res = await b.post('/c/ventas/eliminar');
    expect(res.headers.location).toBe('/?aviso=numero_eliminado');
    expect(getConnection(env.db, 'ventas')!.archived_at).not.toBeNull();
    expect(getConnection(env.db, 'ventas')!.enabled).toBe(0);
    expect(env.manager.isRunning('ventas')).toBe(false);
    expect(pendingJobs('ventas')).toBe(0);
    expect((env.db.prepare(`SELECT COUNT(*) n FROM messages WHERE connection_id = 'ventas'`).get() as { n: number }).n).toBeGreaterThan(0);
    expect(countOwnedConnections(env.db, leo.id)).toBe(0);
    const home = await b.get(String(res.headers.location));
    expect(home.body).toContain('Número eliminado');
    expect(home.body).not.toContain('href="/c/ventas"');
    expect((await b.get('/c/ventas')).statusCode).toBe(404);
    expect((await b.get('/c/ventas/chats')).statusCode).toBe(404);

    // El id de un número eliminado no se reutiliza
    await b.post('/numeros/nuevo', { nombre: 'Ventas' });
    expect(getConnection(env.db, 'ventas-2')?.owner_id).toBe(leo.id);
  });

  it('nadie toca números ajenos; simular escaneo solo existe en la demostración', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('leo');
    for (const url of ['/c/ventas/desvincular', '/c/ventas/eliminar', '/c/ventas/conectar']) {
      expect((await b.post(url)).statusCode).toBe(404);
    }
    expect((await b.get('/c/ventas/eliminar')).statusCode).toBe(404);
    expect(env.manager.isRunning('ventas')).toBe(true);
    expect(getConnection(env.db, 'ventas')!.archived_at).toBeNull();
    expect((await b.post('/c/otra/simular-escaneo')).statusCode).toBe(404);
  });

  it('en la demostración, «Simular escaneo» conecta un número que espera QR', async () => {
    env = await panelWithBot(['ventas', 'otra'], { demo: true });
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    await env.adapter('otra').simulateQr('QR-DE-PRUEBA');
    const page = await b.get('/c/otra/numero');
    expect(page.body).toContain('Simular escaneo');
    expect((await b.post('/c/otra/simular-escaneo')).headers.location).toBe('/c/otra/numero?aviso=escaneo_simulado');
    expect(env.manager.status('otra')).toBe('open');
  });
});

describe('panel: vincular con código', () => {
  it('pide el código para el teléfono, lo muestra en vez del QR y lo olvida al vincularse o vencer', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('leo');
    const adapter = env.adapter('otra');
    expect((await b.get('/c/otra/codigo')).headers.location).toBe('/c/otra/numero'); // ya está conectado
    await adapter.simulateQr('qr-1');
    expect((await b.get('/c/otra/numero')).body).toContain('href="/c/otra/codigo"');

    await b.get('/c/otra/codigo');
    expect((await b.post('/c/otra/codigo', { telefono: '1234 5678' })).statusCode).toBe(400);
    expect(adapter.pairingRequests).toEqual([]);
    expect((await b.post('/c/otra/codigo', { telefono: '+56 9 1111 2222' })).headers.location).toBe('/c/otra/numero');
    expect(adapter.pairingRequests).toEqual(['56911112222']);
    const page = (await b.get('/c/otra/estado')).body;
    expect(page).toContain('DEMO-0001');
    expect(page).toContain('+56 9 1111 2222');
    expect(page).not.toContain('class="qr"');
    await adapter.simulateQr('qr-2'); // el QR se renueva solo: el código sigue sirviendo
    expect((await b.get('/c/otra/estado')).body).toContain('DEMO-0001');

    await adapter.simulateStatus('reconnecting');
    await adapter.simulateQr('qr-3');
    expect((await b.get('/c/otra/estado')).body).not.toContain('DEMO-0001');
    await b.post('/c/otra/codigo', { telefono: '911112222' });
    await adapter.simulateStatus('open');
    expect((await b.get('/c/otra/estado')).body).not.toContain('DEMO-');
    await b.get('/c/otra/numero');
    expect((await b.post('/c/otra/codigo', { telefono: '911112222' })).statusCode).toBe(503);
  });

  it('nadie pide códigos para el número de otra cuenta', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('leo');
    await env.adapter('ventas').simulateQr('qr-1');
    await b.get('/');
    expect((await b.get('/c/ventas/codigo')).statusCode).toBe(404);
    expect((await b.post('/c/ventas/codigo', { telefono: '911112222' })).statusCode).toBe(404);
    expect(env.adapter('ventas').pairingRequests).toEqual([]);
  });
});
