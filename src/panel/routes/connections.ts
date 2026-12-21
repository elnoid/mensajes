import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { localDayAt, localParts } from '../../core/time.js';
import { aiCostSince } from '../../db/repos/ai-calls.js';
import { type ConnectionRow, getConnection } from '../../db/repos/connections.js';
import { countOwnedConnections, isAdmin, listPanelUsers, userConnectionIds } from '../../db/repos/panel-users.js';
import { BoardDescriber } from '../board.js';
import { avatar, chatCard } from '../cards.js';
import { columnChart } from '../charts.js';
import { type PanelContext, query } from '../context.js';
import { dayKey, fmtDay, fmtShort, type Html, html, raw } from '../html.js';
import { icon } from '../icons.js';
import { connectionMark, csrfField, statusBadge } from '../layout.js';
import { usageText } from './accounts.js';
import { activityByDay, connectionSummary, listBoard } from '../queries.js';
import { scopeFor, scopeSelector, withScope } from '../scope.js';
import { errorPage } from '../server.js';
import { cloudInfo } from '../../whatsapp/cloud/credentials.js';
import { countUnreadNotices, listUnreadNotices, markNoticesRead } from '../../db/repos/panel-notices.js';

/** Un QR de WhatsApp dura ~20 s; pasado este plazo ya no sirve mostrarlo. */
const QR_MAX_AGE_MS = 60_000;

/** Devuelve la conexión permitida o responde 404. */
export function requireConnection(ctx: PanelContext, req: FastifyRequest, reply: FastifyReply): string | null {
  const conn = ctx.connectionFor(req);
  if (!conn) void errorPage(ctx, req, reply, 404, 'Esta página no existe o no tienes acceso.');
  return conn;
}

async function statusFragment(ctx: PanelContext, req: FastifyRequest, conn: string) {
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
    logged_out: 'La sesión se cerró desde el teléfono. Pulsa «Vincular de nuevo» para escanear un código nuevo.',
    stopped: row.self_phone
      ? 'El bot está apagado para este número. Pulsa «Conectar» para encenderlo.'
      : 'Este número todavía no está vinculado. Pulsa «Conectar» para mostrar el código QR.',
  };
  const cloud = cloudInfo(ctx.opts.dataDir ?? 'data', conn);
  if (cloud.cloud) {
    help.open = 'Conectado por la API oficial de WhatsApp (sin QR). El bot está respondiendo.';
    help.connecting = 'Revisando el número con Meta…';
    help.reconnecting = 'No se pudo hablar con Meta; el bot reintenta solo.';
    help.logged_out = 'Meta rechazó el token (venció o se revocó). Pon uno nuevo en «Datos de la API oficial».';
    help.stopped = 'El bot está apagado para este número. Pulsa «Conectar» para encenderlo por la API oficial.';
  }
  const webhook = ctx.opts.metaWebhook;
  const csrf = csrfField(req.session?.csrf_token);
  const action =
    status === 'stopped' || status === 'logged_out'
      ? html`<form method="post" action="/c/${conn}/conectar" class="estado-accion">${csrf}
          <button class="primario">${status === 'logged_out' && !cloud.cloud ? 'Vincular de nuevo' : 'Conectar'}</button></form>`
      : status === 'qr' && ctx.opts.demo
        ? html`<form method="post" action="/c/${conn}/simular-escaneo" class="estado-accion">${csrf}
            <button class="primario">Simular escaneo</button><small>Solo en la demostración.</small></form>`
        : '';
  return html`<div id="estado" class="tarjeta estado-conexion ${status === 'open' ? 'conectada' : 'desconectada'}" hx-get="/c/${conn}/estado" hx-trigger="every 3s"
      hx-swap="outerHTML">
    <h2>Conexión ${statusBadge(status)}</h2>
    <p>${help[status] ?? ''}</p>
    ${svg ? html`<figure class="qr">${raw(svg)}<figcaption>El código cambia cada ~20 segundos; esta página se actualiza sola.</figcaption></figure>` : ''}
    ${cloud.cloud && cloud.problem ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${cloud.problem}</p>` : ''}
    ${cloud.cloud && webhook && !webhook.app.appSecret()
      ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}Falta el App Secret de Meta: los mensajes de las clientas no
          llegan. ${req.user && isAdmin(req.user) ? html`Ponlo en <a href="/meta">Conexión con Meta</a>.` : 'Avísale a la administradora.'}</p>`
      : ''}
    ${action}
    <dl class="datos">
      <dt>Conexión</dt><dd>${cloud.cloud ? 'API oficial de WhatsApp' : 'QR (dispositivo vinculado)'}</dd>
      <dt>Número</dt><dd>${row.self_phone ? `+${row.self_phone}` : '—'}</dd>
      <dt>Última actividad</dt><dd>${fmtShort(row.last_online_at, ctx.now())}</dd>
    </dl>
  </div>`;
}

/** Enlaces de «Ajustes del número» según cómo está conectado. */
function numberLinks(ctx: PanelContext, conn: string): Html {
  const cloud = cloudInfo(ctx.opts.dataDir ?? 'data', conn).cloud;
  const api = ctx.opts.cloudVerifier;
  if (cloud) {
    return html`${api ? html`<li><a href="/c/${conn}/api-oficial">Datos de la API oficial</a><small>Cambia el token o el número de Meta.</small></li>` : ''}
      <li><a href="/c/${conn}/desvincular">Desconectar de la API</a><small>Borra el token; los datos quedan.</small></li>`;
  }
  return html`<li><a href="/c/${conn}/desvincular">Desvincular WhatsApp</a><small>Cierra la sesión; los datos quedan.</small></li>
    ${api ? html`<li><a href="/c/${conn}/api-oficial">Pasar a la API oficial</a><small>Sin QR ni riesgo de bloqueo por bot.</small></li>` : ''}`;
}

export function connectionRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  app.get('/', (req, reply) => {
    const user = req.user!;
    const admin = isAdmin(user);
    const ids = userConnectionIds(db, user);
    const now = ctx.now();
    const conns = ids.map((id) => getConnection(db, id)!);

    const card = (c: ConnectionRow) => {
      const s = connectionSummary(db, c.id, now, localDayAt(now, 0, 0, 0, c.timezone));
      const { counts } = listBoard(db, c.id, {}, now, { perLane: 0 });
      return html`<a class="tarjeta conexion" href="/c/${c.id}">
        <span class="conexion-cabeza">${connectionMark(c, 'grande')}
          <span><strong>${c.name}</strong>${statusBadge(ctx.connectionStatus(c.id))}</span></span>
        <span class="conexion-datos">
          <span><strong>${s.startedToday}</strong> ${s.startedToday === 1 ? 'persona escribió' : 'personas escribieron'} hoy</span>
          <span><strong>${s.activeRuns}</strong> en el flujo</span>
          <span><strong>${s.paid7d}</strong> ${s.paid7d === 1 ? 'aporte' : 'aportes'} en 7 días</span>
        </span>
        ${counts.atencion
          ? html`<span class="etiqueta etiqueta-alerta">${counts.atencion} ${counts.atencion === 1 ? 'necesita' : 'necesitan'} atención</span>`
          : ''}
      </a>`;
    };
    const owned = countOwnedConnections(db, user.id);
    const addCard =
      owned < user.max_connections
        ? html`<a class="tarjeta agregar-tarjeta" href="/numeros/nuevo">${icon('mas')}<strong>Agregar número</strong>
            <small>Te quedan ${user.max_connections - owned} de ${user.max_connections}</small></a>`
        : html`<div class="tarjeta agregar-tarjeta agregar-lleno"><strong>Llegaste a tu tope</strong>
            <small>${usageText(owned, user.max_connections)}. Elimina uno o pide que suban tu tope.</small></div>`;
    const grid = (list: ConnectionRow[], add = false) => html`<div class="grilla">${list.map(card)}${add ? addCard : ''}</div>`;

    if (!admin) {
      return ctx.render(req, reply, {
        title: 'Mis números',
        body: html`<div class="encabezado"><h1>Mis números</h1>
            <span class="sutil">${usageText(ids.length, user.max_connections)}</span></div>
          ${ids.length === 0
            ? html`<section class="tarjeta vacio-grande">
                <h2>Todavía no tienes números</h2>
                <p class="ayuda">Agrega tu número de WhatsApp: le pones un nombre y escaneas un código QR con el teléfono.</p>
                ${owned < user.max_connections
                  ? html`<p><a class="boton primario" href="/numeros/nuevo">${icon('mas')} Agregar mi primer número</a></p>`
                  : ''}
              </section>`
            : grid(conns, true)}`,
      });
    }

    // Administradora: sus números primero, luego los de cada cuenta y al final los sin dueña.
    const owners = listPanelUsers(db).filter((u) => u.status !== 'pending');
    const groups = [user, ...owners.filter((u) => u.id !== user.id)]
      .map((u) => ({ u, list: conns.filter((c) => c.owner_id === u.id) }))
      .filter((g) => g.u.id === user.id || g.list.length > 0);
    const unowned = conns.filter((c) => c.owner_id === null);
    return ctx.render(req, reply, {
      title: 'Números',
      body: html`<div class="encabezado"><h1>Números</h1>
          <span class="sutil">${ids.length} ${ids.length === 1 ? 'número' : 'números'} en el panel</span>
          <div class="acciones"><a class="boton" href="/cuentas">${icon('cuentas')} Administrar cuentas</a></div></div>
        ${groups.map(
          (g) => html`<section class="grupo-numeros" aria-labelledby="grupo-${g.u.id}">
            <h2 id="grupo-${g.u.id}" class="grupo-titulo">${avatar(g.u.name, `u${g.u.id}`)}
              <span>${g.u.id === user.id ? 'Tus números' : g.u.name}${g.u.status === 'disabled'
                ? html` <span class="etiqueta etiqueta-gris">sin acceso</span>`
                : ''}</span>
              <span class="uso">${usageText(g.list.length, g.u.max_connections)}</span></h2>
            ${g.u.id === user.id ? grid(g.list, true) : grid(g.list)}
          </section>`,
        )}
        ${unowned.length === 0
          ? ''
          : html`<section class="grupo-numeros" aria-labelledby="grupo-sin-duena">
              <h2 id="grupo-sin-duena" class="grupo-titulo"><span class="avatar-vacio" aria-hidden="true">?</span>
                <span>Sin dueña</span><a class="uso" href="/cuentas#sin-duena">Asignar a una cuenta</a></h2>
              ${grid(unowned)}
            </section>`}`,
    });
  });

  app.get('/c/:conn', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const now = ctx.now();
    const c = getConnection(db, conn)!;
    const tz = c.timezone;
    const dias = query(req, 'dias') === '30' ? 30 : 7;
    const scope = scopeFor(ctx, req, conn);
    const ids = scope.ids;
    const names = new Map(scope.numbers.map((n) => [n.id, n.name]));

    // Días locales del período (el último es hoy) y el período anterior, para comparar.
    const dayList = Array.from({ length: dias }, (_, i) => localDayAt(now, i - dias + 1, 0, 0, tz));
    const from = dayList[0]!;
    const to = localDayAt(now, 1, 0, 0, tz);
    const prevFrom = localDayAt(now, -2 * dias + 1, 0, 0, tz);
    const dayOf = (iso: string) => dayKey(iso, tz);
    const cur = activityByDay(db, ids, dayList.map((d) => dayKey(d, tz)), from, to, dayOf);
    const prev = activityByDay(db, ids, [], prevFrom, from, dayOf).totals;

    const s = connectionSummary(db, ids, now, localDayAt(now, 0, 0, 0, tz));
    const { rows, counts } = listBoard(db, ids, {}, now, { carril: 'atencion', perLane: 3 });
    const describer = new BoardDescriber(db, conn, now, tz);
    const ai30 = ids
      .map((id) => aiCostSince(db, id, new Date(now.getTime() - 30 * 86_400_000)))
      .reduce((a, b) => ({ ...a, calls: a.calls + b.calls, costUsd: a.costUsd + b.costUsd }));
    const chats = (q: string) => withScope(scope, `/c/${conn}/chats?${q}`);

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
    const unreadNotices = countUnreadNotices(db, ids);
    const notices = listUnreadNotices(db, ids, 8);
    const noticesCard: Html | '' = unreadNotices
      ? html`<section class="tarjeta avisos-bot" id="avisos">
          <h2>Avisos del bot <span class="n">${unreadNotices}</span></h2>
          <ul>${notices.map(
            (n) => html`<li><p>${n.text}</p>
              <small>${scope.all ? `${names.get(n.connection_id) ?? n.connection_id} · ` : ''}${fmtShort(n.created_at, now, tz)}</small></li>`,
          )}</ul>
          ${unreadNotices > notices.length ? html`<p class="sutil">Y ${unreadNotices - notices.length} más.</p>` : ''}
          <form method="post" action="${withScope(scope, `/c/${conn}/avisos/leidos`)}">${csrfField(req.session!.csrf_token)}
            <button >Marcar como leídos</button></form>
        </section>`
      : '';
    const nowItem = (n: number, text: string, href: string, alerta = false) =>
      html`<li><a href="${href}" class="${alerta && n > 0 ? 'alerta' : ''}"><strong>${n}</strong><span>${text}</span></a></li>`;

    return ctx.render(req, reply, {
      title: c.name,
      current: { id: conn, section: 'resumen' },
      body: html`<div class="encabezado"><h1>Resumen</h1>
          <nav class="segmentos" aria-label="Período">
            <a href="${withScope(scope, `/c/${conn}`)}" class="${dias === 7 ? 'activa' : ''}" ${dias === 7 ? html`aria-current="page"` : ''}>7 días</a>
            <a href="${withScope(scope, `/c/${conn}?dias=30`)}" class="${dias === 30 ? 'activa' : ''}" ${dias === 30 ? html`aria-current="page"` : ''}>30 días</a>
          </nav></div>
        ${scopeSelector(ctx, req, scope, '', dias === 30 ? 'dias=30' : '')}
        <div class="resumen">
          <div class="resumen-principal">
            <div class="kpis">
              <div class="kpi"><span>Personas que escribieron</span><strong>${cur.totals.started}</strong>${delta(cur.totals.started, prev.started)}</div>
              <div class="kpi"><span>Aportes confirmados</span><strong>${cur.totals.paid}</strong>
                <small>${money(cur.totals.amount)} en total</small></div>
              <div class="kpi"><span>Aportaron</span><strong>${conversion === null ? '—' : `${conversion} %`}</strong>
                ${conversion !== null && prevConversion !== null
                  ? delta(conversion, prevConversion, (n) => `${n} pts`)
                  : html`<small>de las personas que escribieron</small>`}</div>
            </div>
            <section class="tarjeta grafico-tarjeta">
              ${columnChart({
                id: 'chats',
                title: 'Mensajes diarios',
                total: plural(cur.totals.started, 'persona', 'personas'),
                valueLabel: 'Personas',
                empty: 'Nadie escribió en este período.',
                columns: cur.points.map((p, i) => ({
                  label: label(dayList[i]!, i),
                  longLabel: fmtDay(dayList[i]!, now, tz),
                  value: p.started,
                  detail: p.started ? plural(p.started, 'persona escribió', 'personas escribieron') : 'nadie escribió',
                })),
              })}
            </section>
            <section class="tarjeta grafico-tarjeta">
              ${columnChart({
                id: 'aportes',
                title: 'Compras diarias',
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
            ${noticesCard}
            ${scope.all
              ? html`<section class="tarjeta numeros-estado">
                  <h2>Tus números</h2>
                  <ul>${scope.numbers.map(
                    (n) => html`<li><a href="/c/${n.id}">${connectionMark(n)}<span>${n.name}</span></a>
                      ${statusBadge(ctx.connectionStatus(n.id))}</li>`,
                  )}</ul>
                </section>`
              : html`${await statusFragment(ctx, req, conn)}
                <section class="tarjeta numero-acciones">
                  <h2>Ajustes del número</h2>
                  <ul>
                    ${numberLinks(ctx, conn)}
                    <li><a class="peligro-enlace" href="/c/${conn}/eliminar">Eliminar número</a><small>Lo saca del panel y libera un lugar.</small></li>
                  </ul>
                </section>`}
            <section class="tarjeta ahora-tarjeta">
              <h2>Ahora</h2>
              <ul class="ahora">
                ${nowItem(counts.atencion, 'necesitan atención', chats('carril=atencion'), true)}
                ${nowItem(s.activeRuns, 'en el flujo', chats('estado=en_flujo'))}
                ${nowItem(s.waitingPayment, 'esperando aporte', chats('estado=esperando_pago'))}
                ${nowItem(s.paused, 'con el bot pausado', chats('estado=pausado'))}
              </ul>
            </section>
            <section class="tarjeta atencion">
              <h2>Necesitan atención</h2>
              ${rows.length === 0
                ? html`<p class="vacio">Nada pendiente por ahora.</p>`
                : html`<ul class="chats">${rows.map(
                    (r) => html`<li>${chatCard(describer.describe(r), now, scope.all ? names.get(r.connection_id) : undefined)}</li>`,
                  )}</ul>
                    ${counts.atencion > rows.length
                      ? html`<p><a href="${chats('carril=atencion')}">Ver las ${counts.atencion}</a></p>`
                      : ''}`}
            </section>
            <p class="sutil pie-resumen">${plural(s.pendingJobs, 'envío programado', 'envíos programados')} · IA: US$
              ${ai30.costUsd.toFixed(2)} en 30 días (${ai30.calls} llamadas)</p>
          </aside>
        </div>`,
    });
  });

  /** Los avisos del bot (lo que en QR llega también al chat «Yo») quedan leídos. */
  app.post('/c/:conn/avisos/leidos', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const scope = scopeFor(ctx, req, conn);
    markNoticesRead(db, scope.ids, ctx.now());
    return reply.redirect(withScope(scope, `/c/${conn}`), 303);
  });

  app.get('/c/:conn/estado', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return reply.type('text/html; charset=utf-8').send((await statusFragment(ctx, req, conn)).value);
  });
}
