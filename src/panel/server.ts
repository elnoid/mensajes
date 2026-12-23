import { BANDEJA_JS, LIENZO_JS, TEMA_JS } from './client.js';
import { SUAVE_JS } from './client-suave.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { field, PanelContext } from './context.js';
import { html } from './html.js';
import { accountRoutes } from './routes/accounts.js';
import { authRoutes } from './routes/auth.js';
import { notificationRoutes } from './routes/notifications.js';
import { chatRoutes } from './routes/chats.js';
import { numberRoutes } from './routes/numbers.js';
import { cloudRoutes } from './routes/cloud.js';
import { metaAppRoutes } from './routes/meta-app.js';
import { connectionRoutes } from './routes/connections.js';
import { metaAdsRoutes } from './routes/meta-ads.js';
import { aiRoutes } from './routes/ai.js';
import { aiKeyRoutes } from './routes/ai-key.js';
import { aiTestRoutes } from './routes/ai-test.js';
import { flowRoutes } from './routes/flows.js';
import { funnelRoutes } from './routes/funnel.js';
import { MCP_API_PATHS, mcpRoutes } from './routes/mcp.js';
import { META_WEBHOOK_PATH, metaWebhookRoutes } from './routes/meta-webhook.js';
import { PWA_PATHS, pwaRoutes } from './pwa.js';
import { loadSession, renewSession } from './session.js';
import { CSS } from './styles.js';
import type { PanelOptions } from './types.js';

const require = createRequire(import.meta.url);
const HTMX = readFileSync(require.resolve('htmx.org/dist/htmx.min.js'));
/** Compara dos páginas y cambia solo lo distinto (licencia 0BSD); lo usa /static/suave.js. */
const IDIOMORPH = readFileSync(path.join(path.dirname(require.resolve('idiomorph')), 'idiomorph.min.js'));
/** Tipografía Figtree (licencia OFL), servida desde el propio panel: sin CDN. */
const FONT = readFileSync(require.resolve('@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2'));

/** Rutas que no piden sesión. */
const PUBLIC = new Set([
  '/login',
  '/registro',
  '/salud',
  '/static/htmx.min.js',
  '/static/idiomorph.min.js',
  '/static/suave.js',
  '/static/panel.css',
  '/static/figtree.woff2',
  '/static/tema.js',
  '/static/lienzo.js',
  '/static/bandeja.js',
  '/favicon.ico',
  ...PWA_PATHS,
]);

const CHAT_FILE = /^\/c\/[^/]+\/chats\/\d+\/archivo\/\d+$/;

export const PANEL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; " +
  "form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': PANEL_CSP,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(self), geolocation=()',
};

/** Un POST solo se acepta si viene de una página del propio panel. */
function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
}

/** Página del panel desde donde htmx hizo el pedido (camino y parámetros), o null. */
function htmxPage(req: FastifyRequest): URL | null {
  const raw = req.headers['hx-current-url'];
  if (!req.headers['hx-request'] || typeof raw !== 'string') return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/**
 * Tras un botón se vuelve a la misma página con la misma vista: la redirección conserva los parámetros
 * que la página ya tenía (período, números, filtros, modo del editor).
 */
function keepView(req: FastifyRequest, location: string): string {
  const from = htmxPage(req);
  if (!from) return location;
  const to = new URL(location, 'http://panel');
  if (to.host !== 'panel' || to.pathname !== from.pathname) return location;
  for (const [k, v] of from.searchParams) if (k !== 'aviso' && k !== 'rapida' && !to.searchParams.has(k)) to.searchParams.set(k, v);
  return `${to.pathname}${to.search}${to.hash}`;
}

export function errorPage(ctx: PanelContext, req: FastifyRequest, reply: FastifyReply, code: number, text: string): FastifyReply {
  reply.code(code);
  return ctx.render(req, reply, {
    title: code === 404 ? 'No encontrado' : 'Error',
    notice: null,
    body: html`<section class="tarjeta"><h1>${code === 404 ? 'No encontrado' : 'No se pudo completar'}</h1>
      <p data-error>${text}</p><p><a href="/">Volver al inicio</a></p></section>`,
  });
}

/**
 * Panel web (Fastify + htmx). Escucha solo en 127.0.0.1: en el servidor, Caddy pone el HTTPS.
 * Cada ruta /c/:conn/... revisa que el usuario tenga acceso a esa conexión.
 */
export async function buildPanel(opts: PanelOptions): Promise<FastifyInstance> {
  const https = opts.https ?? false;
  const app = Fastify({
    logger: false,
    bodyLimit: 512 * 1024,
    trustProxy: https ? ['127.0.0.1', '::1'] : false,
    routerOptions: { ignoreTrailingSlash: true },
  });
  const ctx = new PanelContext(opts);
  await app.register(formbody);
  app.decorateRequest('user', null);
  app.decorateRequest('session', null);

  app.addHook('onSend', async (req, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!reply.hasHeader(k)) reply.header(k, v);
    if (req.method === 'POST' && req.headers['hx-request']) {
      const to = reply.getHeader('location');
      if (reply.statusCode === 303 && typeof to === 'string') reply.header('location', keepView(req, to));
      // La dirección de un POST no se puede abrir: si la página se muestra ahí mismo, no queda en el historial.
      else reply.header('hx-push-url', 'false');
    }
    // Los archivos de un chat no cambian: el navegador los guarda un rato para no bajarlos en cada refresco.
    if (CHAT_FILE.test(req.url) && reply.statusCode < 300) reply.header('cache-control', 'private, max-age=600');
    else if (!req.url.startsWith('/static/')) reply.header('cache-control', 'no-store');
    return payload;
  });

  app.addHook('preHandler', async (req, reply) => {
    const url = req.url.split('?')[0]!;
    // El webhook de Meta no tiene sesión ni CSRF: lo protege su firma (routes/meta-webhook.ts).
    if (opts.metaWebhook && url === META_WEBHOOK_PATH) return;
    // Lo que llama Claude (MCP y tokens) tampoco: lo protege su token (routes/mcp.ts).
    if (MCP_API_PATHS.has(url.replace(/\/$/, ''))) return;
    loadSession(opts.db, req, https, ctx.now());
    if (req.method === 'POST') {
      if (!sameOrigin(req)) return errorPage(ctx, req, reply, 403, 'Solicitud rechazada (origen distinto).');
      if (req.session) {
        const token = field(req.body, '_csrf') || String(req.headers['x-csrf-token'] ?? '');
        if (token !== req.session.csrf_token) {
          reply.code(403);
          return ctx.render(req, reply, {
            title: 'Error',
            notice: null,
            body: html`<section class="tarjeta" data-expirada><h1>No se pudo completar</h1>
              <p data-error>La página expiró. Recárgala e intenta de nuevo.</p><p><a href="/">Volver al inicio</a></p></section>`,
          });
        }
      }
    }
    if (PUBLIC.has(url)) return;
    if (req.user) {
      if (req.method === 'GET') renewSession(opts.db, req, reply, https, ctx.now());
      return;
    }
    if (req.method === 'GET' && (!req.headers['hx-request'] || req.headers['hx-boosted'])) {
      const next = url === '/' ? '' : `?siguiente=${encodeURIComponent(req.url)}`;
      return reply.redirect(`/login${next}`, 303);
    }
    // Un refresco automático va al login y después vuelve; un formulario avisa sin salir de la página (suave.js).
    if (req.headers['hx-request'] && req.method === 'GET') {
      const from = htmxPage(req);
      reply.header('hx-redirect', from ? `/login?aviso=sesion_terminada&siguiente=${encodeURIComponent(from.pathname + from.search)}` : '/login');
    }
    return reply.code(401).send('Inicia sesión');
  });

  app.get('/static/htmx.min.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=86400').send(HTMX),
  );
  app.get('/static/idiomorph.min.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=86400').send(IDIOMORPH),
  );
  app.get('/static/suave.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=3600').send(SUAVE_JS),
  );
  app.get('/static/panel.css', (_req, reply) =>
    reply.type('text/css; charset=utf-8').header('cache-control', 'public, max-age=3600').send(CSS),
  );
  app.get('/static/tema.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=3600').send(TEMA_JS),
  );
  app.get('/static/lienzo.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=3600').send(LIENZO_JS),
  );
  app.get('/static/bandeja.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=3600').send(BANDEJA_JS),
  );
  app.get('/static/figtree.woff2', (_req, reply) =>
    reply.type('font/woff2').header('cache-control', 'public, max-age=604800').send(FONT),
  );
  app.get('/favicon.ico', (_req, reply) => reply.code(204).send());
  app.get('/salud', () => ({ ok: true }));

  pwaRoutes(app);
  authRoutes(app, ctx);
  accountRoutes(app, ctx);
  notificationRoutes(app, ctx);
  connectionRoutes(app, ctx);
  numberRoutes(app, ctx);
  cloudRoutes(app, ctx);
  metaAppRoutes(app, ctx);
  metaAdsRoutes(app, ctx);
  chatRoutes(app, ctx);
  funnelRoutes(app, ctx);
  flowRoutes(app, ctx);
  aiRoutes(app, ctx);
  aiTestRoutes(app, ctx);
  aiKeyRoutes(app, ctx);
  mcpRoutes(app, ctx);
  if (opts.metaWebhook) await metaWebhookRoutes(app, opts.log, opts.metaWebhook);

  app.setNotFoundHandler((req, reply) => errorPage(ctx, req, reply, 404, 'Esta página no existe o no tienes acceso.'));
  app.setErrorHandler((err, req, reply) => {
    opts.log.error({ err, url: req.url }, 'error en el panel');
    const status = (err as { statusCode?: number }).statusCode;
    if (MCP_API_PATHS.has(req.url.split('?')[0]!)) return reply.code(status && status < 500 ? status : 500).send({ error: status && status < 500 ? 'invalid_request' : 'server_error' });
    if (status && status >= 400 && status < 500) return errorPage(ctx, req, reply, status, 'Solicitud inválida.');
    return errorPage(ctx, req, reply, 500, 'Ocurrió un error inesperado. Quedó registrado en el log.');
  });
  return app;
}
