import { afterEach, describe, expect, it } from 'vitest';
import { addUser, Browser, CLAVE, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const htmx = (desde: string) => ({ 'hx-request': 'true', 'hx-boosted': 'true', 'hx-current-url': `http://localhost${desde}` });

describe('panel: botones que no recargan la página', () => {
  it('sirve los scripts sin sesión y los carga antes que los demás', async () => {
    env = await panelWithBot();
    const b = new Browser(env.app);
    for (const s of ['/static/idiomorph.min.js', '/static/suave.js']) {
      const res = await b.get(s);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/javascript');
    }
    const login = await b.get('/login');
    expect(login.body).toMatch(/htmx\.min\.js[\s\S]*idiomorph\.min\.js[\s\S]*suave\.js[\s\S]*lienzo\.js/);
  });

  it('tras un botón se vuelve a la misma vista (período y números), sin repetir avisos; sin htmx queda igual que antes', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    await b.get('/c/ventas');
    const meta = { tipo: 'monto', valor: '150.000' };
    const res = await b.post('/c/ventas/meta', meta, { headers: htmx('/c/ventas?periodo=7&numeros=todos&aviso=otro') });
    expect(res.statusCode).toBe(303);
    const to = new URL(String(res.headers.location), 'http://localhost');
    expect(to.pathname + to.hash).toBe('/c/ventas#meta');
    expect(Object.fromEntries(to.searchParams)).toEqual({ aviso: 'meta_guardada', periodo: '7', numeros: 'todos' });
    // Desde otra página no se mezclan los parámetros
    const otra = await b.post('/c/ventas/meta', meta, { headers: htmx('/c/ventas/chats?q=ana') });
    expect(otra.headers.location).toBe('/c/ventas?aviso=meta_guardada#meta');
    const sinJs = await b.post('/c/ventas/meta', meta);
    expect(sinJs.headers.location).toBe('/c/ventas?aviso=meta_guardada#meta');
  });

  it('un POST con error no deja su dirección en el historial y marca el motivo', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    await b.get('/c/ventas');
    const res = await b.post('/c/ventas/meta', { tipo: 'monto', valor: 'abc' }, { headers: htmx('/c/ventas') });
    if (res.statusCode !== 303) expect(res.headers['hx-push-url']).toBe('false');
    const csrf = await b.post('/c/ventas/meta', { tipo: 'monto', valor: '1' }, { csrf: false, headers: htmx('/c/ventas') });
    expect(csrf.statusCode).toBe(403);
    expect(csrf.headers['hx-push-url']).toBe('false');
    expect(csrf.body).toContain('data-expirada');
    expect(csrf.body).toMatch(/<p data-error>La página expiró/);
  });

  it('con la sesión vencida, un refresco va al login con aviso y vuelve; un número que ya no está vuelve al inicio', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    const res = await b.get('/c/ventas/estado', { 'hx-request': 'true', 'hx-current-url': 'http://localhost/c/ventas?periodo=7' });
    expect(res.statusCode).toBe(401);
    const to = String(res.headers['hx-redirect']);
    expect(to).toBe('/login?aviso=sesion_terminada&siguiente=%2Fc%2Fventas%3Fperiodo%3D7');
    expect((await b.get(to)).body).toContain('Tu sesión terminó');
    const ok = await b.post('/login', { usuario: 'anto', clave: CLAVE, siguiente: '/c/ventas?periodo=7' });
    expect(ok.headers.location).toBe('/c/ventas?periodo=7');
    expect((await b.get('/c/no-existe/estado', { 'hx-request': 'true' })).headers['hx-redirect']).toBe('/');
  });

  it('abrir a mano la dirección de «Revisar» lleva al editor', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    const res = await b.get('/c/ventas/flujos/costura/revisar');
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/c/ventas/flujos/costura');
  });
});
