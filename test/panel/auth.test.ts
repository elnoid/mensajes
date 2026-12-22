import { afterEach, describe, expect, it } from 'vitest';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { getConnection } from '../../src/db/repos/connections.js';
import { findPanelUser } from '../../src/db/repos/panel-users.js';
import { addUser, Browser, CLAVE, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

describe('panel: login y sesión', () => {
  it('sin sesión redirige al login; con clave correcta entra y salir cierra la sesión', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    const res = await b.get('/c/ventas/chats');
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/login?siguiente=%2Fc%2Fventas%2Fchats');

    const ok = await b.post('/login', { usuario: 'Anto', clave: CLAVE, siguiente: '/c/ventas/chats' });
    expect(ok.statusCode).toBe(303);
    expect(ok.headers.location).toBe('/c/ventas/chats');
    const cookie = String(ok.headers['set-cookie']);
    expect(cookie).toMatch(/^sid=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
    expect((await b.get('/c/ventas/chats')).statusCode).toBe(200);

    await b.get('/');
    const out = await b.post('/logout');
    expect(out.headers.location).toBe('/login?aviso=salida');
    expect((await b.get('/c/ventas')).statusCode).toBe(303);
  });

  it('la sesión solo guarda el hash del token y vence a los 30 días sin uso', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    const token = b.cookie.split('=')[1]!;
    const rows = env.db.prepare('SELECT token_hash FROM panel_sessions').all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toContain(token);
    env.clock.advance(30 * 86_400_000 + 1000);
    expect((await b.get('/c/ventas')).statusCode).toBe(303);
  });

  it('usar el panel renueva la sesión, a lo más una vez al día', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    expect((await b.get('/c/ventas/chats')).headers['set-cookie']).toBeUndefined();
    env.clock.advance(20 * 86_400_000);
    const cookie = b.cookie;
    expect(String((await b.get('/c/ventas/chats')).headers['set-cookie'])).toBe(`${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
    expect((await b.get('/c/ventas/chats')).headers['set-cookie']).toBeUndefined();
    env.clock.advance(20 * 86_400_000);
    expect((await b.get('/c/ventas/chats')).statusCode).toBe(200);
  });

  it('clave incorrecta: mensaje genérico; 5 fallos bloquean 15 minutos (también con la clave correcta)', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    const bad = await b.post('/login', { usuario: 'anto', clave: 'otra-clave-mala' });
    expect(bad.statusCode).toBe(401);
    expect(bad.body).toContain('Usuario o clave incorrectos.');
    const nobody = await b.post('/login', { usuario: 'nadie', clave: 'otra-clave-mala' });
    expect(nobody.body).toContain('Usuario o clave incorrectos.');
    for (let i = 0; i < 4; i++) await b.post('/login', { usuario: 'anto', clave: 'x' });
    const blocked = await b.login('anto');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.body).toContain('Demasiados intentos');
    env.clock.advance(16 * 60_000);
    expect((await b.login('anto')).statusCode).toBe(303);
  });

  it('un POST sin token CSRF o desde otro sitio se rechaza', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    const noCsrf = await b.post('/logout', {}, { csrf: false });
    expect(noCsrf.statusCode).toBe(403);
    const foreign = await b.post('/logout', {}, { headers: { origin: 'https://malo.example' } });
    expect(foreign.statusCode).toBe(403);
    const crossSite = await b.post('/login', { usuario: 'anto', clave: CLAVE }, { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.statusCode).toBe(403);
  });

  it('encabezados de seguridad y sin caché en las páginas', async () => {
    env = await panelWithBot();
    const res = await new Browser(env.app).get('/login');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('la hoja de estilos lleva su versión en la URL, así el navegador no usa una vieja', async () => {
    env = await panelWithBot();
    const b = new Browser(env.app);
    const login = await b.get('/login');
    const href = /href="(\/static\/panel\.css\?v=[0-9a-f]{10})"/.exec(login.body)?.[1];
    expect(href).toBeDefined();
    const css = await b.get(href!);
    expect(css.statusCode).toBe(200);
    expect(css.body).toContain('.alto-50{height:50%}');
  });

  it('no redirige a otro sitio después del login', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const res = await new Browser(env.app).post('/login', { usuario: 'anto', clave: CLAVE, siguiente: '//malo.example/x' });
    expect(res.headers.location).toBe('/');
  });

  it('se navega sin recargar (hx-boost); sin sesión, un cambio de página va al login conservando adónde iba', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    const res = await b.get('/c/ventas/embudo', { 'hx-request': 'true', 'hx-boosted': 'true' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/login?siguiente=%2Fc%2Fventas%2Fembudo');
    const parcial = await b.get('/c/ventas/embudo', { 'hx-request': 'true' });
    expect(parcial.statusCode).toBe(401);
    expect(parcial.headers['hx-redirect']).toBe('/login');

    await b.login('anto');
    const pagina = await b.get('/c/ventas');
    expect(pagina.body).toContain('<body hx-boost="true" hx-ext="suave">');
    // Los errores (4xx) también se muestran al navegar sin recargar
    expect(pagina.body).toContain('"responseHandling":[{"code":"204","swap":false},{"code":"...","swap":true}]');
  });
});

describe('panel: cuentas con aprobación', () => {
  it('una solicitud queda pendiente, no puede entrar, y al aprobarla ve solo los números que le asignan', async () => {
    env = await panelWithBot();
    const owner = await addUser(env.db, 'anto');
    const visitante = new Browser(env.app);
    const sent = await visitante.post('/registro', { nombre: 'Leo', usuario: 'leo', clave: 'clave-de-leo-123', clave2: 'clave-de-leo-123', nota: 'Soy Leo' });
    expect(sent.statusCode).toBe(303);
    expect(sent.headers.location).toBe('/login?aviso=solicitud');
    expect(findPanelUser(env.db, 'leo')!.status).toBe('pending');

    const pending = await visitante.login('leo', 'clave-de-leo-123');
    expect(pending.statusCode).toBe(403);
    expect(pending.body).toContain('espera aprobación');

    const anto = new Browser(env.app);
    await anto.login('anto');
    const page = await anto.get('/cuentas');
    expect(page.body).toContain('Soy Leo');
    expect(page.body).toContain('class="contador">1<');
    const leo = findPanelUser(env.db, 'leo')!;
    const approved = await anto.post(`/cuentas/${leo.id}/aprobar`, {});
    expect(approved.headers.location).toBe(`/cuentas?aviso=aprobada#cuenta-${leo.id}`);
    expect(findPanelUser(env.db, 'leo')).toMatchObject({ status: 'active', approved_by: owner.id, is_admin: 0 });

    const entra = await visitante.login('leo', 'clave-de-leo-123');
    expect(entra.statusCode).toBe(303);
    const empty = await visitante.get('/');
    expect(empty.statusCode).toBe(200);
    expect(empty.body).toContain('Todavía no tienes números');
    expect((await visitante.get('/c/otra')).statusCode).toBe(404);

    const assigned = await anto.post('/cuentas/numero/otra/asignar', { cuenta: String(leo.id) });
    expect(assigned.headers.location).toBe(`/cuentas?aviso=numero_asignado#cuenta-${leo.id}`);
    const mine = await visitante.get('/');
    expect(mine.body).toContain('href="/c/otra"');
    expect(mine.body).not.toContain('href="/c/ventas"');
    expect((await visitante.get('/c/otra')).statusCode).toBe(200);
    expect((await visitante.get('/c/ventas')).statusCode).toBe(404);
    expect((await visitante.get('/c/ventas/chats')).statusCode).toBe(404);
    expect((await visitante.get('/cuentas')).statusCode).toBe(404);
    expect(listPanelAudit(env.db).map((a) => a.action)).toContain('aprobar_cuenta');
  });

  it('rechazar borra la solicitud; quitar el acceso cierra sus sesiones', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const x = await addUser(env.db, 'x', {}, 'pending');
    const leo = await addUser(env.db, 'leo', { conns: ['ventas'] });
    const anto = new Browser(env.app);
    await anto.login('anto');
    await anto.post(`/cuentas/${x.id}/rechazar`);
    expect(findPanelUser(env.db, 'x')).toBeUndefined();

    const b = new Browser(env.app);
    await b.login('leo');
    expect((await b.get('/c/ventas')).statusCode).toBe(200);
    await anto.post(`/cuentas/${leo.id}/desactivar`);
    expect((await b.get('/c/ventas')).statusCode).toBe(303);
    expect((await b.login('leo')).statusCode).toBe(403);
  });

  it('valida la solicitud y limita la cantidad por IP', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const v = new Browser(env.app);
    const bad = await v.post('/registro', { nombre: '', usuario: 'a', clave: 'corta', clave2: 'corta' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('escribe tu nombre');
    expect(bad.body).toContain('al menos 10 caracteres');
    const taken = await v.post('/registro', { nombre: 'Otra', usuario: 'anto', clave: 'clave-larga-123', clave2: 'clave-larga-123' });
    expect(taken.body).toContain('no está disponible');
    for (const u of ['usu1', 'usu2', 'usu3']) {
      expect((await v.post('/registro', { nombre: u, usuario: u, clave: 'clave-larga-123', clave2: 'clave-larga-123' })).statusCode).toBe(303);
    }
    const limit = await v.post('/registro', { nombre: 'usu4', usuario: 'usu4', clave: 'clave-larga-123', clave2: 'clave-larga-123' });
    expect(limit.statusCode).toBe(429);
  });

  it('solo la administradora administra cuentas y números', async () => {
    env = await panelWithBot();
    const leo = await addUser(env.db, 'leo', { conns: ['ventas'] });
    const x = await addUser(env.db, 'x', {}, 'pending');
    const b = new Browser(env.app);
    await b.login('leo');
    expect((await b.get('/cuentas')).statusCode).toBe(404);
    expect((await b.post(`/cuentas/${x.id}/aprobar`)).statusCode).toBe(404);
    expect((await b.post(`/cuentas/numero/otra/asignar`, { cuenta: String(leo.id) })).statusCode).toBe(404);
    expect((await b.post(`/cuentas/${leo.id}/tope`, { tope: '9' })).statusCode).toBe(404);
    expect((await b.post(`/cuentas/${leo.id}/hacer-admin`)).statusCode).toBe(404);
    expect(findPanelUser(env.db, 'x')!.status).toBe('pending');
    expect(findPanelUser(env.db, 'leo')).toMatchObject({ is_admin: 0, max_connections: 5 });
    expect(getConnection(env.db, 'otra')!.owner_id).toBeNull();
  });
});

describe('panel: números de cada cuenta', () => {
  it('asignar y quitar números respeta el tope; la cuenta ve solo los suyos', async () => {
    env = await panelWithBot(['ventas', 'otra', 'tercera']);
    await addUser(env.db, 'anto');
    const leo = await addUser(env.db, 'leo', { conns: ['ventas'] });
    const anto = new Browser(env.app);
    await anto.login('anto');

    const page = await anto.get('/cuentas');
    expect(page.body).toContain('1 de 5 números');
    expect(page.body).toContain('Números sin dueña');
    expect(page.body).toContain('action="/cuentas/numero/otra/asignar"');

    expect((await anto.post(`/cuentas/${leo.id}/tope`, { tope: '0' })).statusCode).toBe(400);
    expect((await anto.post(`/cuentas/${leo.id}/tope`, { tope: 'muchos' })).statusCode).toBe(400);
    expect((await anto.post(`/cuentas/${leo.id}/tope`, { tope: '2' })).headers.location).toBe(`/cuentas?aviso=tope#cuenta-${leo.id}`);
    expect((await anto.post(`/cuentas/${leo.id}/asignar`, { numero: 'otra' })).statusCode).toBe(303);
    const full = await anto.post(`/cuentas/${leo.id}/asignar`, { numero: 'tercera' });
    expect(full.statusCode).toBe(400);
    expect(full.body).toContain('ya tiene 2 de 2 números');
    expect((await anto.get('/cuentas')).body).toContain('Llegó a su tope');

    const leoB = new Browser(env.app);
    await leoB.login('leo');
    const home = await leoB.get('/');
    expect(home.body).toContain('Mis números');
    expect(home.body).toContain('2 de 2 números');
    expect(home.body).toContain('href="/c/otra"');
    expect(home.body).not.toContain('href="/c/tercera"');
    expect((await leoB.get('/c/tercera')).statusCode).toBe(404);

    // Un número con dueña no se le pasa a otra cuenta sin quitárselo antes
    const vale = await addUser(env.db, 'vale', { conns: [] });
    expect((await anto.post('/cuentas/numero/otra/asignar', { cuenta: String(vale.id) })).statusCode).toBe(400);
    expect((await anto.post('/cuentas/numero/otra/quitar')).headers.location).toBe(`/cuentas?aviso=numero_quitado#cuenta-${leo.id}`);
    expect(getConnection(env.db, 'otra')!.owner_id).toBeNull();
    expect((await leoB.get('/c/otra')).statusCode).toBe(404);
    expect((await anto.post('/cuentas/numero/otra/asignar', { cuenta: String(vale.id) })).statusCode).toBe(303);
    expect(getConnection(env.db, 'otra')!.owner_id).toBe(vale.id);
    expect(listPanelAudit(env.db).map((a) => a.action)).toEqual(
      expect.arrayContaining(['cambiar_tope', 'asignar_numero', 'quitar_numero']),
    );
  });

  it('hacer y quitar administradora; nadie se cambia el rol a sí misma', async () => {
    env = await panelWithBot();
    const anto = await addUser(env.db, 'anto');
    const leo = await addUser(env.db, 'leo', { conns: ['ventas'] });
    const a = new Browser(env.app);
    await a.login('anto');
    await a.post(`/cuentas/${leo.id}/hacer-admin`);
    expect(findPanelUser(env.db, 'leo')!.is_admin).toBe(1);
    const l = new Browser(env.app);
    await l.login('leo');
    expect((await l.get('/c/otra')).statusCode).toBe(200);
    expect((await l.get('/cuentas')).statusCode).toBe(200);
    await a.post(`/cuentas/${leo.id}/quitar-admin`);
    expect((await l.get('/c/otra')).statusCode).toBe(404);
    expect((await l.get('/c/ventas')).statusCode).toBe(200);

    await a.post(`/cuentas/${anto.id}/quitar-admin`);
    expect(findPanelUser(env.db, 'anto')!.is_admin).toBe(1);
  });

  it('la administradora ve los números agrupados por cuenta y los sin dueña', async () => {
    env = await panelWithBot(['ventas', 'otra', 'tercera']);
    await addUser(env.db, 'anto', { admin: true, conns: ['ventas'] });
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const a = new Browser(env.app);
    await a.login('anto');
    const home = await a.get('/');
    expect(home.statusCode).toBe(200);
    const body = home.body;
    const order = ['Tus números', 'LEO', 'Sin dueña'].map((t) => body.indexOf(t));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(body.indexOf('href="/c/tercera"')).toBeGreaterThan(body.indexOf('Sin dueña'));
    expect(body.indexOf('href="/c/otra"')).toBeGreaterThan(body.indexOf('LEO'));
  });
});
