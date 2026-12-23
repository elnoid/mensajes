import type { AddressInfo } from 'node:net';
import { Client, type OAuthClientProvider, type OAuthDiscoveryState, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { transferNumber } from '../../src/connections/ownership.js';
import { isPaused, setPause } from '../../src/db/repos/chat-state.js';
import { getConnection } from '../../src/db/repos/connections.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { MAX_UNUSED_CLIENTS_PER_HOUR } from '../../src/db/repos/mcp.js';
import { listMessages } from '../../src/db/repos/messages.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { findPanelUser, setPanelUserAdmin, setPanelUserStatus } from '../../src/db/repos/panel-users.js';
import { ACCESS_MS } from '../../src/mcp/oauth.js';
import { CLIENTA, CLIENTA2 } from '../helpers.js';
import { UpdateProblem, type Updater } from '../../src/updates/types.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

let env: Awaited<ReturnType<typeof panelWithBot>>;
let base = '';
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await env?.close();
});

/** anto es administradora y dueña de «otra»; vale, cuenta normal dueña de «ventas», donde escribió Ana. */
async function conCuentas(updater?: Updater) {
  env = await panelWithBot(undefined, updater ? { updater } : {});
  await addUser(env.db, 'anto', { admin: true, conns: ['otra'] });
  const vale = await addUser(env.db, 'vale', { admin: false });
  transferNumber(env.db, env.dataDir, 'ventas', vale.id);
  env.live.ownerChanged('ventas');
  await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'hola, ¿tienes telas?', pushName: 'Ana' });
  await env.adapter('otra').simulateMessage({ contact: CLIENTA2, text: 'hola', pushName: 'Bea' });
  await env.advance(1000);
  await env.app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(env.app.server.address() as AddressInfo).port}`;
  return { ana: findContactByPhone(env.db, 'ventas', CLIENTA.phone)!, bea: findContactByPhone(env.db, 'otra', CLIENTA2.phone)! };
}

class Provider implements OAuthClientProvider {
  info: ReturnType<OAuthClientProvider['clientInformation']>;
  saved: Awaited<ReturnType<OAuthClientProvider['tokens']>>;
  url: URL | null = null;
  verifier = '';
  constructor(readonly redirectUrl = CALLBACK) {}
  get clientMetadata() {
    return { client_name: 'Claude', redirect_uris: [this.redirectUrl] };
  }
  state = () => 'estado~1';
  clientInformation = () => this.info;
  saveClientInformation = (i: NonNullable<Awaited<Provider['info']>>) => void (this.info = i);
  tokens = () => this.saved;
  saveTokens = (t: NonNullable<Provider['saved']>) => void (this.saved = t);
  redirectToAuthorization = (u: URL) => void (this.url = u);
  saveCodeVerifier = (v: string) => void (this.verifier = v);
  codeVerifier = () => this.verifier;
  private discovery: OAuthDiscoveryState | undefined;
  saveDiscoveryState = (s: OAuthDiscoveryState) => void (this.discovery = s);
  discoveryState = () => this.discovery;
}

const host = () => ({ host: new URL(base).host });
const pathOf = (u: URL) => u.pathname + u.search;

async function browser(username: string) {
  const b = new Browser(env.app);
  await b.login(username);
  return b;
}

/** Muestra la página de permiso y la responde; devuelve la dirección a la que vuelve. */
async function decide(username: string, url: URL, form: Record<string, string>) {
  const b = await browser(username);
  const page = await b.get(pathOf(url), host());
  const res = await b.post('/oauth/autorizar', { ...Object.fromEntries(url.searchParams), ...form }, { headers: host() });
  return { page, back: new URL(String(res.headers.location ?? 'http://sin-redireccion/')) };
}

async function connect(username: string, path = '/mcp', opts: { write?: boolean; modern?: boolean } = {}) {
  const provider = new Provider();
  const url = new URL(base + path);
  const first = new StreamableHTTPClientTransport(url, { authProvider: provider });
  await expect(new Client({ name: 'prueba', version: '1' }).connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
  const { page, back } = await decide(username, provider.url!, { decision: 'permitir', ...(opts.write === false ? {} : { cambios: '1' }) });
  expect(back.origin + back.pathname).toBe(CALLBACK);
  expect(back.searchParams.get('state')).toBe('estado~1');
  await first.finishAuth(back.searchParams);
  const client = new Client({ name: 'prueba', version: '1' }, opts.modern ? { versionNegotiation: { mode: 'auto' } } : {});
  await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Es un texto.
    }
    return { error: r.isError === true, text, data: data as never };
  };
  const names = async () => (await client.listTools()).tools.map((t) => t.name);
  return { client, provider, page, call, names };
}

/** Rama principal con un cambio por instalar. */
class FakeUpdater implements Updater {
  requests: string[] = [];
  check = async () => ({
    current: { sha: 'a'.repeat(40), at: '2026-12-22T15:00:00Z' },
    latest: { sha: 'b'.repeat(40), at: '2026-12-23T15:00:00Z' },
    changes: ['Panel: botón nuevo'],
    canUpdate: true,
    installerChanged: false,
  });
  lastRun = () => null;
  request = async (sha: string, by: string) => {
    if (sha !== 'b'.repeat(40)) throw new UpdateProblem('Esa no es la última versión.');
    this.requests.push(`${sha} ${by}`);
    return { from: 'a'.repeat(40), to: sha };
  };
}

describe('actualizar Aló desde el MCP', () => {
  it('solo un administrador con permiso para hacer cambios puede pedirlo, y queda registrado', async () => {
    const updater = new FakeUpdater();
    await conCuentas(updater);
    const vale = await connect('vale');
    const mirar = await connect('anto', '/mcp/admin', { write: false });
    const anto = await connect('anto', '/mcp/admin');
    expect(await vale.names()).not.toContain('ver_version');
    expect(await vale.names()).not.toContain('actualizar_panel');
    expect(await mirar.names()).toContain('ver_version');
    expect(await mirar.names()).not.toContain('actualizar_panel');

    const v = (await anto.call('ver_version')).data as { por_instalar: { version: string; cambios: string[] } };
    expect(v.por_instalar.cambios).toEqual(['Panel: botón nuevo']);
    expect(await anto.call('actualizar_panel', { version: 'c'.repeat(40) })).toMatchObject({ error: true, text: 'Esa no es la última versión.' });
    expect((await anto.call('actualizar_panel', { version: 'main; reboot' })).error).toBe(true);
    expect(updater.requests).toEqual([]);
    expect((await anto.call('actualizar_panel', { version: v.por_instalar.version })).error).toBe(false);
    expect(updater.requests).toEqual([`${'b'.repeat(40)} anto`]);
    expect((await anto.call('ver_registro', { limite: 1 })).data).toMatchObject([{ usuario: 'anto', accion: 'actualizar_panel', detalle: { via: 'mcp' } }]);
  });

  it('sin el servicio que actualiza, no se ofrece', async () => {
    await conCuentas();
    expect(await (await connect('anto', '/mcp/admin')).names()).not.toContain('actualizar_panel');
  });
});

const form = (path: string, body: Record<string, string>) => fetch(base + path, { method: 'POST', body: new URLSearchParams(body) });
const rawCall = (path: string, token: string) =>
  fetch(base + path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

describe('MCP de cuentas normales', () => {
  it.each([false, true])('se conecta con la cuenta del panel y ve solo sus números (protocolo nuevo: %s)', async (modern) => {
    const { ana, bea } = await conCuentas();
    setPause(env.db, 'ventas', ana.id, new Date(env.clock.now().getTime() + 3_600_000), 'test', env.clock.now()); // sin bot: le toca a vale
    const { call, names, page, client } = await connect('vale', '/mcp', { modern });
    expect(page.body).toContain('¿Conectar Claude con Aló?');
    expect(String(page.headers['content-security-policy'])).toContain("form-action 'self' https://claude.ai;");
    expect(client.getInstructions()).toContain('@vale');

    expect(await names()).toContain('responder_chat');
    expect(await names()).not.toContain('listar_cuentas');
    const numeros = (await call('listar_numeros')).data as { numero: string; te_esperan: number }[];
    expect(numeros).toMatchObject([{ numero: 'ventas', te_esperan: 1, estado: 'Conectada' }]);

    const chats = (await call('listar_chats')).data as { chats: { chat: number }[] };
    expect(chats.chats).toMatchObject([{ numero: 'ventas', chat: ana.id, nombre: 'Ana', te_espera: true }]);
    expect((await call('ver_chat', { numero: 'ventas', chat: ana.id })).text).toContain('¿tienes telas?');

    for (const args of [{ numero: 'otra', chat: bea.id }, { numero: 'ventas', chat: 9999 }]) {
      expect((await call('ver_chat', args)).error).toBe(true);
      expect((await call('responder_chat', { ...args, texto: 'hola' })).error).toBe(true);
    }
    expect((await call('resumen_ventas', { numero: 'otra' })).error).toBe(true);
    expect(listMessages(env.db, 'otra', bea.id).filter((m) => m.direction === 'out')).toEqual([]);
  });

  it('una administradora ve ahí solo sus propios números', async () => {
    await conCuentas();
    const { call } = await connect('anto');
    expect((await call('listar_numeros')).data).toMatchObject([{ numero: 'otra' }]);
    expect((await call('listar_chats', { numero: 'ventas' })).error).toBe(true);
  });

  it('responde, pausa, etiqueta y anota, y queda en el registro como hecho por el MCP', async () => {
    const { ana } = await conCuentas();
    const { call } = await connect('vale');
    const donde = { numero: 'ventas', chat: ana.id };
    expect((await call('responder_chat', { ...donde, texto: 'Sí, tenemos' })).data).toMatchObject({ enviado: true });
    expect(listMessages(env.db, 'ventas', ana.id).at(-1)).toMatchObject({ body: 'Sí, tenemos', direction: 'out', sent_by: 'human' });
    expect(isPaused(env.db, 'ventas', ana.id, env.clock.now())).toBe(true);
    await call('reanudar_bot', donde);
    expect(isPaused(env.db, 'ventas', ana.id, env.clock.now())).toBe(false);
    await call('pausar_bot', { ...donde, minutos: 30 });
    expect(isPaused(env.db, 'ventas', ana.id, new Date(env.clock.now().getTime() + 29 * 60_000))).toBe(true);
    expect(isPaused(env.db, 'ventas', ana.id, new Date(env.clock.now().getTime() + 31 * 60_000))).toBe(false);
    expect((await call('etiquetar_chat', { ...donde, etiqueta: 'telas', accion: 'poner' })).data).toEqual({ etiquetas: ['telas'] });
    expect((await call('guardar_nota', { ...donde, nota: 'Pide lino' })).data).toEqual({ nota: 'Pide lino' });
    await call('marcar_sin_pendiente', donde);
    expect((await call('listar_chats')).data).toMatchObject({ total_en_la_vista: 0 });
    const audit = listPanelAudit(env.db, 'ventas').filter((r) => r.detail_json?.includes('"via":"mcp"')).map((r) => r.action);
    expect(audit).toEqual(['responder_chat', 'reanudar', 'pausar', 'etiquetar', 'guardar_nota', 'sin_pendiente']);
  });

  it('resume ventas y flujos; un rango inválido se explica', async () => {
    await conCuentas();
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA2, text: 'Hola! Quiero coser', pushName: 'Caro' });
    await env.advance(1000);
    const { call } = await connect('vale');
    expect((await call('resumen_ventas', { periodo: '7' })).data).toMatchObject({ total: { llegaron: 1, pagaron: 0, monto_clp: 0 }, por_numero: [{ numero: 'ventas' }] });
    expect((await call('resumen_ventas', { periodo: 'rango' })).text).toContain('Elige una fecha');
    expect((await call('listar_flujos')).data).toMatchObject([{ numero: 'ventas', flujos: [{ encendido: true }] }]);
  });

  it('con permiso solo para consultar no hay herramientas de cambios', async () => {
    const { ana } = await conCuentas();
    const { names, client } = await connect('vale', '/mcp', { write: false });
    expect(await names()).toEqual(['listar_numeros', 'resumen_ventas', 'listar_chats', 'ver_chat', 'listar_flujos']);
    const r = await client.callTool({ name: 'responder_chat', arguments: { numero: 'ventas', chat: ana.id, texto: 'x' } }).catch(() => ({ isError: true }));
    expect(r.isError).toBe(true);
    expect(listMessages(env.db, 'ventas', ana.id)).toHaveLength(1);
  });

  it('cada herramienta tiene título y dice si solo consulta o es delicada', async () => {
    await conCuentas();
    const { client } = await connect('anto', '/mcp/admin');
    for (const t of (await client.listTools()).tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.annotations?.readOnlyHint, t.name).toBe(/^(listar|ver|resumen)_/.test(t.name));
    }
  });
});

describe('MCP de administradores', () => {
  it('ve todos los números y administra cuentas', async () => {
    await conCuentas();
    await addUser(env.db, 'nueva', { admin: false }, 'pending');
    await addUser(env.db, 'spam', { admin: false }, 'pending');
    const { call } = await connect('anto', '/mcp/admin');
    expect((await call('listar_numeros')).data).toMatchObject([{ numero: 'otra', cuenta: 'anto' }, { numero: 'ventas', cuenta: 'vale' }]);
    expect((await call('listar_cuentas')).text).toContain('solicitud pendiente');
    expect((await call('listar_cuentas')).text).not.toContain('argon2');

    await call('aprobar_cuenta', { usuario: 'nueva', permitir_ia: false });
    expect(findPanelUser(env.db, 'nueva')).toMatchObject({ status: 'active', ai_allowed: 0 });
    await call('rechazar_cuenta', { usuario: 'spam' });
    expect(findPanelUser(env.db, 'spam')).toBeUndefined();
    expect((await call('rechazar_cuenta', { usuario: 'vale' })).error).toBe(true);
    await call('permitir_ia', { usuario: '@nueva', permitir: true });
    await call('cambiar_tope', { usuario: 'nueva', tope: 0 });
    expect((await call('asignar_numero', { numero: 'ventas', usuario: 'nueva' })).text).toContain('tope');
    await call('cambiar_tope', { usuario: 'nueva', tope: 2 });
    await call('asignar_numero', { numero: 'ventas', usuario: 'nueva' });
    expect(getConnection(env.db, 'ventas')!.owner_id).toBe(findPanelUser(env.db, 'nueva')!.id);
    await call('asignar_numero', { numero: 'ventas', usuario: null });
    expect(getConnection(env.db, 'ventas')!.owner_id).toBeNull();

    expect((await call('cambiar_acceso', { usuario: 'anto', acceso: false })).error).toBe(true);
    expect((await call('ver_registro', { usuario: 'anto', limite: 1 })).data).toMatchObject([{ accion: 'quitar_numero', usuario: 'anto', numero: 'ventas' }]);
  });

  it('una cuenta normal no lo puede autorizar ni usar con su token', async () => {
    await conCuentas();
    const { provider } = await connect('vale');
    const token = (provider.saved as { access_token: string }).access_token;
    expect((await rawCall('/mcp', token)).status).toBe(200);
    const res = await rawCall('/mcp/admin', token);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(`${base}/.well-known/oauth-protected-resource/mcp/admin`);

    const p = new Provider();
    await new Client({ name: 'x', version: '1' }).connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/admin`), { authProvider: p })).catch(() => {});
    const { page, back } = await decide('vale', p.url!, { decision: 'permitir', cambios: '1' });
    expect(page.statusCode).toBe(403);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
  });

  it('deja de funcionar al tiro si le quitan el rol', async () => {
    await conCuentas();
    const { provider } = await connect('anto', '/mcp/admin');
    const token = (provider.saved as { access_token: string }).access_token;
    setPanelUserAdmin(env.db, findPanelUser(env.db, 'anto')!.id, false);
    expect((await rawCall('/mcp/admin', token)).status).toBe(401);
  });
});

describe('permisos del MCP', () => {
  const tokensOf = (p: Provider) => p.saved as { access_token: string; refresh_token: string };
  const idOf = (p: Provider) => (p.info as { client_id: string }).client_id;

  it('desactivar la cuenta corta el acceso, y reactivarla no lo devuelve', async () => {
    await conCuentas();
    const { provider } = await connect('vale');
    const vale = findPanelUser(env.db, 'vale')!.id;
    setPanelUserStatus(env.db, vale, 'disabled');
    expect((await rawCall('/mcp', tokensOf(provider).access_token)).status).toBe(401);
    setPanelUserStatus(env.db, vale, 'active');
    expect((await rawCall('/mcp', tokensOf(provider).access_token)).status).toBe(401);
  });

  it('renueva el token vencido; reusar uno viejo quita el permiso', async () => {
    await conCuentas();
    const { provider } = await connect('vale');
    const old = tokensOf(provider);
    env.clock.set(new Date(env.clock.now().getTime() + ACCESS_MS + 1000));
    expect((await rawCall('/mcp', old.access_token)).status).toBe(401);
    const renew = (t: string, extra = {}) => form('/oauth/token', { grant_type: 'refresh_token', refresh_token: t, client_id: idOf(provider), ...extra });
    expect((await renew(old.refresh_token, { resource: `${base}/mcp/admin` })).status).toBe(400);
    const fresh = (await (await renew(old.refresh_token)).json()) as { access_token: string; refresh_token: string };
    expect((await rawCall('/mcp', fresh.access_token)).status).toBe(200);
    env.clock.set(new Date(env.clock.now().getTime() + 120_000));
    expect(await (await renew(old.refresh_token)).json()).toEqual({ error: 'invalid_grant' });
    expect((await rawCall('/mcp', fresh.access_token)).status).toBe(401);
    expect((await renew(fresh.refresh_token)).status).toBe(400);
  });

  it('el código sirve una vez y solo con su verificador', async () => {
    await conCuentas();
    const p = new Provider();
    await new Client({ name: 'x', version: '1' }).connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: p })).catch(() => {});
    const { back } = await decide('vale', p.url!, { decision: 'permitir' });
    const body = { grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: idOf(p), redirect_uri: CALLBACK, code_verifier: p.verifier };
    expect((await form('/oauth/token', { ...body, code_verifier: 'x'.repeat(43) })).status).toBe(400);
    expect((await form('/oauth/token', { ...body, redirect_uri: 'https://claude.ai/otra' })).status).toBe(400);
    const ok = await form('/oauth/token', body);
    const t = (await ok.json()) as { access_token: string; scope: string };
    expect(t.scope).toBe('leer');
    expect((await rawCall('/mcp', t.access_token)).status).toBe(200);
    expect((await form('/oauth/token', body)).status).toBe(400);
    expect((await rawCall('/mcp', t.access_token)).status).toBe(401);
  });

  it('solo registra programas de Claude o del mismo computador, y con tope', async () => {
    await conCuentas();
    const register = (uri: string) =>
      fetch(`${base}/oauth/registrar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [uri] }) });
    for (const bad of ['https://malo.cl/cb', 'https://claude.ai.malo.cl/cb', 'https://claude.ai@malo.cl/cb', 'http://claude.ai/cb', 'javascript:alert(1)']) {
      expect((await register(bad)).status, bad).toBe(400);
    }
    const local = (await (await register('http://localhost/callback')).json()) as { client_id: string };
    const ask = (uri: string, id = local.client_id) =>
      new URL(`${base}/oauth/autorizar?${new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: uri, code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })}`);
    const b = await browser('vale');
    expect((await b.get(pathOf(ask('http://localhost:51234/callback')), host())).statusCode).toBe(200);
    for (const bad of ['http://localhost:51234/otra', CALLBACK]) expect((await b.get(pathOf(ask(bad)), host())).statusCode).toBe(400);
    expect((await b.get(pathOf(ask(CALLBACK, 'no-existe')), host())).statusCode).toBe(400);
    for (let i = 1; i < MAX_UNUSED_CLIENTS_PER_HOUR; i++) await register(CALLBACK);
    expect((await register(CALLBACK)).status).toBe(429);
  });

  it('pide entrar antes de dar permiso, y exige el token CSRF', async () => {
    await conCuentas();
    const p = new Provider();
    await new Client({ name: 'x', version: '1' }).connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: p })).catch(() => {});
    const b = new Browser(env.app);
    const res = await b.get(pathOf(p.url!), host());
    expect(res.statusCode).toBe(303);
    const next = new URL(String(res.headers.location), base).searchParams.get('siguiente')!;
    const login = await b.post('/login', { usuario: 'vale', clave: 'clave-de-prueba-123', siguiente: next });
    expect(login.headers.location).toBe(pathOf(p.url!));
    // El login va por htmx: esta página se carga completa.
    expect((await b.get(next, { ...host(), 'hx-request': 'true' })).headers['hx-redirect']).toBe(next);
    const sin = await b.post('/oauth/autorizar', { ...Object.fromEntries(p.url!.searchParams), decision: 'permitir' }, { csrf: false, headers: host() });
    expect(sin.statusCode).toBe(403);
  });

  it('«Conectar con Claude» muestra las direcciones y quita solo permisos propios', async () => {
    await conCuentas();
    const { provider } = await connect('vale');
    const id = String((env.db.prepare('SELECT id FROM mcp_grants').get() as { id: number }).id);
    const anto = await browser('anto');
    expect((await anto.get('/conectar-claude', host())).body).toContain(`${base}/mcp/admin`);
    await anto.post('/conectar-claude/quitar', { permiso: id });
    expect((await rawCall('/mcp', tokensOf(provider).access_token)).status).toBe(200);
    const vale = await browser('vale');
    const page = await vale.get('/conectar-claude', host());
    expect(page.body).toContain('consulta y hace cambios');
    expect(page.body).not.toContain('/mcp/admin');
    await vale.post('/conectar-claude/quitar', { permiso: id });
    expect((await rawCall('/mcp', tokensOf(provider).access_token)).status).toBe(401);
  });
});
