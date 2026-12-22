import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { APP_JS } from './client.js';
import { ICON_PNG, ICON_SVG } from './app-icon.js';
import { html } from './html.js';
import { APP_NAME, page } from './layout.js';
import { CSS_VERSION } from './styles.js';

/**
 * El panel como app instalable en el celular (PWA): manifiesto, íconos y service worker.
 * El service worker solo guarda la página «Sin conexión» con su estilo y su letra: nunca chats, comprobantes ni
 * ninguna otra página del panel, que quedarían en el teléfono después de salir de la cuenta.
 */
const MANIFEST = JSON.stringify({
  id: '/',
  name: APP_NAME,
  short_name: APP_NAME,
  description: 'Tus conversaciones de WhatsApp, ventas y flujos',
  lang: 'es',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#6d4fd8',
  theme_color: '#6d4fd8',
  icons: [
    { src: '/static/icono-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/static/icono-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/static/icono-mascara.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});

const OFFLINE_PATH = '/sin-conexion';
const OFFLINE = page({
  title: 'Sin conexión',
  body: html`<section class="tarjeta sin-conexion"><h1>Sin conexión</h1>
    <p>No se pudo llegar al panel. Revisa tu internet e intenta de nuevo.</p>
    <p><a class="boton primario" href="" hx-boost="false">Reintentar</a></p></section>`,
});

const FILES = [OFFLINE_PATH, `/static/panel.css?v=${CSS_VERSION}`, '/static/figtree.woff2'];
const CACHE = `alo-${createHash('sha256').update(OFFLINE).update(FILES.join()).digest('hex').slice(0, 10)}`;

const SW_JS = `const CACHE = ${JSON.stringify(CACHE)};
const FILES = ${JSON.stringify(FILES)};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match(${JSON.stringify(OFFLINE_PATH)})));
  } else if (url.origin === location.origin && FILES.includes(url.pathname + url.search)) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
  }
});
self.addEventListener('push', (e) => {
  const m = e.data ? e.data.json() : {};
  e.waitUntil(self.registration.showNotification(m.title || ${JSON.stringify(APP_NAME)}, {
    body: m.body || '', tag: m.tag, icon: '/static/icono-192.png', data: { url: m.url || '/' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data.url, location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async (ws) => {
    if (!ws.length) return self.clients.openWindow(url);
    const w = await ws[0].focus();
    return w.url === url ? w : w.navigate(url);
  }));
});
`;

/** Rutas de la app que no piden sesión: el teléfono las pide por su cuenta. */
export const PWA_PATHS = [
  '/manifest.webmanifest',
  '/sw.js',
  OFFLINE_PATH,
  '/static/app.js',
  '/static/icono.svg',
  ...Object.keys(ICON_PNG).map((f) => `/static/${f}`),
];

export function pwaRoutes(app: FastifyInstance): void {
  const day = 'public, max-age=86400';
  app.get('/manifest.webmanifest', (_req, reply) => reply.type('application/manifest+json; charset=utf-8').send(MANIFEST));
  app.get('/sw.js', (_req, reply) => reply.type('text/javascript; charset=utf-8').send(SW_JS));
  app.get(OFFLINE_PATH, (_req, reply) => reply.type('text/html; charset=utf-8').send(OFFLINE));
  app.get('/static/app.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=3600').send(APP_JS),
  );
  app.get('/static/icono.svg', (_req, reply) => reply.type('image/svg+xml').header('cache-control', day).send(ICON_SVG));
  for (const [file, png] of Object.entries(ICON_PNG)) {
    app.get(`/static/${file}`, (_req, reply) => reply.type('image/png').header('cache-control', day).send(png));
  }
}
