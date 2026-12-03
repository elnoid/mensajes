import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { localDayAt, localParts } from '../../core/time.js';
import { aiCostSince } from '../../db/repos/ai-calls.js';
import { getConnection } from '../../db/repos/connections.js';
import { userConnectionIds } from '../../db/repos/panel-users.js';
import { BoardDescriber } from '../board.js';
import { chatCard } from '../cards.js';
import { columnChart } from '../charts.js';
import { type PanelContext, query } from '../context.js';
import { dayKey, fmtDay, fmtShort, html, raw } from '../html.js';
import { connectionMark, statusBadge } from '../layout.js';
import { activityByDay, connectionSummary, listBoard } from '../queries.js';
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
  return html`<div id="estado" class="tarjeta estado-conexion ${status === 'open' ? 'conectada' : 'desconectada'}" hx-get="/c/${conn}/estado" hx-trigger="every 3s"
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
      body: html`<div class="encabezado"><h1>Conexiones</h1></div>
        ${ids.length === 0
          ? html`<p class="tarjeta vacio">Todavía no tienes conexiones asignadas. Pídele a la dueña del panel que te dé acceso.</p>`
          : html`<div class="grilla">
              ${ids.map((id) => {
                const c = getConnection(db, id)!;
                const s = connectionSummary(db, id, now, localDayAt(now, 0, 0, 0, c.timezone));
                const { counts } = listBoard(db, id, {}, now, { perLane: 0 });
                return html`<a class="tarjeta conexion" href="/c/${id}">
                  <span class="conexion-cabeza">${connectionMark({ id, name: c.name }, 'grande')}
                    <span><strong>${c.name}</strong>${statusBadge(ctx.connectionStatus(id))}</span></span>
                  <span class="conexion-datos">
                    <span><strong>${s.chatsToday}</strong> chats hoy</span>
                    <span><strong>${s.activeRuns}</strong> en el flujo</span>
                    <span><strong>${s.paid7d}</strong> ${s.paid7d === 1 ? 'aporte' : 'aportes'} en 7 días</span>
                  </span>
                  ${counts.atencion
                    ? html`<span class="etiqueta etiqueta-alerta">${counts.atencion} ${counts.atencion === 1 ? 'necesita' : 'necesitan'} atención</span>`
                    : ''}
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
    const tz = c.timezone;
    const dias = query(req, 'dias') === '30' ? 30 : 7;

    // Días locales del período (el último es hoy) y el período anterior, para comparar.
    const dayList = Array.from({ length: dias }, (_, i) => localDayAt(now, i - dias + 1, 0, 0, tz));
    const from = dayList[0]!;
    const to = localDayAt(now, 1, 0, 0, tz);
    const prevFrom = localDayAt(now, -2 * dias + 1, 0, 0, tz);
    const dayOf = (iso: string) => dayKey(iso, tz);
    const cur = activityByDay(db, conn, dayList.map((d) => dayKey(d, tz)), from, to, dayOf);
    const prev = activityByDay(db, conn, [], prevFrom, from, dayOf).totals;

    const s = connectionSummary(db, conn, now, localDayAt(now, 0, 0, 0, tz));
    const { rows, counts } = listBoard(db, conn, {}, now, { carril: 'atencion', perLane: 3 });
    const describer = new BoardDescriber(db, conn, now, tz);
    const ai30 = aiCostSince(db, conn, new Date(now.getTime() - 30 * 86_400_000));

    const money = (n: number) => `$${n.toLocaleString('es-CL')}`;
    const plural = (n: number, one: string, many: string) => `${n.toLocaleString('es-CL')} ${n === 1 ? one : many}`;
    const delta = (a: number, b: number, fmt: (n: number) => string = String) => {
      const d = a - b;
      if (d === 0) return html`<small>igual que los ${dias} días anteriores</small>`;
      return html`<small><span aria-hidden="true">${d > 0 ? '▲' : '▼'}</span> ${d > 0 ? '+' : '−'}${fmt(Math.abs(d))} vs. los ${dias} días anteriores</small>`;
    };
    const conversion = cur.totals.started > 0 ? Math.round((cur.totals.paid / cur.totals.started) * 100) : null;
    const prevConversion = prev.started > 0 ? Math.round((prev.paid / prev.started) * 100) : null;

    const shortFmt = new Intl.DateTimeFormat('es-CL', { weekday: 'short', day: 'numeric', timeZone: tz });
    const label = (d: Date, i: number) => {
      if (dias === 7) return shortFmt.format(d).replace(/\./g, '').replace(',', '');
      return i % 5 === (dias - 1) % 5 ? String(localParts(d, tz).day) : '';
    };
    const nowItem = (n: number, text: string, href: string, alerta = false) =>
      html`<li><a href="${href}" class="${alerta && n > 0 ? 'alerta' : ''}"><strong>${n}</strong><span>${text}</span></a></li>`;

    return ctx.render(req, reply, {
      title: c.name,
      current: { id: conn, section: 'resumen' },
      body: html`<div class="encabezado"><h1>Resumen</h1>
          <nav class="segmentos" aria-label="Período">
            <a href="/c/${conn}" class="${dias === 7 ? 'activa' : ''}" ${dias === 7 ? html`aria-current="page"` : ''}>7 días</a>
            <a href="/c/${conn}?dias=30" class="${dias === 30 ? 'activa' : ''}" ${dias === 30 ? html`aria-current="page"` : ''}>30 días</a>
          </nav></div>
        <div class="resumen">
          <div class="resumen-principal">
            <div class="kpis">
              <div class="kpi"><span>Clientas que escribieron</span><strong>${cur.totals.chats}</strong>${delta(cur.totals.chats, prev.chats)}</div>
              <div class="kpi"><span>Entraron al flujo</span><strong>${cur.totals.started}</strong>${delta(cur.totals.started, prev.started)}</div>
              <div class="kpi"><span>Aportes confirmados</span><strong>${cur.totals.paid}</strong>
                <small>${money(cur.totals.amount)} en total</small></div>
              <div class="kpi"><span>Aportaron</span><strong>${conversion === null ? '—' : `${conversion} %`}</strong>
                ${conversion !== null && prevConversion !== null
                  ? delta(conversion, prevConversion, (n) => `${n} pts`)
                  : html`<small>de las que entraron al flujo</small>`}</div>
            </div>
            <section class="tarjeta grafico-tarjeta">
              ${columnChart({
                id: 'chats',
                title: 'Clientas que escribieron, por día',
                total: plural(cur.totals.chats, 'clienta', 'clientas'),
                valueLabel: 'Clientas',
                empty: 'Nadie escribió en este período.',
                columns: cur.points.map((p, i) => ({
                  label: label(dayList[i]!, i),
                  longLabel: fmtDay(dayList[i]!, now, tz),
                  value: p.chats,
                  detail: `${plural(p.chats, 'clienta', 'clientas')} · ${plural(p.started, 'entró', 'entraron')} al flujo`,
                })),
              })}
            </section>
            <section class="tarjeta grafico-tarjeta">
              ${columnChart({
                id: 'aportes',
                title: 'Aportes confirmados, por día',
                total: `${plural(cur.totals.paid, 'aporte', 'aportes')} · ${money(cur.totals.amount)}`,
                valueLabel: 'Aportes',
                empty: 'Todavía no hay aportes confirmados en este período.',
                columns: cur.points.map((p, i) => ({
                  label: label(dayList[i]!, i),
                  longLabel: fmtDay(dayList[i]!, now, tz),
                  value: p.paid,
                  detail: p.paid ? `${plural(p.paid, 'aporte', 'aportes')} · ${money(p.amount)}` : 'sin aportes',
                })),
              })}
            </section>
          </div>
          <aside class="resumen-lateral">
            ${await statusFragment(ctx, conn)}
            <section class="tarjeta ahora-tarjeta">
              <h2>Ahora</h2>
              <ul class="ahora">
                ${nowItem(counts.atencion, 'necesitan atención', `/c/${conn}/chats?carril=atencion`, true)}
                ${nowItem(s.activeRuns, 'en el flujo', `/c/${conn}/chats?estado=en_flujo`)}
                ${nowItem(s.waitingPayment, 'esperando aporte', `/c/${conn}/chats?estado=esperando_pago`)}
                ${nowItem(s.paused, 'con el bot pausado', `/c/${conn}/chats?estado=pausado`)}
              </ul>
            </section>
            <section class="tarjeta atencion">
              <h2>Necesitan atención</h2>
              ${rows.length === 0
                ? html`<p class="vacio">Nada pendiente por ahora.</p>`
                : html`<ul class="chats">${rows.map((r) => html`<li>${chatCard(conn, describer.describe(r), now)}</li>`)}</ul>
                    ${counts.atencion > rows.length
                      ? html`<p><a href="/c/${conn}/chats?carril=atencion">Ver las ${counts.atencion}</a></p>`
                      : ''}`}
            </section>
            <p class="sutil pie-resumen">${plural(s.pendingJobs, 'envío programado', 'envíos programados')} · IA: US$
              ${ai30.costUsd.toFixed(2)} en 30 días (${ai30.calls} llamadas)</p>
          </aside>
        </div>`,
    });
  });

  app.get('/c/:conn/estado', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return reply.type('text/html; charset=utf-8').send((await statusFragment(ctx, conn)).value);
  });
}
