import type { PanelUserRow } from '../db/repos/panel-users.js';
import { type Html, html } from './html.js';

export type NavConnection = { id: string; name: string; status: string };

export type PageOptions = {
  title: string;
  body: Html;
  user?: PanelUserRow | null;
  csrf?: string;
  connections?: NavConnection[];
  current?: { id: string; section: 'resumen' | 'chats' | 'embudo' | 'flujos' };
  pendingRequests?: number;
  notice?: { kind: 'ok' | 'error' | 'info'; text: string } | null;
  demo?: boolean;
};

const SECTIONS: { id: NonNullable<PageOptions['current']>['section']; label: string; path: string }[] = [
  { id: 'resumen', label: 'Resumen', path: '' },
  { id: 'chats', label: 'Chats', path: '/chats' },
  { id: 'embudo', label: 'Embudo', path: '/embudo' },
  { id: 'flujos', label: 'Flujos', path: '/flujos' },
];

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
  const nav = o.user
    ? html`<nav class="barra" aria-label="Principal">
        <a class="marca" href="/">mensajes</a>
        ${conns.length > 1 || !o.current
          ? html`<ul class="conexiones">
              ${conns.map(
                (c) =>
                  html`<li><a href="/c/${c.id}" class="${o.current?.id === c.id ? 'activa' : ''}"
                    ><span class="punto punto-${c.status === 'open' ? 'ok' : 'off'}"></span>${c.name}</a></li>`,
              )}
            </ul>`
          : ''}
        <div class="usuario">
          ${o.user.all_connections
            ? html`<a href="/cuentas" class="${o.pendingRequests ? 'con-aviso' : ''}">Cuentas${o.pendingRequests
                ? html` <span class="contador">${o.pendingRequests}</span>`
                : ''}</a>`
            : ''}
          <span class="nombre">${o.user.name}</span>
          <form method="post" action="/logout">${csrfField(o.csrf)}<button class="enlace">Salir</button></form>
        </div>
      </nav>`
    : '';
  const tabs = o.current
    ? html`<nav class="pestanas" aria-label="Conexión">
        <span class="conexion-actual">${conns.find((c) => c.id === o.current!.id)?.name ?? o.current.id}</span>
        ${SECTIONS.map(
          (s) =>
            html`<a href="/c/${o.current!.id}${s.path}" class="${s.id === o.current!.section ? 'activa' : ''}"
              ${s.id === o.current!.section ? html`aria-current="page"` : ''}>${s.label}</a>`,
        )}
      </nav>`
    : '';
  return html`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="htmx-config" content='{"includeIndicatorStyles":false,"allowEval":false,"allowScriptTags":false,"historyCacheSize":0}'>
<title>${o.title} · mensajes</title>
<link rel="stylesheet" href="/static/panel.css">
<script src="/static/htmx.min.js" defer></script>
</head>
<body>
${o.demo ? html`<div class="demo">Datos de demostración: nada de esto es real ni se envía a WhatsApp.</div>` : ''}
${nav}
<main>
${tabs}
${o.notice ? html`<p class="aviso aviso-${o.notice.kind}" role="status">${o.notice.text}</p>` : ''}
${o.body}
</main>
</body>
</html>`.value;
}
