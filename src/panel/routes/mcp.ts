import { randomUUID } from 'node:crypto';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { deleteMcpGrant, getMcpClient, listMcpGrants, type McpClientRow, type McpKind, registerMcpClient } from '../../db/repos/mcp.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { isAdmin } from '../../db/repos/panel-users.js';
import { setupGuide } from '../../mcp/guide.js';
import { allowedRedirect, authenticate, createCode, exchange, kindOfResource, matchesRedirect, MCP_PATHS, revoke, SCOPES } from '../../mcp/oauth.js';
import { buildMcpServer } from '../../mcp/server.js';
import { field, type PanelContext, query } from '../context.js';
import { fmtDateTime, html } from '../html.js';
import { icon } from '../icons.js';
import { csrfField } from '../layout.js';
import { errorPage, PANEL_CSP } from '../server.js';

export const CONNECTORS_PATH = '/conectar-claude';
const GUIDE_PATH = `${CONNECTORS_PATH}/guia`;
const AUTHORIZE_PATH = '/oauth/autorizar';
const PRM = '/.well-known/oauth-protected-resource';
const ASM = '/.well-known/oauth-authorization-server';

const KINDS: McpKind[] = ['cliente', 'admin'];
const KIND_NAME: Record<McpKind, string> = { cliente: 'Aló', admin: 'Aló (administración)' };

/** Rutas que llama Claude, no el navegador: sin sesión ni CSRF. Las protege el token, o el código y su PKCE. */
export const MCP_API_PATHS = new Set([
  ...KINDS.map((k) => MCP_PATHS[k]),
  ...KINDS.map((k) => PRM + MCP_PATHS[k]),
  ASM,
  '/oauth/token',
  '/oauth/registrar',
  '/oauth/revocar',
]);

const RegisterSchema = z.object({
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().max(500)).min(1).max(10),
});

/** Parámetros del pedido de permiso: llegan en la dirección y vuelven en el formulario. */
const PARAMS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const;
type Ask = { client: McpClientRow; redirectUri: string; state: string; challenge: string; kind: McpKind; mayWrite: boolean };

/**
 * Los dos MCP (`/mcp`, cuentas normales; `/mcp/admin`, administradores), el permiso con la cuenta del panel
 * (OAuth) y la página «Conectar con Claude».
 */
export function mcpRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const https = ctx.opts.https ?? false;
  const baseUrl = (req: FastifyRequest): string => `${https ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;

  // ───────────── lo que llama Claude ─────────────

  app.get(ASM, (req) => {
    const base = baseUrl(req);
    return {
      issuer: base,
      authorization_endpoint: base + AUTHORIZE_PATH,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/registrar`,
      revocation_endpoint: `${base}/oauth/revocar`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: SCOPES,
    };
  });

  app.post('/oauth/registrar', (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_client_metadata' });
    const uris = parsed.data.redirect_uris;
    if (!uris.every(allowedRedirect)) {
      return reply.code(400).send({ error: 'invalid_redirect_uri', error_description: 'Solo se aceptan claude.ai, claude.com y programas del mismo computador.' });
    }
    const name = parsed.data.client_name?.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Programa sin nombre';
    const at = ctx.now();
    const client = registerMcpClient(db, { id: randomUUID(), name, redirectUris: uris, at });
    if (!client) return reply.code(429).send({ error: 'temporarily_unavailable' });
    return reply.code(201).send({
      client_id: client.id,
      client_id_issued_at: Math.floor(at.getTime() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });

  app.post('/oauth/token', (req, reply) => {
    const result = exchange(db, (name) => field(req.body, name), baseUrl(req), ctx.now());
    return reply.code('error' in result ? (result.error === 'invalid_client' ? 401 : 400) : 200).send(result);
  });

  app.post('/oauth/revocar', (req, reply) => {
    revoke(db, field(req.body, 'client_id'), field(req.body, 'token'));
    return reply.code(200).send({});
  });

  for (const kind of KINDS) {
    app.get(PRM + MCP_PATHS[kind], (req) => {
      const base = baseUrl(req);
      return { resource: base + MCP_PATHS[kind], authorization_servers: [base], scopes_supported: SCOPES, bearer_methods_supported: ['header'], resource_name: KIND_NAME[kind] };
    });

    // Un servidor nuevo por pedido: el permiso y el rol se revisan siempre de nuevo.
    app.route({
      method: ['GET', 'POST', 'DELETE'],
      url: MCP_PATHS[kind],
      handler: async (req, reply) => {
        const session = authenticate(db, req.headers.authorization, kind, ctx.now());
        if (!session) {
          const why = req.headers.authorization ? 'error="invalid_token", ' : '';
          return reply
            .code(401)
            .header('www-authenticate', `Bearer ${why}resource_metadata="${baseUrl(req)}${PRM}${MCP_PATHS[kind]}"`)
            .send({ error: 'invalid_token' });
        }
        // Avisos de cambios (GET, subscriptions/listen) no hay: cada pedido se responde y se cierra.
        const handler = createMcpHandler(() => buildMcpServer(ctx.opts, session), {
          maxSubscriptions: 0,
          logger: { warn: (...a: unknown[]) => ctx.opts.log.warn({ detalle: a }, 'MCP') },
          onerror: (err) => ctx.opts.log.warn({ err }, 'pedido inválido al MCP'),
        });
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && k !== 'content-length') headers.set(k, v);
        const request = new Request(baseUrl(req) + MCP_PATHS[kind], {
          method: req.method,
          headers,
          ...(req.method === 'POST' ? { body: JSON.stringify(req.body ?? null) } : {}),
        });
        const res = await handler.fetch(request);
        const body = Buffer.from(await res.arrayBuffer());
        reply.code(res.status);
        res.headers.forEach((v, k) => {
          if (k !== 'content-length') reply.header(k, v);
        });
        return reply.send(body.length ? body : null);
      },
    });
  }

  // ───────────── permiso (en el navegador, con la sesión del panel) ─────────────

  /** Revisa el pedido. Si el programa o su dirección no son válidos, no se vuelve a ellos: se explica aquí. */
  const readAsk = (req: FastifyRequest, reply: FastifyReply, get: (name: string) => string): Ask | null => {
    const client = getMcpClient(db, get('client_id'));
    const redirectUri = get('redirect_uri');
    if (!client || !matchesRedirect(client, redirectUri)) {
      void errorPage(ctx, req, reply, 400, 'Este pedido de permiso no es válido o venció. En Claude, quita el conector y agrégalo de nuevo.');
      return null;
    }
    const state = get('state').slice(0, 2000);
    const fail = (error: string) => {
      goBack(req, reply, { redirectUri, state }, { error });
      return null;
    };
    if (get('response_type') !== 'code') return fail('unsupported_response_type');
    const challenge = get('code_challenge');
    if (get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) return fail('invalid_request');
    const kind = kindOfResource(get('resource'), baseUrl(req));
    if (!kind) return fail('invalid_target');
    const scopes = get('scope').split(/\s+/);
    return { client, redirectUri, state, challenge, kind, mayWrite: scopes.includes('escribir') || !scopes.includes('leer') };
  };

  function goBack(req: FastifyRequest, reply: FastifyReply, to: { redirectUri: string; state: string }, params: Record<string, string>): FastifyReply {
    const url = new URL(to.redirectUri);
    for (const [k, v] of Object.entries({ ...params, ...(to.state ? { state: to.state } : {}), iss: baseUrl(req) })) url.searchParams.set(k, v);
    return reply.redirect(url.toString(), 303);
  }

  app.get(AUTHORIZE_PATH, (req, reply) => {
    // Al llegar desde el login (htmx) se carga la página completa: el formulario sale del panel y necesita su propia CSP.
    if (req.headers['hx-request']) return reply.header('hx-redirect', req.url).send('');
    const ask = readAsk(req, reply, (n) => query(req, n));
    if (!ask) return reply;
    const user = req.user!;
    if (ask.kind === 'admin' && !isAdmin(user)) {
      return errorPage(ctx, req, reply, 403, `Este conector es solo para administradores. El tuyo es ${baseUrl(req)}${MCP_PATHS.cliente}`);
    }
    const target = new URL(ask.redirectUri);
    // Tras el POST se vuelve al programa: esta página puede enviar formularios también a su dirección.
    void reply.header('content-security-policy', PANEL_CSP.replace("form-action 'self'", `form-action 'self' ${target.origin}`));
    return ctx.render(req, reply, {
      title: 'Dar permiso',
      back: true,
      body: html`<div class="numero-pagina"><section class="tarjeta">
        <h1>¿Conectar ${ask.client.name} con ${KIND_NAME[ask.kind]}?</h1>
        <p>Entraste como <strong>${user.name}</strong> (@${user.username}). El permiso vuelve a <strong>${target.host}</strong>.</p>
        <p>${ask.kind === 'admin'
          ? 'Podrá ver las cuentas, los números y los chats de todos, también los nombres y teléfonos.'
          : 'Podrá ver tus números, ventas y chats, también los nombres y teléfonos de quienes te escriben.'}</p>
        <form method="post" action="${AUTHORIZE_PATH}" class="formulario" hx-boost="false">${csrfField(req.session!.csrf_token)}
          ${PARAMS.map((n) => html`<input type="hidden" name="${n}" value="${query(req, n)}">`)}
          ${ask.mayWrite
            ? html`<label class="casilla"><input type="checkbox" name="cambios" value="1" checked>
                <span>También hacer cambios<small>${ask.kind === 'admin'
                  ? 'Enviar mensajes de WhatsApp, pausar el bot, editar y encender flujos y su IA, aprobar cuentas, quitar accesos y asignar números.'
                  : 'Enviar mensajes de WhatsApp a tu nombre, pausar el bot, editar y encender tus flujos y su IA, y poner etiquetas y notas.'}</small></span></label>`
            : ''}
          <button class="primario" name="decision" value="permitir">Permitir</button>
          <button name="decision" value="cancelar">Cancelar</button>
        </form>
        <p class="ayuda">Si no empezaste esto tú en Claude, cancela. Puedes quitar el permiso cuando quieras en «Conectar con Claude».</p>
      </section></div>`,
    });
  });

  app.post(AUTHORIZE_PATH, (req, reply) => {
    const ask = readAsk(req, reply, (n) => field(req.body, n));
    if (!ask) return reply;
    const user = req.user!;
    if (field(req.body, 'decision') !== 'permitir' || (ask.kind === 'admin' && !isAdmin(user))) return goBack(req, reply, ask, { error: 'access_denied' });
    const canWrite = ask.mayWrite && field(req.body, 'cambios') === '1';
    const code = createCode(db, { userId: user.id, clientId: ask.client.id, kind: ask.kind, canWrite, redirectUri: ask.redirectUri, challenge: ask.challenge, at: ctx.now() });
    logPanelAction(db, { userId: user.id, action: 'mcp_permitir', detail: { programa: ask.client.name, mcp: ask.kind, cambios: canWrite }, at: ctx.now() });
    return goBack(req, reply, ask, { code });
  });

  // ───────────── «Conectar con Claude» ─────────────

  app.get(CONNECTORS_PATH, (req, reply) => {
    const user = req.user!;
    const base = baseUrl(req);
    const kinds = isAdmin(user) ? KINDS : (['cliente'] as McpKind[]);
    const grants = listMcpGrants(db, user.id, ctx.now());
    return ctx.render(req, reply, {
      title: 'Conectar con Claude',
      back: true,
      body: html`<p class="volver"><a href="/">${icon('volver')} Números</a></p>
        <div class="encabezado"><h1>Conectar con Claude</h1></div>
        <div class="numero-pagina">
          <section class="tarjeta">
            <h2>Cómo conectarlo</h2>
            <p>Con esto le puedes pedir a Claude, por ejemplo, «¿quién me espera?» o «¿cuánto vendí esta semana?».</p>
            <ol class="pasos-meta">
              <li>En Claude, abre la configuración, entra a «Conectores» y agrega un conector personalizado.</li>
              <li>Pega esta dirección:
                ${kinds.map((k) => html`<p>${k === 'admin' ? 'Administración (todas las cuentas):' : 'Tus números:'}<br><code>${base}${MCP_PATHS[k]}</code></p>`)}</li>
              <li>Entra con tu cuenta de Aló y elige si Claude solo consulta o también hace cambios.</li>
            </ol>
            <p class="ayuda">Lo que Claude consulta (chats, nombres y teléfonos) queda en tu conversación con Claude.</p>
          </section>
          <section class="tarjeta" id="guia">
            <h2>Configurar Aló con Claude</h2>
            <p>Descarga la guía, adjúntala en una conversación con Claude y pídele que te ayude a configurar todo: te hace preguntas,
              escribe tus flujos y el prompt de la IA, y los deja apagados hasta que los apruebes.</p>
            <a class="boton" href="${GUIDE_PATH}" download hx-boost="false">${icon('descargar')} Descargar la guía</a>
          </section>
          <section class="tarjeta" id="permisos">
            <h2>Permisos dados</h2>
            ${grants.length === 0
              ? html`<p class="sutil">Todavía no conectas nada.</p>`
              : html`<ul class="numeros-cuenta">${grants.map(
                  (g) => html`<li><span><strong>${g.client_name}</strong> · ${KIND_NAME[g.kind]} · ${g.can_write ? 'consulta y hace cambios' : 'solo consulta'}
                      <small class="sutil">Desde el ${fmtDateTime(g.created_at)}${g.last_used_at ? ` · último uso ${fmtDateTime(g.last_used_at)}` : ''}</small></span>
                    <form method="post" action="${CONNECTORS_PATH}/quitar">${csrfField(req.session!.csrf_token)}<input type="hidden" name="permiso" value="${g.id}">
                      <button class="peligro-texto enlace" data-confirmar="¿Quitar el permiso? Claude deja de tener acceso al tiro.">Quitar</button></form></li>`,
                )}</ul>`}
          </section>
        </div>`,
    });
  });

  /** La guía para el asistente de cada persona, con la dirección de este servidor. */
  app.get(GUIDE_PATH, (req, reply) =>
    reply
      .type('text/markdown; charset=utf-8')
      .header('content-disposition', 'attachment; filename="guia-alo-para-claude.md"')
      .send(setupGuide(baseUrl(req) + MCP_PATHS.cliente)),
  );

  app.post(`${CONNECTORS_PATH}/quitar`, (req, reply) => {
    if (deleteMcpGrant(db, Number(field(req.body, 'permiso')) || 0, req.user!.id)) {
      logPanelAction(db, { userId: req.user!.id, action: 'mcp_quitar', at: ctx.now() });
    }
    return reply.redirect(`${CONNECTORS_PATH}?aviso=mcp_quitado`, 303);
  });
}
