import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { localDayAt } from '../../core/time.js';
import { aiCostSince } from '../../db/repos/ai-calls.js';
import { getConnection } from '../../db/repos/connections.js';
import { userConnectionIds } from '../../db/repos/panel-users.js';
import type { PanelContext } from '../context.js';
import { fmtShort, html, raw } from '../html.js';
import { statusBadge } from '../layout.js';
import { connectionSummary, waLabelProblems } from '../queries.js';
import { errorPage } from '../server.js';

/** Un QR de WhatsApp dura ~20 s; pasado este plazo ya no sirve mostrarlo. */
const QR_MAX_AGE_MS = 60_000;

/** Devuelve la conexión permitida o responde 404. */
export function requireConnection(ctx: PanelContext, req: FastifyRequest, reply: FastifyReply): string | null {
  const conn = ctx.connectionFor(req);
  if (!conn) void errorPage(ctx, req, reply, 404, 'Esta página no existe o no tienes acceso.');
  return conn;
}

async function statusFragment(ctx: PanelContext, conn: string) {
  const status = ctx.connectionStatus(conn);
  const row = getConnection(ctx.db, conn)!;
  const qr = ctx.opts.live.qr(conn);
  const fresh = qr && ctx.now().getTime() - qr.at.getTime() < QR_MAX_AGE_MS && status !== 'open';
  const svg = fresh ? await QRCode.toString(qr.qr, { type: 'svg', margin: 2, errorCorrectionLevel: 'L' }) : null;
  const help: Record<string, string> = {
    open: 'El bot está conectado y respondiendo.',
    connecting: 'Conectando con WhatsApp…',
    reconnecting: 'Se cortó la conexión; el bot reintenta solo.',
    qr: 'Escanea el código con el teléfono: WhatsApp › Dispositivos vinculados › Vincular un dispositivo.',
    logged_out:
      'La sesión se cerró desde el teléfono. Hay que borrar la carpeta de sesión en el servidor y escanear un QR nuevo.',
    stopped: 'El bot no está corriendo para esta conexión.',
  };
  return html`<div id="estado" class="tarjeta estado-conexion" hx-get="/c/${conn}/estado" hx-trigger="every 3s"
      hx-swap="outerHTML">
    <h2>Conexión ${statusBadge(status)}</h2>
    <p>${help[status] ?? ''}</p>
    ${svg ? html`<figure class="qr">${raw(svg)}<figcaption>El código cambia cada ~20 segundos; esta página se actualiza sola.</figcaption></figure>` : ''}
    <dl class="datos">
      <dt>Número</dt><dd>${row.self_phone ? `+${row.self_phone}` : '—'}</dd>
      <dt>Última actividad</dt><dd>${fmtShort(row.last_online_at, ctx.now())}</dd>
    </dl>
  </div>`;
}

export function connectionRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  app.get('/', (req, reply) => {
    const ids = userConnectionIds(db, req.user!);
    if (ids.length === 1) return reply.redirect(`/c/${ids[0]}`, 303);
    const now = ctx.now();
    return ctx.render(req, reply, {
      title: 'Conexiones',
      body: html`<h1>Conexiones</h1>
        ${ids.length === 0
          ? html`<p class="tarjeta vacio">Todavía no tienes conexiones asignadas. Pídele a la dueña del panel que te dé acceso.</p>`
          : html`<div class="grilla">
              ${ids.map((id) => {
                const c = getConnection(db, id)!;
                const s = connectionSummary(db, id, now, localDayAt(now, 0, 0, 0, c.timezone));
                return html`<a class="tarjeta conexion" href="/c/${id}">
                  <h2>${c.name} ${statusBadge(ctx.connectionStatus(id))}</h2>
                  <p>${s.chatsToday} chats hoy · ${s.activeRuns} en el flujo · ${s.paid7d} pagos en 7 días</p>
                </a>`;
              })}
            </div>`}`,
    });
  });

  app.get('/c/:conn', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const now = ctx.now();
    const c = getConnection(db, conn)!;
    const s = connectionSummary(db, conn, now, localDayAt(now, 0, 0, 0, c.timezone));
    const ai7 = aiCostSince(db, conn, new Date(now.getTime() - 7 * 86_400_000));
    const ai30 = aiCostSince(db, conn, new Date(now.getTime() - 30 * 86_400_000));
    const labelProblems = waLabelProblems(db, conn, new Date(now.getTime() - 7 * 86_400_000));
    const stat = (n: number, label: string, href?: string) =>
      href
        ? html`<a class="dato" href="${href}"><strong>${n}</strong><span>${label}</span></a>`
        : html`<div class="dato"><strong>${n}</strong><span>${label}</span></div>`;
    return ctx.render(req, reply, {
      title: c.name,
      current: { id: conn, section: 'resumen' },
      body: html`<div class="columnas">
        ${await statusFragment(ctx, conn)}
        <section class="tarjeta">
          <h2>Hoy y esta semana</h2>
          <div class="datos-grandes">
            ${stat(s.chatsToday, 'chats hoy')}
            ${stat(s.chats7d, 'chats en 7 días')}
            ${stat(s.activeRuns, 'en el flujo', `/c/${conn}/chats?estado=en_flujo`)}
            ${stat(s.waitingPayment, 'esperando aporte', `/c/${conn}/chats?estado=esperando_pago`)}
            ${stat(s.paid7d, 'pagos en 7 días', `/c/${conn}/chats?estado=pagado`)}
            ${stat(s.paused, 'chats pausados', `/c/${conn}/chats?estado=pausado`)}
          </div>
          ${s.review > 0
            ? html`<p class="aviso aviso-error"><a href="/c/${conn}/chats?etiqueta=revisar">${s.review}
                ${s.review === 1 ? 'comprobante' : 'comprobantes'} por revisar</a></p>`
            : ''}
          ${labelProblems.some((p) => p.resultado === 'no_business')
            ? html`<p class="aviso aviso-info">El flujo pide etiquetas de WhatsApp, pero este número no usa WhatsApp Business:
                solo quedan las etiquetas del panel.</p>`
            : ''}
          ${labelProblems.filter((p) => p.resultado !== 'no_business').map((p) =>
            p.resultado === 'no_existe'
              ? html`<p class="aviso aviso-info">Crea la etiqueta «${p.etiqueta}» en WhatsApp Business: el flujo la pide y no
                  está en el teléfono (${p.veces} ${p.veces === 1 ? 'chat' : 'chats'} sin ella en 7 días).</p>`
              : html`<p class="aviso aviso-info">No se pudo poner la etiqueta «${p.etiqueta}» en WhatsApp
                  (${p.veces} ${p.veces === 1 ? 'vez' : 'veces'} en 7 días). La etiqueta del panel sí quedó.</p>`,
          )}
          <p class="sutil">IA: US$ ${ai7.costUsd.toFixed(2)} en 7 días (${ai7.calls} llamadas) · US$
            ${ai30.costUsd.toFixed(2)} en 30 días · ${s.pendingJobs} envíos programados</p>
        </section>
      </div>`,
    });
  });

  app.get('/c/:conn/estado', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return reply.type('text/html; charset=utf-8').send((await statusFragment(ctx, conn)).value);
  });
}
