import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { scaleDelay } from '../../core/time-scale.js';
import { clearPause, getChatState, isPaused, markChatHandled, markChatRead, setChatNote, setPause } from '../../db/repos/chat-state.js';
import { getConnection } from '../../db/repos/connections.js';
import { type ContactRow, getContact } from '../../db/repos/contacts.js';
import { logFlowEvent } from '../../db/repos/events.js';
import { cancelJob, getJob, listJobs } from '../../db/repos/jobs.js';
import { getMessage, listMessages, type MessageRow } from '../../db/repos/messages.js';
import { countUnreadNotices } from '../../db/repos/panel-notices.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { listPayments } from '../../db/repos/payments.js';
import { deleteQuickReply, listQuickReplies, saveQuickReply } from '../../db/repos/quick-replies.js';
import { isActiveStatus, listRuns } from '../../db/repos/runs.js';
import { addTag, listContactTags, removeTag } from '../../db/repos/tags.js';
import { TemplateSchema, type TemplateDef } from '../../flows/schema.js';
import { formatPhone } from '../../pipeline/format.js';
import { MAX_MANUAL_TEXT, type ManualMessage } from '../../pipeline/manual.js';
import type { OutgoingMedia } from '../../whatsapp/adapter.js';
import { isOggOpus, toVoiceNote } from '../audio.js';
import { BoardDescriber, humanize } from '../board.js';
import { avatar, chatCard } from '../cards.js';
import { field, type PanelContext, query } from '../context.js';
import { chatFile, conversation, isPdf, quickOptions } from '../conversation.js';
import { fmtDateTime, fmtShort, type Html, html } from '../html.js';
import { icon } from '../icons.js';
import { type InboxChat, listInbox, type Vista, VISTAS } from '../inbox.js';
import { END_REASON, JOB_KIND, PAYMENT_STATUS, RUN_STATUS } from '../labels.js';
import { csrfField } from '../layout.js';
import { type ChatFilters, ESTADOS, type Estado, listCurrentSteps, listTagNames } from '../queries.js';
import { type Scope, scopeFor, scopeSelector, withScope } from '../scope.js';
import { errorPage } from '../server.js';
import { acceptUploads, mediaType, type Upload, uploadsOf } from '../uploads.js';
import { requireConnection } from './connections.js';
import { exportChats } from './export.js';

/** Chats que se muestran de entrada en la bandeja; «Ver más» suma otros tantos. */
const PAGE = 50;
const MAX_SHOWN = 1000;
const MAX_TAG = 40;
const MAX_NOTE = 2000;
/** Meta no acepta imágenes de más de 5 MB. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Envíos que se pueden cancelar sueltos (cortar un paso o una espera dejaría el flujo a medias: para eso está la pausa). */
const CANCELABLE = new Set(['followup']);

/** De dónde se leen la vista y los filtros: la dirección o, en un formulario, su campo oculto `lista`. */
type Source = (name: string) => string;
const sourceOf = (req: FastifyRequest): Source => {
  if (req.method !== 'POST') return (name) => query(req, name);
  const p = new URLSearchParams(field(req.body, 'lista'));
  return (name) => p.get(name) ?? '';
};

function readFilters(get: Source): ChatFilters {
  const estado = get('estado');
  return {
    q: get('q').slice(0, 80),
    tag: get('etiqueta').slice(0, MAX_TAG),
    estado: estado in ESTADOS ? (estado as Estado) : 'todos',
    paso: get('paso').slice(0, 64),
  };
}

/** Querystring de los filtros (para enlaces que los conservan). */
function filterQuery(f: ChatFilters, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.tag) p.set('etiqueta', f.tag);
  if (f.estado && f.estado !== 'todos') p.set('estado', f.estado);
  if (f.paso) p.set('paso', f.paso);
  for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Opciones de pausa: la de la conexión (24 h por defecto), 1 hora y 7 días. */
const durationLabel = (m: number) => (m % 1440 === 0 && m > 1440 ? `${m / 1440} días` : m % 60 === 0 ? `${m / 60} h` : `${m} min`);
function pauseOptions(defaultMin: number): { min: number; label: string }[] {
  const opts = [{ min: defaultMin, label: `${durationLabel(defaultMin)} (normal)` }];
  for (const m of [60, 7 * 1440]) if (m !== defaultMin) opts.push({ min: m, label: durationLabel(m) });
  return opts;
}

/** Lo que se reenvía a la página del chat cuando una respuesta no salió (para no perder lo escrito). */
type ChatExtra = { error?: string; draft?: string; template?: TemplateDef };

export function chatRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const official = (id: string) => ctx.opts.live.official(id);

  type View = { scope: Scope; f: ChatFilters; vista: Vista; limit: number; query: (extra?: Record<string, string>) => string };
  /** Vista y filtros de la bandeja en este pedido, y cómo escribirlos en un enlace. */
  const viewOf = (req: FastifyRequest, conn: string): View => {
    const get = sourceOf(req);
    const f = readFilters(get);
    const vista = get('vista') in VISTAS ? (get('vista') as Vista) : 'todos';
    const scope = scopeFor(ctx, req, conn, get('numeros'));
    const limit = Math.min(MAX_SHOWN, Math.max(PAGE, Math.trunc(Number(get('ver'))) || PAGE));
    const base: Record<string, string> = { vista: vista === 'todos' ? '' : vista, numeros: scope.all ? 'todos' : '', ver: limit > PAGE ? String(limit) : '' };
    return { scope, f, vista, limit, query: (extra = {}) => filterQuery(f, { ...base, ...extra }) };
  };

  /** Columna izquierda: buscador, vistas y chats. `current`: el chat abierto. */
  const inbox = (req: FastifyRequest, conn: string, v: View, current?: number): Html => {
    const now = ctx.now();
    const { scope, f, vista } = v;
    const here = current === undefined ? `/c/${conn}/chats` : `/c/${conn}/chats/${current}`;
    const names = new Map(scope.numbers.map((c) => [c.id, c.name]));
    const { rows, counts } = listInbox(db, scope.ids, f, now, { vista, limit: v.limit, official });
    const describer = new BoardDescriber(db, now, getConnection(db, conn)!.timezone);
    const tags = listTagNames(db, scope.ids);
    const steps = listCurrentSteps(db, scope.ids);
    if (f.paso && !steps.includes(f.paso)) steps.push(f.paso);
    const extraFilters = Boolean(f.tag || f.paso || f.estado !== 'todos');
    const vistas = (Object.keys(VISTAS) as Vista[]).filter((k) => k !== 'vencer' || vista === 'vencer' || scope.ids.some(official));
    const notices = countUnreadNotices(db, scope.ids);
    const total = counts[vista];
    const empty: Record<Vista, string> = {
      esperan: 'Nadie te espera. ¡Todo al día!',
      vencer: 'A nadie se le cierra pronto la ventana de 24 horas.',
      bot: 'El bot no está conversando con nadie.',
      todos: 'Todavía no hay chats.',
    };
    const title = current === undefined ? html`<h1>Chats</h1>` : html`<h2 class="titulo">Chats</h2>`;

    return html`<section class="bandeja-lista" aria-label="Lista de chats">
      <div class="bandeja-filtros">
        <div class="bandeja-titulo">${title}
          <details class="menu"><summary class="boton-icono">${icon('descargar')} Exportar</summary>
            <div class="menu-caja"><a href="/c/${conn}/exportar${v.query({ formato: 'csv', vista: '' })}" hx-boost="false">CSV (Excel)</a>
              <a href="/c/${conn}/exportar${v.query({ formato: 'json', vista: '' })}" hx-boost="false">JSON</a></div></details></div>
        ${scopeSelector(ctx, req, scope, '/chats', filterQuery(f, { vista: vista === 'todos' ? '' : vista }).slice(1))}
        <form class="filtros" method="get" action="${here}" hx-get="${here}"
          hx-target="#lista" hx-select="#lista" hx-swap="outerHTML" hx-push-url="true"
          hx-trigger="input changed delay:400ms from:input[name=q], change, submit">
          ${vista === 'todos' ? '' : html`<input type="hidden" name="vista" value="${vista}">`}
          ${scope.all ? html`<input type="hidden" name="numeros" value="todos">` : ''}
          <label class="buscador">${icon('buscar')}<span class="oculto">Buscar</span>
            <input type="search" name="q" value="${f.q}" placeholder="Buscar nombre, teléfono o mensaje"></label>
          <details class="mas-filtros" ${extraFilters ? 'open' : ''}><summary>${icon('filtro')} Filtros</summary>
            <div class="mas-filtros-caja">
              <label>Estado <select name="estado">
                ${Object.entries(ESTADOS).map(([k, t]) => html`<option value="${k}" ${f.estado === k ? 'selected' : ''}>${t}</option>`)}
              </select></label>
              <label>Etiqueta <select name="etiqueta"><option value="">Todas</option>
                ${tags.map((t) => html`<option ${f.tag === t ? 'selected' : ''}>${t}</option>`)}
              </select></label>
              <label>Paso actual <select name="paso"><option value="">Cualquiera</option>
                ${steps.map((s) => html`<option value="${s}" ${f.paso === s ? 'selected' : ''}>${humanize(s)}</option>`)}
              </select></label></div></details>
          <noscript><button>Filtrar</button></noscript>
        </form>
      </div>
      <div id="lista">
        <nav class="vistas" aria-label="Qué chats ver">${vistas.map(
          (k) => html`<a href="${here}${v.query({ vista: k === 'todos' ? '' : k })}" class="${k === vista ? 'activa' : ''}"
            ${k === vista ? html`aria-current="page"` : ''}>${VISTAS[k]}${k === 'esperan' || k === 'vencer' ? html` <span class="n">${counts[k]}</span>` : ''}</a>`,
        )}</nav>
        ${notices
          ? html`<p class="aviso-bot-enlace"><a href="${withScope(scope, `/c/${conn}`)}#avisos">${icon('alerta')}
              ${notices === 1 ? '1 aviso del bot sin leer' : `${notices} avisos del bot sin leer`}</a></p>`
          : ''}
        <p class="sutil resumen-lista">${total} ${total === 1 ? 'chat' : 'chats'}${vista === 'esperan' && total > 1
          ? official(conn) ? ' · primero los que vencen pronto, después quien lleva más esperando' : ' · primero quien lleva más esperando'
          : ''}</p>
        ${rows.length === 0
          ? html`<p class="vacio bandeja-nada">${f.q || extraFilters ? 'No hay chats con estos filtros.' : empty[vista]}</p>`
          : html`<ul class="chats">${rows.map(
              (r) => html`<li>${chatCard(describer.describe(r), now, {
                href: `/c/${r.connection_id}/chats/${r.id}${v.query()}`,
                current: r.id === current,
                ...(scope.all ? { numberName: names.get(r.connection_id) } : {}),
              })}</li>`,
            )}</ul>`}
        ${total > rows.length ? html`<p class="ver-mas"><a class="boton" href="${here}${v.query({ ver: String(v.limit + PAGE) })}">Ver más</a></p>` : ''}
      </div>
    </section>`;
  };

  app.get('/c/:conn/chats', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return ctx.render(req, reply, {
      title: 'Chats',
      current: { id: conn, section: 'chats' },
      body: html`<div class="bandeja">${inbox(req, conn, viewOf(req, conn))}
        <section class="bandeja-vacia"><p>${icon('chats')}</p><p>Elige un chat para ver la conversación y responder.</p></section></div>`,
    });
  });

  const contactFor = (req: FastifyRequest, reply: FastifyReply): { conn: string; contact: ContactRow } | null => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return null;
    const id = Number((req.params as { contact: string }).contact);
    const contact = Number.isInteger(id) ? getContact(db, conn, id) : undefined;
    if (!contact) {
      void errorPage(ctx, req, reply, 404, 'Este chat no existe.');
      return null;
    }
    return { conn, contact };
  };

  /** Cuadro para responder: texto, imagen, PDF o nota de voz; fuera de las 24 h de la API oficial, plantilla. */
  const composer = (
    conn: string,
    contact: ContactRow,
    o: { hidden: Html; pauseLabel: string | null; cutsSequence: boolean; links: string; resend: number },
    extra: ChatExtra,
  ): Html => {
    const base = `/c/${conn}/chats/${contact.id}`;
    const error = extra.error ? html`<p class="aviso aviso-error" role="alert">${extra.error}</p>` : '';
    if (ctx.connectionStatus(conn) !== 'open') {
      return html`<div class="responder" id="responder" data-modo="sin-conexion">${error}<p class="sutil">Para responder desde aquí,
        el número tiene que estar conectado (revisa su estado en «Resumen»).</p></div>`;
    }
    const pause = o.pauseLabel
      ? html`<label class="pausar-al-enviar"><input type="checkbox" name="pausar" value="1" checked> Al enviar, pausar el bot ${o.pauseLabel} en este chat${o.cutsSequence
          ? ' (no le llegará el resto de lo que está enviando)' : ''}</label>`
      : '';
    const w = ctx.opts.live.replyWindow(conn, contact.id);
    if (w && !w.open) {
      const t = extra.template;
      return html`<div class="responder" id="responder" data-modo="plantilla">${error}
        <p class="aviso aviso-info"><span>${w.lastIncoming ? 'Pasaron más de 24 horas desde su último mensaje' : 'Esta clienta todavía no te ha escrito'}:
          por la API oficial solo se le puede escribir con una <strong>plantilla aprobada por Meta</strong> (se paga por envío).
          Cuando ella vuelva a escribir, podrás responder libremente.</span></p>
        <form method="post" action="${base}/responder" class="responder-plantilla">${o.hidden}<input type="hidden" name="tipo" value="plantilla">
          <div class="plantilla-campos">
            <label>Nombre de la plantilla <input name="plantilla" required value="${t?.name ?? ''}" placeholder="recordatorio_aporte" autocomplete="off" spellcheck="false"></label>
            <label>Idioma <input name="idioma" value="${t?.language ?? 'es'}" size="6" autocomplete="off" spellcheck="false"></label>
          </div>
          <label>Valores de {{1}}, {{2}}… (uno por línea; opcional) <textarea name="valores" rows="2">${(t?.params ?? []).join('\n')}</textarea></label>
          <div class="responder-pie">${pause || html`<span></span>`}<button class="primario">Enviar plantilla</button></div>
        </form></div>`;
    }
    const quick = quickOptions(ctx, conn, contact);
    const own = listQuickReplies(db, conn);
    const sep = o.links ? '&' : '?';
    return html`<div class="responder" id="responder" data-modo="texto">${error}
      <div class="rapidas">
        ${quick.map((q) => html`<a class="rapida" href="${base}${o.links}${sep}rapida=${q.key}#responder" data-rapida="${q.text}">${q.title}</a>`)}
        ${o.resend
          ? html`<form method="post" action="${base}/reenviar" hx-confirm="¿Reenviarle ${o.resend === 1 ? 'el PDF' : `los ${o.resend} PDF`} que ya recibió?">${o.hidden}
              <button class="rapida">Reenviar ${o.resend === 1 ? 'PDF' : `${o.resend} PDF`}</button></form>`
          : ''}
        <details class="menu rapidas-editar"><summary>Respuestas rápidas</summary>
          <div class="menu-caja">
            ${own.length ? html`<ul>${own.map((q) => html`<li><span><strong>${q.title}</strong><small>${q.text.slice(0, 90)}</small></span>
              <form method="post" action="${base}/rapidas/borrar">${o.hidden}<input type="hidden" name="id" value="${q.id}">
                <button class="enlace" aria-label="Borrar ${q.title}">borrar</button></form></li>`)}</ul>` : ''}
            <form method="post" action="${base}/rapidas">${o.hidden}
              <label>Nombre <input name="titulo" maxlength="40" required placeholder="Horario"></label>
              <label>Texto <textarea name="texto" rows="3" maxlength="${MAX_MANUAL_TEXT}" required></textarea></label>
              <small>Puedes usar {{nombre}} y {{banco}}. Quedan para todos los chats de este número.</small>
              <button>Guardar respuesta</button></form>
          </div></details>
      </div>
      <form method="post" action="${base}/responder" enctype="multipart/form-data" class="escribir">${o.hidden}<input type="hidden" name="tipo" value="texto">
        <p class="adjunto" data-adjunto hidden><span></span> <button type="button" class="enlace" data-quitar-adjunto>quitar</button></p>
        <div class="escribir-fila">
          <label class="boton-redondo" title="Adjuntar imagen o PDF">${icon('clip')}<span class="oculto">Adjuntar imagen o PDF</span>
            <input type="file" name="archivo" accept="image/jpeg,image/png,application/pdf,.pdf"></label>
          <label class="escribir-texto"><span class="oculto">Mensaje para la clienta</span>
            <textarea name="texto" rows="1" maxlength="${MAX_MANUAL_TEXT}" placeholder="Responder…">${extra.draft ?? ''}</textarea></label>
          <button type="button" class="boton-redondo" data-grabar hidden title="Grabar nota de voz" aria-label="Grabar nota de voz">${icon('microfono')}</button>
          <button class="primario">Enviar</button>
        </div>
        ${pause}
      </form></div>`;
  };

  const chatPage = (req: FastifyRequest, reply: FastifyReply, found: { conn: string; contact: ContactRow }, extra: ChatExtra = {}) => {
    const { conn, contact } = found;
    const now = ctx.now();
    const c = getConnection(db, conn)!;
    const tz = c.timezone;
    markChatRead(db, conn, contact.id, now);
    const v = viewOf(req, conn);
    const links = v.query();
    const hidden = html`${csrfField(req.session!.csrf_token)}<input type="hidden" name="lista" value="${links.slice(1)}">`;
    const base = `/c/${conn}/chats/${contact.id}`;
    const messages = listMessages(db, conn, contact.id);
    const runs = listRuns(db, conn, contact.id).reverse();
    const pending = listJobs(db, conn, { status: 'pending' }).filter((j) => j.contact_id === contact.id);
    const tags = listContactTags(db, conn, contact.id);
    const allTags = listTagNames(db, conn);
    const state = getChatState(db, conn, contact.id);
    const paused = state?.paused_until && state.paused_until > now.toISOString() ? state : null;
    const payments = listPayments(db, conn, contact.id);
    const chat = listInbox(db, conn, { id: contact.id }, now, { vista: 'todos', limit: 1, official }).rows[0] as InboxChat | undefined;
    const w = chat?.window;
    const received = messages.filter((m) => m.direction === 'in' && m.media_path);
    const name = contact.name?.trim() || 'Sin nombre';
    if (extra.draft === undefined && query(req, 'rapida')) {
      const draft = quickOptions(ctx, conn, contact).find((q) => q.key === query(req, 'rapida'))?.text;
      if (draft) extra = { ...extra, draft };
    }
    // Sin un flujo en curso se puede iniciar uno a mano: a la vista si nunca tuvo, en los detalles si ya tuvo.
    const flows = runs[0] && isActiveStatus(runs[0].status) ? [] : w && !w.open ? [] : ctx.opts.live.startableFlows(conn);
    const startFlow = (label: string) => flows.length === 0 ? '' : html`<form method="post" action="${base}/flujo" class="iniciar-flujo"
        hx-confirm="¿Iniciar el flujo con ${name}? El bot empieza a escribirle de inmediato${paused ? ' y se reactiva en este chat' : ''}.">${hidden}
        ${label ? html`<span>${label}</span>` : ''}
        ${flows.length === 1
          ? html`<input type="hidden" name="flujo" value="${flows[0]}"><button>Iniciar «${humanize(flows[0]!)}»</button>`
          : html`<select name="flujo" required aria-label="Flujo"><option value="">Elige un flujo…</option>${flows.map(
              (f) => html`<option value="${f}">${humanize(f)}</option>`)}</select><button>Iniciar flujo</button>`}</form>`;
    const side = (action: string) => html`method="post" action="${base}/${action}"`;

    return ctx.render(req, reply, {
      title: contact.name?.trim() || formatPhone(contact.phone),
      current: { id: conn, section: 'chats' },
      body: html`<div class="bandeja con-chat">${inbox(req, conn, v, contact.id)}
        <section class="conversacion" aria-label="Conversación">
          <header class="chat-cabecera">
            <a class="boton-icono volver" href="/c/${conn}/chats${links}" aria-label="Volver a los chats">${icon('volver')}</a>
            ${avatar(contact.name, String(contact.id), 'mediano')}
            <div class="chat-quien"><h1>${name}</h1>
              <span class="sutil">${formatPhone(contact.phone)}<span id="chat-estado">${runs[0]
                ? html` · ${RUN_STATUS[runs[0].status] ?? runs[0].status}` : ''} · ${paused
                ? html`<strong class="tono-alerta">bot pausado</strong>` : html`<strong class="tono-ok">bot activo</strong>`}</span></span></div>
            <div class="chat-acciones" id="chat-acciones">
              ${paused
                ? html`<form method="post" action="${base}/reanudar">${hidden}<button>Reactivar el bot</button></form>`
                : html`<form method="post" action="${base}/pausar">${hidden}<input type="hidden" name="minutos" value="${c.pause_default_min}">
                    <button title="Pausa el bot ${durationLabel(c.pause_default_min)} en este chat">Atender yo</button></form>`}
              <a class="boton ver-detalles" href="#panel-contacto">${icon('info')}<span class="oculto">Detalles de la clienta</span></a>
            </div>
          </header>
          <div id="chat-ventana">${w?.open
            ? html`<p class="ventana ${w.soon ? 'pronto' : ''}">Puedes escribirle libremente hasta el ${fmtDateTime(w.closesAt, tz)}. <span>Después, solo con plantilla.</span></p>`
            : ''}</div>
          <div class="desplazable"><div id="hilo">${conversation(ctx, { conn, contact, messages, payments, now, timeZone: tz, hidden, links })}</div></div>
          <div id="chat-pendiente">${chat?.waiting
            ? html`<form method="post" action="${base}/listo" class="pendiente">${hidden}<span>Te está esperando.</span>
                <button class="enlace">No requiere respuesta</button></form>`
            : ''}</div>
          <div id="chat-flujo">${runs.length === 0 ? startFlow('No va en ningún flujo.') : ''}</div>
          ${composer(conn, contact, {
            hidden, links, pauseLabel: paused ? null : durationLabel(c.pause_default_min), cutsSequence: runs[0]?.status === 'running',
            resend: sentDocuments(messages).length,
          }, extra)}
        </section>
        <aside id="panel-contacto" class="lateral" aria-label="Detalles de la clienta">
          <a class="boton-icono cerrar-detalles" href="#hilo">${icon('cerrar')} Cerrar</a>
          <section id="lado-flujo">
            <h2>Flujo</h2>
            ${runs.length === 0
              ? html`<p class="sutil">No ha iniciado ningún flujo.</p>`
              : html`<ul class="historial">${runs.map(
                  (r) => html`<li><strong>${RUN_STATUS[r.status] ?? r.status}</strong>
                    ${r.current_step ? html` · ${humanize(r.current_step)}` : ''}
                    <span class="sutil">versión ${r.flow_version} · desde ${fmtShort(r.started_at, now, tz)}${r.ended_at ? ` · terminó ${fmtShort(r.ended_at, now, tz)}` : ''}${r.end_reason ? ` (${END_REASON[r.end_reason] ?? r.end_reason})` : ''}</span></li>`,
                )}</ul>`}
            ${pending.length
              ? html`<h3>Próximos envíos del bot</h3><ul class="historial">${pending.map(
                  (j) => html`<li>${humanize(JOB_KIND[j.kind] ?? j.kind)}${j.step_id ? ` · ${humanize(j.step_id)}` : ''}
                    <span class="sutil">${fmtShort(j.run_at, now, tz)}</span>
                    ${CANCELABLE.has(j.kind)
                      ? html`<form ${side('envios/cancelar')}>${hidden}<input type="hidden" name="envio" value="${j.id}">
                          <button class="enlace">Cancelar este envío</button></form>`
                      : ''}</li>`,
                )}</ul>`
              : ''}
            ${runs.length > 0 ? startFlow('') : ''}
          </section>
          <section>
            <h2>Bot en este chat</h2>
            ${paused
              ? html`<p>⏸ Pausado hasta ${fmtDateTime(paused.paused_until, tz)}
                  ${paused.paused_by ? html`<span class="sutil">(${paused.paused_by})</span>` : ''}</p>`
              : html`<p class="sutil">Pausarlo detiene el flujo, los seguimientos y la IA en este chat. La clienta no recibe ningún aviso.</p>
                <form method="post" action="${base}/pausar" class="en-linea">
                  ${hidden}
                  <select name="minutos" aria-label="Duración de la pausa">
                    ${pauseOptions(c.pause_default_min).map((o) => html`<option value="${o.min}">${o.label}</option>`)}
                  </select>
                  <button>Pausar</button></form>`}
          </section>
          <section>
            <h2>Etiquetas</h2>
            <ul class="etiquetas-editables">
              ${tags.length === 0 ? html`<li class="sutil">Sin etiquetas</li>` : ''}
              ${tags.map(
                (t) => html`<li><span class="etiqueta">${t}</span>
                  <form ${side('etiquetas/quitar')}>
                    ${hidden}<input type="hidden" name="etiqueta" value="${t}">
                    <button class="enlace" aria-label="Quitar ${t}">quitar</button></form></li>`,
              )}
            </ul>
            <form ${side('etiquetas')} class="en-linea">
              ${hidden}
              <input name="etiqueta" list="etiquetas-existentes" maxlength="${MAX_TAG}" required placeholder="Nueva etiqueta" aria-label="Agregar etiqueta">
              <datalist id="etiquetas-existentes">${allTags.map((t) => html`<option value="${t}"></option>`)}</datalist>
              <button>Agregar</button>
            </form>
          </section>
          <section>
            <h2>Nota privada</h2>
            <form ${side('nota')}>${hidden}
              <textarea name="nota" rows="3" maxlength="${MAX_NOTE}" aria-label="Nota privada" placeholder="Solo se ve en el panel">${state?.note ?? ''}</textarea>
              <button>Guardar nota</button></form>
          </section>
          ${payments.length || received.length
            ? html`<section><h2>Archivos y comprobantes</h2><ul class="historial">
                ${payments.map(
                  (p) => html`<li>Comprobante ${PAYMENT_STATUS[p.status] ?? p.status}${p.amount ? ` · $${p.amount.toLocaleString('es-CL')}` : ''}
                    <span class="sutil">${fmtShort(p.created_at, now, tz)}${p.reason ? ` · ${p.reason}` : ''}</span></li>`,
                )}
                ${received.slice(-10).map(
                  (m) => html`<li><a href="${base}/archivo/${m.id}" target="_blank" rel="noopener" hx-boost="false">${m.file_name ?? FILE_LABEL[m.type] ?? 'Archivo'}</a>
                    <span class="sutil">${fmtShort(m.wa_timestamp, now, tz)}</span></li>`,
                )}</ul></section>`
            : ''}
        </aside>
      </div>`,
    });
  };

  app.get('/c/:conn/chats/:contact', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    return chatPage(req, reply, found);
  });

  /** Imagen, PDF, audio o video de un mensaje de este chat. */
  app.get('/c/:conn/chats/:contact/archivo/:id', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const m = getMessage(db, found.conn, found.contact.id, Number((req.params as { id: string }).id) || 0);
    const file = m ? chatFile(ctx.opts.live.setup(found.conn), m) : null;
    if (!m || !file) return errorPage(ctx, req, reply, 404, 'Ese archivo ya no está guardado.');
    const data = readFileSync(file);
    const type = mediaType(file, data);
    const inline = /^(image|audio|video)\//.test(type);
    if (!inline) {
      const name = m.file_name ?? m.body ?? path.basename(file);
      reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name.replace(/[\r\n/\\]/g, ' ').slice(0, 120))}`);
    }
    reply.type(type).header('accept-ranges', 'bytes');
    // El iPhone pide los audios y videos por partes.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (!range || (!range[1] && !range[2])) return reply.send(data);
    const start = range[1] ? Number(range[1]) : Math.max(0, data.length - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
    if (start > end || start >= data.length) return reply.code(416).header('content-range', `bytes */${data.length}`).send();
    return reply.code(206).header('content-range', `bytes ${start}-${end}/${data.length}`).send(data.subarray(start, end + 1));
  });

  /** Vuelve al chat conservando la vista y los filtros de la bandeja. */
  const back = (req: FastifyRequest, conn: string, contact: ContactRow, aviso: string) => {
    const links = viewOf(req, conn).query().slice(1);
    return `/c/${conn}/chats/${contact.id}?aviso=${aviso}${links ? `&${links}` : ''}`;
  };

  /** Tras responder: pausa el bot si quedó marcado (sin acortar una pausa que ya había). Devuelve true si lo pausó. */
  const pauseAfterReply = (req: FastifyRequest, conn: string, contact: ContactRow): boolean => {
    const now = ctx.now();
    if (field(req.body, 'pausar') !== '1' || isPaused(db, conn, contact.id, now)) return false;
    const minutes = getConnection(db, conn)!.pause_default_min;
    const until = new Date(now.getTime() + scaleDelay(minutes * 60_000, ctx.opts.live.timeScale ?? 1));
    setPause(db, conn, contact.id, until, `panel: ${req.user!.username}`, now);
    return true;
  };

  /** Guarda lo que se va a enviar en data/media/<número>/enviados/ (el chat lo sigue mostrando después). */
  const saveOutgoing = async (conn: string, upload: Upload, caption: string): Promise<{ media?: OutgoingMedia; problem?: string }> => {
    const dir = ctx.opts.live.setup(conn)?.receivedDir;
    if (!dir) return { problem: 'Este número no tiene carpeta de archivos: revisa su configuración.' };
    const { filename, data } = upload;
    const type = mediaType('', data);
    let ext: string;
    let bytes = data;
    if (type === 'image/jpeg' || type === 'image/png') {
      if (official(conn) && data.length > MAX_IMAGE_BYTES) return { problem: 'La imagen pesa más de 5 MB: WhatsApp no la acepta. Envía una más liviana.' };
      ext = type === 'image/png' ? 'png' : 'jpg';
    } else if (isPdf(data)) {
      ext = 'pdf';
    } else {
      const voice = isOggOpus(data) ? { data } : await toVoiceNote(filename, data);
      if (!voice.data) return { problem: 'Solo se pueden enviar imágenes (JPG o PNG), PDF y notas de voz, y el archivo tiene que abrirse bien.' };
      bytes = voice.data;
      ext = 'ogg';
    }
    const folder = path.join(path.dirname(dir), 'enviados');
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${randomUUID()}.${ext}`);
    writeFileSync(file, bytes);
    if (ext === 'ogg') return { media: { kind: 'voice', path: file } };
    if (ext === 'pdf') return { media: { kind: 'document', path: file, fileName: path.basename(filename).slice(0, 120) || 'documento.pdf' } };
    return { media: { kind: 'image', path: file, ...(caption ? { caption } : {}) } };
  };

  /** Responder desde el panel: texto, archivo o nota de voz; o plantilla de Meta si pasaron 24 h (API oficial). */
  const respond = async (req: FastifyRequest, reply: FastifyReply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    let msg: ManualMessage;
    let saved: string | null = null;
    const extra: ChatExtra = {};
    const fail = (code: number, error: string) => {
      reply.code(code);
      return chatPage(req, reply, found, { ...extra, error });
    };
    if (field(req.body, 'tipo') === 'plantilla') {
      const parsed = TemplateSchema.safeParse({
        name: field(req.body, 'plantilla').trim(),
        language: field(req.body, 'idioma').trim() || 'es',
        params: field(req.body, 'valores').split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
      });
      if (!parsed.success) {
        return fail(400, 'Revisa la plantilla: el nombre lleva solo minúsculas, números y _ (como en el Administrador de WhatsApp) y el idioma se escribe como es, es_CL o es_MX.');
      }
      msg = { kind: 'template', template: parsed.data };
      extra.template = parsed.data;
    } else {
      const text = field(req.body, 'texto').replace(/\r\n/g, '\n').trim();
      extra.draft = text;
      const upload = uploadsOf(req).archivo;
      if (text.length > MAX_MANUAL_TEXT) return fail(400, `El mensaje es muy largo (máximo ${MAX_MANUAL_TEXT} caracteres).`);
      if (upload?.data.length) {
        // WhatsApp acepta hasta 1024 caracteres junto a una imagen; lo demás va como mensaje aparte.
        const asCaption = text.length <= 1024;
        const { media, problem } = await saveOutgoing(conn, upload, asCaption ? text : '');
        if (!media) return fail(400, problem!);
        saved = media.path;
        msg = { kind: 'files', media: [media], ...(text && !(media.kind === 'image' && asCaption) ? { text } : {}) };
      } else if (text) msg = { kind: 'text', text };
      else return fail(400, 'Escribe un mensaje.');
    }
    const result = await ctx.opts.live.sendManual(conn, contact.id, msg);
    if (!result.ok) {
      if (saved && !result.sent) rmSync(saved, { force: true });
      return fail(422, result.sent ? `${result.reason} (el archivo sí se envió; falta el texto)` : `${result.reason}${saved ? ' (vuelve a adjuntar el archivo)' : ''}`);
    }
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'responder_chat',
      detail: {
        contacto: contact.id,
        tipo: msg.kind === 'text' ? 'texto' : msg.kind === 'files' ? msg.media[0]!.kind : 'plantilla',
        ...(msg.kind === 'template' ? { plantilla: msg.template.name } : {}),
      },
      at: ctx.now(),
    });
    const paused = pauseAfterReply(req, conn, contact);
    return reply.redirect(`${back(req, conn, contact, paused ? 'respuesta_enviada_pausa' : 'respuesta_enviada')}#responder`, 303);
  };
  // Solo esta ruta de «Chats» acepta archivos.
  void app.register(async (scope) => {
    await acceptUploads(scope, ctx);
    scope.post('/c/:conn/chats/:contact/responder', respond);
  });

  /** Reenvía los PDF que la clienta ya recibió en este chat (los libros). */
  app.post('/c/:conn/chats/:contact/reenviar', async (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const setup = ctx.opts.live.setup(conn);
    const media = sentDocuments(listMessages(db, conn, contact.id)).flatMap((m): OutgoingMedia[] => {
      const file = chatFile(setup, m);
      return file ? [{ kind: 'document', path: file, fileName: m.body ?? path.basename(file) }] : [];
    });
    const result = media.length
      ? await ctx.opts.live.sendManual(conn, contact.id, { kind: 'files', media })
      : ({ ok: false, reason: 'Los PDF de este chat ya no están guardados.' } as const);
    if (!result.ok) {
      reply.code(422);
      const partial = 'sent' in result && result.sent ? ` (se enviaron ${result.sent} de ${media.length})` : '';
      return chatPage(req, reply, found, { error: `${result.reason}${partial}` });
    }
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'reenviar_archivos', detail: { contacto: contact.id, archivos: media.length }, at: ctx.now() });
    return reply.redirect(`${back(req, conn, contact, 'respuesta_enviada')}#responder`, 303);
  });

  /** «Es válido»: aprueba a mano la imagen o PDF que mandó la clienta. */
  app.post('/c/:conn/chats/:contact/comprobante', async (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const m = getMessage(db, conn, contact.id, Number(field(req.body, 'mensaje')) || 0);
    if (!m || m.direction !== 'in' || (m.type !== 'image' && m.type !== 'document')) return errorPage(ctx, req, reply, 404, 'Ese comprobante no existe.');
    const raw = field(req.body, 'monto').replace(/[$.\s]/g, '');
    const amount = raw ? Number(raw) : null;
    if (amount !== null && (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000)) {
      reply.code(400);
      return chatPage(req, reply, found, { error: 'Escribe el monto en pesos, solo números (por ejemplo, 5000).' });
    }
    const result = await ctx.opts.live.approveReceipt(conn, contact.id, m.wa_message_id, amount, req.user!.username);
    if (!result.ok) {
      reply.code(422);
      return chatPage(req, reply, found, { error: result.reason });
    }
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'aprobar_comprobante', detail: { contacto: contact.id, mensaje: m.id, monto: amount }, at: ctx.now() });
    return reply.redirect(back(req, conn, contact, result.sequence ? 'aporte_aprobado' : 'aporte_registrado'), 303);
  });

  app.post('/c/:conn/chats/:contact/flujo', async (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const flow = field(req.body, 'flujo');
    const result = await ctx.opts.live.startFlow(conn, contact.id, flow, req.user!.username);
    if (!result.ok) {
      reply.code(422);
      return chatPage(req, reply, found, { error: result.reason });
    }
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'iniciar_flujo', detail: { contacto: contact.id, flujo: flow }, at: ctx.now() });
    return reply.redirect(back(req, conn, contact, 'flujo_iniciado'), 303);
  });

  app.post('/c/:conn/chats/:contact/listo', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    markChatHandled(db, found.conn, found.contact.id, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: found.conn, action: 'sin_pendiente', detail: { contacto: found.contact.id }, at: ctx.now() });
    return reply.redirect(back(req, found.conn, found.contact, 'sin_pendiente'), 303);
  });

  app.post('/c/:conn/chats/:contact/nota', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    setChatNote(db, found.conn, found.contact.id, field(req.body, 'nota').replace(/\r\n/g, '\n').slice(0, MAX_NOTE), ctx.now());
    return reply.redirect(back(req, found.conn, found.contact, 'nota_guardada'), 303);
  });

  app.post('/c/:conn/chats/:contact/envios/cancelar', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const now = ctx.now();
    const job = getJob(db, conn, Number(field(req.body, 'envio')) || 0);
    const done = job && job.contact_id === contact.id && CANCELABLE.has(job.kind) && cancelJob(db, conn, job.id, now);
    if (done) {
      logFlowEvent(db, { connectionId: conn, contactId: contact.id, runId: job.flow_run_id, stepId: job.step_id, event: 'job_cancelled_panel', detail: { kind: job.kind }, at: now });
      logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'cancelar_envio', detail: { contacto: contact.id, tipo: job.kind }, at: now });
    }
    return reply.redirect(back(req, conn, contact, done ? 'envio_cancelado' : 'envio_no_cancelado'), 303);
  });

  app.post('/c/:conn/chats/:contact/rapidas', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const title = field(req.body, 'titulo').trim().replace(/\s+/g, ' ').slice(0, 40);
    const text = field(req.body, 'texto').replace(/\r\n/g, '\n').trim();
    if (!title || !text || text.length > MAX_MANUAL_TEXT) return errorPage(ctx, req, reply, 400, 'La respuesta rápida necesita un nombre y un texto.');
    saveQuickReply(db, found.conn, title, text, ctx.now());
    return reply.redirect(`${back(req, found.conn, found.contact, 'rapida_guardada')}#responder`, 303);
  });

  app.post('/c/:conn/chats/:contact/rapidas/borrar', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    deleteQuickReply(db, found.conn, Number(field(req.body, 'id')) || 0);
    return reply.redirect(`${back(req, found.conn, found.contact, 'rapida_borrada')}#responder`, 303);
  });

  app.post('/c/:conn/chats/:contact/pausar', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const now = ctx.now();
    const c = getConnection(db, conn)!;
    const allowed = pauseOptions(c.pause_default_min).map((o) => o.min);
    const min = Number(field(req.body, 'minutos'));
    const minutes = allowed.includes(min) ? min : c.pause_default_min;
    const until = new Date(now.getTime() + scaleDelay(minutes * 60_000, ctx.opts.live.timeScale ?? 1));
    setPause(db, conn, contact.id, until, `panel: ${req.user!.username}`, now);
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'pausar', detail: { contacto: contact.id, minutos: minutes }, at: now });
    return reply.redirect(back(req, conn, contact, 'pausado'), 303);
  });

  app.post('/c/:conn/chats/:contact/reanudar', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    clearPause(db, conn, contact.id, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'reanudar', detail: { contacto: contact.id }, at: ctx.now() });
    return reply.redirect(back(req, conn, contact, 'reanudado'), 303);
  });

  app.post('/c/:conn/chats/:contact/etiquetas', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const tag = field(req.body, 'etiqueta').trim().replace(/\s+/g, ' ').slice(0, MAX_TAG);
    if (!tag || tag.includes('|')) return errorPage(ctx, req, reply, 400, 'Escribe una etiqueta (sin el signo «|»).');
    addTag(db, conn, contact.id, tag, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'etiquetar', detail: { contacto: contact.id, etiqueta: tag }, at: ctx.now() });
    return reply.redirect(back(req, conn, contact, 'etiqueta'), 303);
  });

  app.post('/c/:conn/chats/:contact/etiquetas/quitar', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const tag = field(req.body, 'etiqueta');
    if (removeTag(db, conn, contact.id, tag)) {
      logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'quitar_etiqueta', detail: { contacto: contact.id, etiqueta: tag }, at: ctx.now() });
    }
    return reply.redirect(back(req, conn, contact, 'etiqueta_quitada'), 303);
  });

  app.get('/c/:conn/exportar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return exportChats(ctx, req, reply, scopeFor(ctx, req, conn), readFilters(sourceOf(req)));
  });
}

/** Cómo se nombra un archivo recibido sin nombre propio. */
const FILE_LABEL: Record<string, string> = { image: 'Imagen', audio: 'Nota de voz', video: 'Video', document: 'Documento', sticker: 'Sticker' };

/** PDF distintos que ya se le enviaron en el chat, en orden. */
function sentDocuments(messages: MessageRow[]): MessageRow[] {
  const byPath = new Map<string, MessageRow>();
  for (const m of messages) if (m.direction === 'out' && m.type === 'document' && m.media_path && !byPath.has(m.media_path)) byPath.set(m.media_path, m);
  return [...byPath.values()];
}
