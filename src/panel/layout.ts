import type { PanelUserRow } from '../db/repos/panel-users.js';
import { type Html, html } from './html.js';
import { APP_JS_VERSION, BANDEJA_JS_VERSION, LIENZO_JS_VERSION, TEMA_JS_VERSION } from './client.js';
import { SUAVE_JS_VERSION } from './client-suave.js';
import { CSS_VERSION } from './styles.js';
import { colorIndex, icon, type IconName, initials } from './icons.js';

/** Nombre de la app (cabecera, título, entrada e ícono del teléfono). */
export const APP_NAME = 'Aló';

export type NavConnection = { id: string; name: string; status: string };

export type PageOptions = {
  title: string;
  body: Html;
  user?: PanelUserRow | null;
  csrf?: string;
  connections?: NavConnection[];
  current?: { id: string; section: 'resumen' | 'chats' | 'embudo' | 'flujos' | 'numero' };
  pendingRequests?: number;
  notice?: { kind: 'ok' | 'error' | 'info'; text: string } | null;
  demo?: boolean;
  /** Página de la cuenta (Notificaciones, Cuentas): en el celular, «Atrás» ocupa el lugar del botón de cuentas. */
  back?: boolean;
  /** Clave pública de las notificaciones (null: no se ofrecen). */
  pushKey?: string | null;
  /** Se están viendo todos los números de la cuenta: se conserva al cambiar de sección. */
  allNumbers?: boolean;
};

const SECTIONS: { id: NonNullable<PageOptions['current']>['section']; label: string; path: string; icon: IconName }[] = [
  { id: 'resumen', label: 'Resumen', path: '', icon: 'inicio' },
  { id: 'chats', label: 'Chats', path: '/chats', icon: 'chats' },
  { id: 'embudo', label: 'Embudo', path: '/embudo', icon: 'embudo' },
  { id: 'flujos', label: 'Flujos', path: '/flujos', icon: 'flujos' },
  { id: 'numero', label: 'Número', path: '/numero', icon: 'telefono' },
];

/** Secciones que pueden mirar todos los números de la cuenta. */
const SCOPED = new Set(['resumen', 'chats', 'embudo']);

/** Cuadrado con las iniciales y el color propio de la conexión. */
export function connectionMark(c: { id: string; name: string }, extra = ''): Html {
  return html`<span class="marca-conexion color-${colorIndex(c.id)}${extra ? ` ${extra}` : ''}" aria-hidden="true">${initials(c.name)}</span>`;
}

export const STATUS_LABEL: Record<string, string> = {
  open: 'Conectada',
  connecting: 'Conectando…',
  reconnecting: 'Reconectando…',
  qr: 'Esperando QR',
  logged_out: 'Sesión cerrada',
  stopped: 'Detenida',
};

export function statusBadge(status: string): Html {
  const kind = status === 'open' ? 'ok' : status === 'qr' || status === 'logged_out' ? 'alerta' : 'neutro';
  return html`<span class="estado estado-${kind}">${STATUS_LABEL[status] ?? status}</span>`;
}

/** Campo oculto con el token CSRF: va en todo formulario POST. */
export function csrfField(token: string | undefined): Html {
  return html`<input type="hidden" name="_csrf" value="${token ?? ''}">`;
}

export function page(o: PageOptions): string {
  const conns = o.connections ?? [];
  const current = o.current ? (conns.find((c) => c.id === o.current!.id) ?? { id: o.current.id, name: o.current.id, status: 'stopped' }) : null;
  /** Al cambiar de número se sigue en la misma sección. */
  const here = SECTIONS.find((s) => s.id === o.current?.section)?.path ?? '';
  const header = o.user
    ? html`<header class="cabecera" data-cuenta="${o.user.id}" data-push-clave="${o.pushKey ?? ''}">
        <a class="marca" href="/">${APP_NAME}</a>
        ${current
          ? html`<details class="selector">
              <summary aria-label="Cambiar de conexión">${connectionMark(current)}<span class="selector-nombre">${current.name}</span>
                <span class="punto punto-${current.status === 'open' ? 'ok' : 'off'}" title="${STATUS_LABEL[current.status] ?? current.status}"></span>${icon('abajo')}</summary>
              <ul class="selector-lista">
                ${conns.map(
                  (c) => html`<li><a href="/c/${c.id}${here}" class="${c.id === current.id ? 'activa' : ''}">${connectionMark(c)}
                    <span>${c.name}<small>${STATUS_LABEL[c.status] ?? c.status}</small></span></a></li>`,
                )}
                <li><a href="/">Todos los números</a></li>
              </ul>
            </details>
            <nav class="secciones" aria-label="Secciones">
              ${SECTIONS.map(
                (s) => html`<a href="/c/${current.id}${s.path}${o.allNumbers && SCOPED.has(s.id) ? '?numeros=todos' : ''}" class="seccion-${s.id}${s.id === o.current!.section ? ' activa' : ''}"
                  ${s.id === o.current!.section ? html`aria-current="page"` : ''}>${icon(s.icon)}<span>${s.label}</span></a>`,
              )}
            </nav>`
          : ''}
        <div class="usuario">
          ${o.back ? html`<a href="/" class="atras" data-atras>${icon('volver')}Atrás</a>` : ''}
          ${o.user.is_admin
            ? html`<a href="/cuentas" class="cuentas${o.back ? ' ocultar-movil' : ''}" title="Cuentas">${icon('cuentas')}<span class="ocultar-movil">Cuentas</span>${o.pendingRequests
                ? html`<span class="contador">${o.pendingRequests}</span>`
                : ''}</a>`
            : ''}
          ${o.pushKey ? html`<a href="/notificaciones" title="Notificaciones" aria-label="Notificaciones">${icon('campana')}</a>` : ''}
          <button type="button" class="boton-icono tema-boton" data-tema-boton title="Modo claro u oscuro"
            aria-label="Cambiar entre modo claro y oscuro">${icon('luna', 'i-luna')}${icon('sol', 'i-sol')}</button>
          <span class="nombre ocultar-movil">${o.user.name}</span>
          <form method="post" action="/logout">${csrfField(o.csrf)}<button class="boton-icono" title="Salir">${icon('salir')}<span class="ocultar-movil">Salir</span></button></form>
        </div>
      </header>`
    : '';
  return html`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="htmx-config" content='{"includeIndicatorStyles":false,"allowEval":false,"allowScriptTags":false,"historyCacheSize":0,"responseHandling":[{"code":"204","swap":false},{"code":"...","swap":true}]}'>
<title>${o.title} · ${APP_NAME}</title>
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1f1d29" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-title" content="${APP_NAME}">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/static/icono.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/icono-apple.png">
<link rel="preload" href="/static/figtree.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/panel.css?v=${CSS_VERSION}">
<script src="/static/tema.js?v=${TEMA_JS_VERSION}"></script>
<script src="/static/htmx.min.js" defer></script>
<script src="/static/idiomorph.min.js" defer></script>
<script src="/static/suave.js?v=${SUAVE_JS_VERSION}" defer></script>
<script src="/static/lienzo.js?v=${LIENZO_JS_VERSION}" defer></script>
<script src="/static/bandeja.js?v=${BANDEJA_JS_VERSION}" defer></script>
<script src="/static/app.js?v=${APP_JS_VERSION}" defer></script>
</head>
<body hx-boost="true" hx-ext="suave">
${o.demo ? html`<div class="demo">Datos de demostración: nada de esto es real ni se envía a WhatsApp.</div>` : ''}
${header}
<main>
${o.notice ? html`<p class="aviso aviso-${o.notice.kind} aviso-flotante" role="${o.notice.kind === 'error' ? 'alert' : 'status'}">${o.notice.kind === 'ok' ? icon('check') : ''}${o.notice.text}</p>` : ''}
${o.body}
</main>
</body>
</html>`.value;
}
