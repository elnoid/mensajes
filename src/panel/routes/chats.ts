import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { scaleDelay } from '../../core/time-scale.js';
import { clearPause, getChatState, setPause } from '../../db/repos/chat-state.js';
import { getConnection } from '../../db/repos/connections.js';
import { type ContactRow, getContact } from '../../db/repos/contacts.js';
import { listJobs } from '../../db/repos/jobs.js';
import { listMessages } from '../../db/repos/messages.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { listPayments } from '../../db/repos/payments.js';
import { listRuns } from '../../db/repos/runs.js';
import { addTag, listContactTags } from '../../db/repos/tags.js';
import { formatPhone } from '../../pipeline/format.js';
import { field, type PanelContext, query } from '../context.js';
import { fmtDateTime, fmtShort, html } from '../html.js';
import { END_REASON, JOB_KIND, messagePreview, PAYMENT_STATUS, RUN_STATUS, runLabel, SENT_BY } from '../labels.js';
import { csrfField } from '../layout.js';
import { type ChatFilters, ESTADOS, type Estado, listChats, listCurrentSteps, listTagNames, removeTag } from '../queries.js';
import { errorPage } from '../server.js';
import { requireConnection } from './connections.js';
import { exportChats } from './export.js';

const PAGE = 50;
const MAX_TAG = 40;

export function readFilters(req: FastifyRequest): ChatFilters {
  const estado = query(req, 'estado');
  return {
    q: query(req, 'q').slice(0, 80),
    tag: query(req, 'etiqueta').slice(0, MAX_TAG),
    estado: estado in ESTADOS ? (estado as Estado) : 'todos',
    paso: query(req, 'paso').slice(0, 64),
  };
}

/** Querystring de los filtros (para enlaces de exportar y "ver más"). */
export function filterQuery(f: ChatFilters, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.tag) p.set('etiqueta', f.tag);
  if (f.estado && f.estado !== 'todos') p.set('estado', f.estado);
  if (f.paso) p.set('paso', f.paso);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Opciones de pausa: la de la conexión (24 h por defecto), 1 hora y 7 días. */
function pauseOptions(defaultMin: number): { min: number; label: string }[] {
  const label = (m: number) => (m % 1440 === 0 ? `${m / 1440} ${m === 1440 ? 'día' : 'días'}` : m % 60 === 0 ? `${m / 60} h` : `${m} min`);
  const opts = [{ min: defaultMin, label: `${label(defaultMin)} (normal)` }];
  for (const m of [60, 7 * 1440]) if (m !== defaultMin) opts.push({ min: m, label: label(m) });
  return opts;
}

export function chatRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  app.get('/c/:conn/chats', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const now = ctx.now();
    const f = readFilters(req);
    const offset = Math.max(0, Math.min(Number(query(req, 'desde')) || 0, 100_000));
    const { rows, total } = listChats(db, conn, f, now, { limit: PAGE, offset });
    const tags = listTagNames(db, conn);
    const steps = listCurrentSteps(db, conn);
    if (f.paso && !steps.includes(f.paso)) steps.push(f.paso);

    const list = html`<div id="lista">
      <p class="sutil">${total} ${total === 1 ? 'chat' : 'chats'}${total > PAGE ? ` · mostrando ${offset + 1}–${Math.min(offset + PAGE, total)}` : ''}
        · Exportar: <a href="/c/${conn}/exportar${filterQuery(f, { formato: 'csv' })}" hx-boost="false">CSV (Excel)</a>
        · <a href="/c/${conn}/exportar${filterQuery(f, { formato: 'json' })}" hx-boost="false">JSON</a></p>
      ${rows.length === 0
        ? html`<p class="tarjeta vacio">No hay chats con estos filtros.</p>`
        : html`<ul class="chats">
            ${rows.map((r) => {
              const paused = r.paused_until && r.paused_until > now.toISOString();
              return html`<li><a href="/c/${conn}/chats/${r.id}">
                <div class="chat-cabecera">
                  <strong>${r.name?.trim() || 'Sin nombre'}</strong>
                  <span class="sutil">${formatPhone(r.phone)}</span>
                  <time datetime="${r.last_at}">${fmtShort(r.last_at, now)}</time>
                </div>
                <p class="chat-ultimo">${r.last_direction === 'out' ? html`<span class="sutil">${SENT_BY[r.last_sent_by] ?? ''}:</span> ` : ''}${messagePreview(r.last_type, r.last_body).slice(0, 140)}</p>
                <div class="chat-etiquetas">
                  ${paused ? html`<span class="etiqueta etiqueta-pausa">bot pausado</span>` : ''}
                  ${r.run_status ? html`<span class="etiqueta etiqueta-flujo">${runLabel(r.run_status, r.run_end_reason)}${r.run_step && ['running', 'waiting_reply'].includes(r.run_status) ? ` · ${r.run_step}` : ''}</span>` : ''}
                  ${(r.tags ?? '').split('|').filter(Boolean).map((t) => html`<span class="etiqueta">${t}</span>`)}
                </div>
              </a></li>`;
            })}
          </ul>`}
      ${offset + PAGE < total ? html`<p><a class="boton" href="/c/${conn}/chats${filterQuery(f, { desde: String(offset + PAGE) })}">Ver más</a></p>` : ''}
    </div>`;

    return ctx.render(req, reply, {
      title: 'Chats',
      current: { id: conn, section: 'chats' },
      body: html`<form class="filtros" method="get" action="/c/${conn}/chats" hx-get="/c/${conn}/chats"
          hx-target="#lista" hx-select="#lista" hx-swap="outerHTML" hx-push-url="true"
          hx-trigger="input changed delay:400ms from:input[name=q], change">
        <label>Buscar <input type="search" name="q" value="${f.q}" placeholder="Nombre o teléfono"></label>
        <label>Estado <select name="estado">
          ${Object.entries(ESTADOS).map(([k, v]) => html`<option value="${k}" ${f.estado === k ? 'selected' : ''}>${v}</option>`)}
        </select></label>
        <label>Etiqueta <select name="etiqueta"><option value="">Todas</option>
          ${tags.map((t) => html`<option ${f.tag === t ? 'selected' : ''}>${t}</option>`)}
        </select></label>
        <label>Paso actual <select name="paso"><option value="">Cualquiera</option>
          ${steps.map((s) => html`<option ${f.paso === s ? 'selected' : ''}>${s}</option>`)}
        </select></label>
        <noscript><button>Filtrar</button></noscript>
      </form>
      ${list}`,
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

  app.get('/c/:conn/chats/:contact', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const now = ctx.now();
    const csrf = req.session!.csrf_token;
    const c = getConnection(db, conn)!;
    const messages = listMessages(db, conn, contact.id);
    const shown = messages.slice(-500);
    const runs = listRuns(db, conn, contact.id).reverse();
    const pending = listJobs(db, conn, { status: 'pending' }).filter((j) => j.contact_id === contact.id);
    const tags = listContactTags(db, conn, contact.id);
    const allTags = listTagNames(db, conn);
    const state = getChatState(db, conn, contact.id);
    const paused = state?.paused_until && state.paused_until > now.toISOString() ? state : null;
    const payments = listPayments(db, conn, contact.id);

    return ctx.render(req, reply, {
      title: contact.name?.trim() || formatPhone(contact.phone),
      current: { id: conn, section: 'chats' },
      body: html`<p><a href="/c/${conn}/chats">← Chats</a></p>
      <div class="columnas columnas-chat">
        <section class="tarjeta conversacion">
          <h1>${contact.name?.trim() || 'Sin nombre'} <span class="sutil">${formatPhone(contact.phone)}</span></h1>
          ${messages.length > shown.length ? html`<p class="sutil">Se muestran los últimos ${shown.length} de ${messages.length} mensajes (exporta el chat para verlos todos).</p>` : ''}
          <ol class="mensajes">
            ${shown.map(
              (m) => html`<li class="mensaje ${m.direction === 'in' ? 'entrante' : 'saliente'} por-${m.sent_by}">
                <div class="burbuja">${messagePreview(m.type, m.body)}</div>
                <div class="meta">${SENT_BY[m.sent_by] ?? m.sent_by} · ${fmtDateTime(m.wa_timestamp, c.timezone)}${m.offline ? ' · llegó con el bot apagado' : ''}</div>
              </li>`,
            )}
          </ol>
        </section>
        <aside id="panel-contacto" class="lateral">
          <section class="tarjeta">
            <h2>Bot en este chat</h2>
            ${paused
              ? html`<p class="aviso aviso-info">⏸ Pausado hasta ${fmtDateTime(paused.paused_until, c.timezone)}
                  ${paused.paused_by ? html`<span class="sutil">(${paused.paused_by})</span>` : ''}</p>
                <form method="post" action="/c/${conn}/chats/${contact.id}/reanudar" hx-post="/c/${conn}/chats/${contact.id}/reanudar"
                  hx-target="#panel-contacto" hx-select="#panel-contacto" hx-swap="outerHTML">
                  ${csrfField(csrf)}<button class="primario">Reactivar el bot</button></form>`
              : html`<p>El bot responde normalmente. Pausarlo detiene el flujo, los seguimientos y la IA en este chat
                  (la clienta no recibe ningún aviso).</p>
                <form method="post" action="/c/${conn}/chats/${contact.id}/pausar" hx-post="/c/${conn}/chats/${contact.id}/pausar"
                  hx-target="#panel-contacto" hx-select="#panel-contacto" hx-swap="outerHTML" class="en-linea">
                  ${csrfField(csrf)}
                  <select name="minutos" aria-label="Duración de la pausa">
                    ${pauseOptions(c.pause_default_min).map((o) => html`<option value="${o.min}">${o.label}</option>`)}
                  </select>
                  <button>Pausar</button></form>`}
          </section>
          <section class="tarjeta">
            <h2>Etiquetas</h2>
            <ul class="etiquetas-editables">
              ${tags.length === 0 ? html`<li class="sutil">Sin etiquetas</li>` : ''}
              ${tags.map(
                (t) => html`<li><span class="etiqueta">${t}</span>
                  <form method="post" action="/c/${conn}/chats/${contact.id}/etiquetas/quitar"
                    hx-post="/c/${conn}/chats/${contact.id}/etiquetas/quitar" hx-target="#panel-contacto"
                    hx-select="#panel-contacto" hx-swap="outerHTML">
                    ${csrfField(csrf)}<input type="hidden" name="etiqueta" value="${t}">
                    <button class="enlace" aria-label="Quitar ${t}">quitar</button></form></li>`,
              )}
            </ul>
            <form method="post" action="/c/${conn}/chats/${contact.id}/etiquetas" hx-post="/c/${conn}/chats/${contact.id}/etiquetas"
              hx-target="#panel-contacto" hx-select="#panel-contacto" hx-swap="outerHTML" class="en-linea">
              ${csrfField(csrf)}
              <input name="etiqueta" list="etiquetas-existentes" maxlength="${MAX_TAG}" required placeholder="Nueva etiqueta" aria-label="Etiqueta">
              <datalist id="etiquetas-existentes">${allTags.map((t) => html`<option value="${t}"></option>`)}</datalist>
              <button>Agregar</button>
            </form>
          </section>
          <section class="tarjeta">
            <h2>Flujo</h2>
            ${runs.length === 0
              ? html`<p class="sutil">No ha iniciado ningún flujo.</p>`
              : html`<ul class="historial">${runs.map(
                  (r) => html`<li><strong>${RUN_STATUS[r.status] ?? r.status}</strong>
                    ${r.current_step ? html` · paso <code>${r.current_step}</code>` : ''}
                    <span class="sutil">v${r.flow_version} · desde ${fmtShort(r.started_at, now)}${r.ended_at ? ` · terminó ${fmtShort(r.ended_at, now)}` : ''}${r.end_reason ? ` (${END_REASON[r.end_reason] ?? r.end_reason})` : ''}</span></li>`,
                )}</ul>`}
            ${pending.length
              ? html`<h3>Próximos envíos</h3><ul class="historial">${pending.map(
                  (j) => html`<li>${JOB_KIND[j.kind] ?? j.kind} ${j.step_id ? html`<code>${j.step_id}</code>` : ''}
                    <span class="sutil">${fmtShort(j.run_at, now)}</span></li>`,
                )}</ul>`
              : ''}
            ${payments.length
              ? html`<h3>Comprobantes</h3><ul class="historial">${payments.map(
                  (p) => html`<li>${PAYMENT_STATUS[p.status] ?? p.status}${p.amount ? ` · $${p.amount.toLocaleString('es-CL')}` : ''}
                    <span class="sutil">${fmtShort(p.created_at, now)}${p.reason ? ` · ${p.reason}` : ''}</span></li>`,
                )}</ul>`
              : ''}
          </section>
        </aside>
      </div>`,
    });
  });

  const back = (conn: string, contact: ContactRow, aviso: string) => `/c/${conn}/chats/${contact.id}?aviso=${aviso}`;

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
    return reply.redirect(back(conn, contact, 'pausado'), 303);
  });

  app.post('/c/:conn/chats/:contact/reanudar', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    clearPause(db, conn, contact.id, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'reanudar', detail: { contacto: contact.id }, at: ctx.now() });
    return reply.redirect(back(conn, contact, 'reanudado'), 303);
  });

  app.post('/c/:conn/chats/:contact/etiquetas', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const tag = field(req.body, 'etiqueta').trim().replace(/\s+/g, ' ').slice(0, MAX_TAG);
    if (!tag || tag.includes('|')) return errorPage(ctx, req, reply, 400, 'Etiqueta inválida.');
    addTag(db, conn, contact.id, tag, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'etiquetar', detail: { contacto: contact.id, etiqueta: tag }, at: ctx.now() });
    return reply.redirect(back(conn, contact, 'etiqueta'), 303);
  });

  app.post('/c/:conn/chats/:contact/etiquetas/quitar', (req, reply) => {
    const found = contactFor(req, reply);
    if (!found) return reply;
    const { conn, contact } = found;
    const tag = field(req.body, 'etiqueta');
    if (removeTag(db, conn, contact.id, tag)) {
      logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'quitar_etiqueta', detail: { contacto: contact.id, etiqueta: tag }, at: ctx.now() });
    }
    return reply.redirect(back(conn, contact, 'etiqueta_quitada'), 303);
  });

  app.get('/c/:conn/exportar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return exportChats(ctx, req, reply, conn, readFilters(req));
  });

}
