import type { AddressInfo } from 'node:net';
import { Client, type OAuthClientProvider, type OAuthDiscoveryState, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { afterEach, expect } from 'vitest';
import { transferNumber } from '../../src/connections/ownership.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import type { Updater } from '../../src/updates/types.js';
import { CLIENTA, CLIENTA2 } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

/** Panel con dos cuentas y un cliente MCP oficial que pide permiso y se conecta. */

export const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

export let env: Awaited<ReturnType<typeof panelWithBot>>;
export let base = '';
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await env?.close();
});

/** anto es administradora y dueña de «otra»; vale, cuenta normal dueña de «ventas», donde escribió Ana. */
export async function conCuentas(updater?: Updater) {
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

export class Provider implements OAuthClientProvider {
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

export const host = () => ({ host: new URL(base).host });
export const pathOf = (u: URL) => u.pathname + u.search;

export async function browser(username: string) {
  const b = new Browser(env.app);
  await b.login(username);
  return b;
}

/** Muestra la página de permiso y la responde; devuelve la dirección a la que vuelve. */
export async function decide(username: string, url: URL, form: Record<string, string>) {
  const b = await browser(username);
  const page = await b.get(pathOf(url), host());
  const res = await b.post('/oauth/autorizar', { ...Object.fromEntries(url.searchParams), ...form }, { headers: host() });
  return { page, back: new URL(String(res.headers.location ?? 'http://sin-redireccion/')) };
}

export async function connect(username: string, path = '/mcp', opts: { write?: boolean; modern?: boolean } = {}) {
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
