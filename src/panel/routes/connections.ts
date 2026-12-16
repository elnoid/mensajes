import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { localDayAt, localParts } from '../../core/time.js';
import { listFlowsWithOwnAiContext } from '../../db/repos/ai-contexts.js';
import { type ConnectionRow, getConnection } from '../../db/repos/connections.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { countOwnedConnections, isAdmin, listPanelUsers, userConnectionIds } from '../../db/repos/panel-users.js';
import { GOAL_KINDS, type GoalKind, getSalesGoal, isGoalKind, parseGoalValue, type SalesGoal, setSalesGoal } from '../../db/repos/sales-goals.js';
import { salesAlerts } from '../alerts.js';
import { avatar } from '../cards.js';
import { columnChart } from '../charts.js';
import { field, type PanelContext } from '../context.js';
import { fmtDay, fmtShort, type Html, html, raw } from '../html.js';
import { icon } from '../icons.js';
import { connectionMark, csrfField, statusBadge } from '../layout.js';
import { usageText } from './accounts.js';
import { bucketer, parsePeriod } from '../period.js';
import { connectionSummary, listBoard, type SalesPoint, salesByBucket, salesByFlow } from '../queries.js';
import { scopeFor, scopeSelector, withScope } from '../scope.js';
import { errorPage } from '../server.js';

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
  const csrf = csrfField(req.session?.csrf_token);
  const action =
    status === 'stopped' || status === 'logged_out'
      ? html`<form method="post" action="/c/${conn}/conectar" class="estado-accion">${csrf}
          <button class="primario">${status === 'logged_out' ? 'Vincular de nuevo' : 'Conectar'}</button></form>`
      : status === 'qr' && ctx.opts.demo
        ? html`<form method="post" action="/c/${conn}/simular-escaneo" class="estado-accion">${csrf}
            <button class="primario">Simular escaneo</button><small>Solo en la demostración.</small></form>`
        : '';
  return html`<div id="estado" class="tarjeta estado-conexion ${status === 'open' ? 'conectada' : 'desconectada'}" hx-get="/c/${conn}/estado" hx-trigger="every 3s"
      hx-swap="outerHTML">
    <h2>Conexión ${statusBadge(status)}</h2>
    <p>${help[status] ?? ''}</p>
    ${svg ? html`<figure class="qr">${raw(svg)}<figcaption>El código cambia cada ~20 segundos; esta página se actualiza sola.</figcaption></figure>` : ''}
    ${action}
    <dl class="datos">
      <dt>Número</dt><dd>${row.self_phone ? `+${row.self_phone}` : '—'}</dd>
      <dt>Última actividad</dt><dd>${fmtShort(row.last_online_at, ctx.now())}</dd>
    </dl>
  </div>`;
}

const GOAL_LABEL: Record<GoalKind, string> = { monto: 'Monto en pesos', ventas: 'Cantidad de ventas', roas: 'ROAS mínimo' };

const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;

/** Meta escrita como se lee: "$150.000 vendidos", "20 ventas", "ROAS 2,5". */
export function goalText(g: SalesGoal): string {
  if (g.kind === 'monto') return `${pesos(g.value)} vendidos`;
  if (g.kind === 'ventas') return `${g.value.toLocaleString('es-CL')} ${g.value === 1 ? 'venta' : 'ventas'}`;
  return `ROAS ${g.value.toLocaleString('es-CL', { maximumFractionDigits: 2 })}`;
}

/** Valor de la meta como se escribe en el formulario ("150.000", "20", "2,5"). */
const goalInput = (g: SalesGoal | null) => (g ? g.value.toLocaleString('es-CL', { maximumFractionDigits: 2 }) : '');

/** Tarjeta «Meta del día»: avance de hoy en todos los números de la cuenta, y el formulario para cambiarla. */
function goalCard(req: FastifyRequest, conn: string, goal: SalesGoal | null, today: SalesPoint, numbers: number): Html {
  const csrf = csrfField(req.session?.csrf_token);
  const form = html`<form method="post" action="/c/${conn}/meta" class="meta-form">${csrf}
      <label>Tipo de meta <select name="tipo">
        ${GOAL_KINDS.map((k) => html`<option value="${k}" ${goal?.kind === k ? 'selected' : ''}>${GOAL_LABEL[k]}</option>`)}
      </select></label>
      <label>Meta por día <input name="valor" required inputmode="decimal" autocomplete="off" value="${goalInput(goal)}"
        placeholder="Ej.: 150.000"></label>
      <button class="primario">Guardar meta</button>
    </form>`;
  const where = numbers > 1 ? ` en tus ${numbers} números` : '';
  if (!goal) {
    return html`<section id="meta" class="tarjeta meta">
      <h2>Meta del día</h2>
      <p class="sutil">Ponte una meta para hoy: un monto en pesos, una cantidad de ventas o un ROAS mínimo. Se mide${where} y
        vuelve a cero cada día.</p>
      ${form}
    </section>`;
  }
  let progress: Html;
  if (goal.kind === 'roas') {
    progress = html`<p class="sutil">El ROAS se mide con lo que gastas en Meta Ads: aparece cuando el panel esté conectado a tu cuenta publicitaria.</p>`;
  } else {
    const done = goal.kind === 'monto' ? today.amount : today.paid;
    const pct = Math.min(100, Math.round((done / goal.value) * 100));
    const left = goal.value - done;
    const fmt = (n: number) => (goal.kind === 'monto' ? pesos(n) : `${n.toLocaleString('es-CL')} ${n === 1 ? 'venta' : 'ventas'}`);
    progress = html`<div class="meta-avance">
        <span class="pista" role="progressbar" aria-label="Avance de la meta" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
          <span class="relleno ancho-${pct}${left <= 0 ? ' cumplida' : ''}"></span></span>
        <p><strong>Llevas ${fmt(done)}</strong> (${pct} %) ·
          ${left <= 0 ? html`<span class="meta-cumplida">${icon('check')}Meta cumplida</span>` : `faltan ${fmt(left)}`}</p>
      </div>`;
  }
  return html`<section id="meta" class="tarjeta meta">
    <div class="meta-cabeza"><h2>Meta del día</h2><strong>${goalText(goal)}</strong><span class="sutil">hoy${where}</span></div>
    ${progress}
    <details class="meta-editar"><summary>Cambiar meta</summary>
      ${form}
      <form method="post" action="/c/${conn}/meta/quitar" class="meta-quitar">${csrf}<button class="enlace">Quitar la meta</button></form>
    </details>
  </section>`;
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
      const status = ctx.connectionStatus(c.id);
      // Un número sin conectar lleva a su página (con el QR); uno conectado, a su resumen de ventas.
      return html`<a class="tarjeta conexion" href="/c/${c.id}${status === 'open' ? '' : '/numero'}">
        <span class="conexion-cabeza">${connectionMark(c, 'grande')}
          <span><strong>${c.name}</strong>${statusBadge(status)}</span></span>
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

  app.get('/c/:conn', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const now = ctx.now();
    const c = getConnection(db, conn)!;
    const tz = c.timezone;
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const p = parsePeriod({ periodo: q.periodo, desde: q.desde, hasta: q.hasta, dias: q.dias }, now, tz);
    const scope = scopeFor(ctx, req, conn);
    const { points, totals } = salesByBucket(db, scope.ids, p.from, p.to, p.buckets.length, bucketer(p, tz));
    const flows = salesByFlow(db, scope.ids, p.from, p.to);
    const withAi = new Set(listFlowsWithOwnAiContext(db, c.owner_id));
    // Meta y avisos: de toda la cuenta y de este momento, sin importar el período ni el número elegido.
    const accountIds = scope.numbers.map((x) => x.id);
    const goal = getSalesGoal(db, c.owner_id);
    const today = parsePeriod({}, now, tz);
    const todayTotals = salesByBucket(db, accountIds, today.from, today.to, 1, () => 0).totals;
    const alerts = salesAlerts(db, scope.numbers, (id) => ctx.connectionStatus(id), now, conn);

    const money = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
    const count = (n: number) => n.toLocaleString('es-CL');
    const percent = (a: number, b: number) =>
      b > 0 ? `${((a / b) * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 })} %` : '—';
    const here = (extra: string) => withScope(scope, `/c/${conn}${extra ? `?${extra}` : ''}`);

    const shortFmt = new Intl.DateTimeFormat('es-CL', { weekday: 'short', day: 'numeric', timeZone: tz });
    const short = (d: Date) => shortFmt.format(d).replace(/\./g, '').replace(',', '');
    const two = (n: number) => String(n).padStart(2, '0');
    const n = p.buckets.length;
    const step = n <= 10 ? 1 : Math.ceil(n / 7);
    const columnLabel = (d: Date, i: number) =>
      p.byHour ? (i % 3 === 0 ? `${two(i)}h` : '') : step === 1 ? short(d) : (n - 1 - i) % step === 0 ? String(localParts(d, tz).day) : '';
    const longLabel = (d: Date, i: number) => (p.byHour ? `${two(i)}:00 a ${two((i + 1) % 24)}:00` : fmtDay(d, now, tz));
    const detail = (x: SalesPoint) =>
      x.arrived === 0 && x.paid === 0
        ? 'sin movimiento'
        : `${count(x.arrived)} ${x.arrived === 1 ? 'llegó' : 'llegaron'} · ${count(x.paid)} ${x.paid === 1 ? 'compró' : 'compraron'}${x.paid ? ` · ${money(x.amount)}` : ''}`;
    const best = totals.paid > 0 ? points.findIndex((x) => x.paid === Math.max(...points.map((y) => y.paid))) : -1;
    const badge =
      best < 0 ? undefined : p.byHour ? `Mejor hora: ${two(best)}:00` : `Mejor día: ${short(p.buckets[best]!)}`;

    const periods: { key: string; label: string; query: string }[] = [
      { key: 'hoy', label: 'Hoy', query: '' },
      { key: 'ayer', label: 'Ayer', query: 'periodo=ayer' },
      { key: '7', label: '7 días', query: 'periodo=7' },
      { key: '30', label: '30 días', query: 'periodo=30' },
    ];
    const kpi = (label: string, value: string, note: string) =>
      html`<div class="kpi"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;

    return ctx.render(req, reply, {
      title: c.name,
      current: { id: conn, section: 'resumen' },
      body: html`<div class="encabezado"><h1>Resumen de ventas</h1>
          <nav class="segmentos" aria-label="Período">
            ${periods.map((x) => {
              const on = p.key === x.key;
              return html`<a href="${here(x.query)}" class="${on ? 'activa' : ''}" ${on ? html`aria-current="page"` : ''}>${x.label}</a>`;
            })}
          </nav>
          <details class="rango" ${p.error ? 'open' : ''}>
            <summary class="${p.key === 'rango' ? 'activa' : ''}">Rango</summary>
            <form method="get" action="/c/${conn}" class="rango-form">
              <input type="hidden" name="periodo" value="rango">
              ${scope.all ? html`<input type="hidden" name="numeros" value="todos">` : ''}
              <label>Desde <input type="date" name="desde" value="${p.desde}" required></label>
              <label>Hasta <input type="date" name="hasta" value="${p.hasta}" required></label>
              <button>Ver</button>
            </form>
          </details></div>
        ${scopeSelector(ctx, req, scope, '', p.query)}
        ${p.error ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${p.error} Se muestra hoy.</p>` : ''}
        ${alerts.length === 0
          ? ''
          : html`<ul class="avisos-ventas" aria-label="Avisos">${alerts.map(
              (a) => html`<li class="aviso aviso-error">${icon('alerta')}<span>${a.text}</span><a href="${a.href}">${a.action}</a></li>`,
            )}</ul>`}
        <div class="ventas">
          <section class="tarjeta ventas-principal" aria-label="Ventas del período">
            <div>
              <span class="sobretitulo">Te compraron · ${p.label}</span>
              <strong class="monto">${money(totals.amount)}</strong>
              <span class="sutil">${count(totals.paid)} de ${count(totals.arrived)} ${totals.arrived === 1 ? 'clienta' : 'clientas'} · ${percent(totals.paid, totals.arrived)} conv.</span>
            </div>
            <div class="conversion"><span>Conversión</span><strong>${percent(totals.paid, totals.arrived)}</strong></div>
          </section>
          ${goalCard(req, conn, goal, todayTotals, accountIds.length)}
          <div class="kpis kpis-4">
            ${kpi('Compraron', count(totals.paid), `${percent(totals.paid, totals.arrived)} de las que llegaron`)}
            ${kpi('Llegaron', count(totals.arrived), 'entraron a un flujo')}
            ${kpi('Ticket promedio', totals.paid ? money(totals.amount / totals.paid) : '—', 'por compra')}
            ${kpi('Por clienta que llegó', totals.arrived ? money(totals.amount / totals.arrived) : '—', 'monto dividido por llegadas')}
          </div>
          <section class="tarjeta grafico-tarjeta">
            ${columnChart({
              id: 'ritmo',
              title: p.byHour ? 'Ritmo de ventas por hora' : 'Ritmo de ventas por día',
              total: `${count(totals.arrived)} ${totals.arrived === 1 ? 'llegó' : 'llegaron'} · ${count(totals.paid)} ${totals.paid === 1 ? 'compró' : 'compraron'}`,
              valueLabel: 'Llegaron · compraron',
              axisLabel: p.byHour ? 'Hora' : 'Día',
              empty: 'Nadie llegó ni compró en este período.',
              series: ['Llegaron', 'Compraron'],
              badge,
              columns: points.map((x, i) => ({
                label: columnLabel(p.buckets[i]!, i),
                longLabel: longLabel(p.buckets[i]!, i),
                value: x.arrived,
                value2: x.paid,
                detail: detail(x),
              })),
            })}
            <p class="sutil nota-grafico">Las compras se cuentan el día y la hora en que llegó el comprobante válido.</p>
          </section>
          <section class="tarjeta tabla-flujos">
            <h2>Ventas por flujo</h2>
            ${flows.length === 0
              ? html`<p class="vacio">Ningún flujo tuvo llegadas ni compras en este período.</p>`
              : html`<div class="tabla-scroll"><table>
                  <thead><tr><th>Flujo</th><th class="num">Llegaron</th><th class="num">Compraron</th><th class="num">Conversión</th>
                    <th class="num">Monto</th><th>IA</th></tr></thead>
                  <tbody>${flows.map(
                    (f) => html`<tr>
                      <td>${f.name === null
                        ? html`<span class="sutil">Sin flujo</span>`
                        : html`<a href="/c/${conn}/flujos/${encodeURIComponent(f.name)}">${f.name}</a>`}</td>
                      <td class="num">${count(f.arrived)}</td>
                      <td class="num">${count(f.paid)}</td>
                      <td class="num">${percent(f.paid, f.arrived)}</td>
                      <td class="num">${money(f.amount)}</td>
                      <td>${f.name !== null && withAi.has(f.name)
                        ? html`<span class="etiqueta etiqueta-ia">${icon('ia')}Con IA</span>`
                        : html`<span class="sutil">—</span>`}</td>
                    </tr>`,
                  )}</tbody>
                </table></div>`}
          </section>
        </div>`,
    });
  });

  app.post('/c/:conn/meta', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = getConnection(db, conn)!.owner_id;
    const kind = field(req.body, 'tipo');
    const value = isGoalKind(kind) ? parseGoalValue(kind, field(req.body, 'valor')) : null;
    if (!isGoalKind(kind) || value === null) return reply.redirect(`/c/${conn}?aviso=meta_invalida#meta`, 303);
    setSalesGoal(db, owner, { kind, value }, req.user!.id, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'meta_del_dia', detail: { tipo: kind, valor: value }, at: ctx.now() });
    return reply.redirect(`/c/${conn}?aviso=meta_guardada#meta`, 303);
  });

  app.post('/c/:conn/meta/quitar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    setSalesGoal(db, getConnection(db, conn)!.owner_id, null, req.user!.id, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'meta_quitada', at: ctx.now() });
    return reply.redirect(`/c/${conn}?aviso=meta_quitada`, 303);
  });

  app.get('/c/:conn/numero', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const c = getConnection(db, conn)!;
    return ctx.render(req, reply, {
      title: c.name,
      current: { id: conn, section: 'numero' },
      body: html`<div class="encabezado"><h1>Número</h1></div>
        <div class="numero-pagina">
          ${await statusFragment(ctx, req, conn)}
          <section class="tarjeta numero-acciones">
            <h2>Ajustes del número</h2>
            <ul>
              <li><a href="/c/${conn}/desvincular">Desvincular WhatsApp</a><small>Cierra la sesión; los datos quedan.</small></li>
              <li><a class="peligro-enlace" href="/c/${conn}/eliminar">Eliminar número</a><small>Lo saca del panel y libera un lugar.</small></li>
            </ul>
          </section>
        </div>`,
    });
  });

  app.get('/c/:conn/estado', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return reply.type('text/html; charset=utf-8').send((await statusFragment(ctx, req, conn)).value);
  });
}
