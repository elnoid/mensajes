import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { formatPhone } from '../../pipeline/format.js';
import { adRows, LOSING_DAYS, LOSING_MIN_TRACKED_DAYS, losingAds, salesByAd, spendByAd } from '../../ads/attribution.js';
import { readMetaConfig } from '../../ads/config.js';
import { ensureRates, type FxRate, rateOn } from '../../ads/fx.js';
import { fxText } from './meta-ads.js';
import { adSpendForDays, type SpendResult } from '../../ads/spend.js';
import { localDayAt, localParts } from '../../core/time.js';
import { firstAdReferralAt } from '../../db/repos/ad-referrals.js';
import { listFlowsWithOwnAiContext } from '../../db/repos/ai-contexts.js';
import { type ConnectionRow, getConnection } from '../../db/repos/connections.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { countOwnedConnections, isAdmin, listPanelUsers, userConnectionIds } from '../../db/repos/panel-users.js';
import { GOAL_KINDS, type GoalKind, getSalesGoal, isGoalKind, parseGoalValue, type SalesGoal, setSalesGoal } from '../../db/repos/sales-goals.js';
import { salesAlerts } from '../alerts.js';
import { getActiveAiContext } from '../../db/repos/ai-contexts.js';
import { listFlowNames } from '../../db/repos/flows.js';
import { AI_KEY_PATH, missingKeyText } from './ai-key.js';
import { CONNECTORS_PATH } from './mcp.js';
import { accountDir } from '../../flows/loader.js';
import { avatar } from '../cards.js';
import { columnChart } from '../charts.js';
import { field, type PanelContext } from '../context.js';
import { dayKey, fmtDay, fmtShort, type Html, html, raw } from '../html.js';
import { icon } from '../icons.js';
import { connectionMark, csrfField, statusBadge } from '../layout.js';
import { usageText } from './accounts.js';
import { bucketer, parsePeriod } from '../period.js';
import { listInbox } from '../inbox.js';
import { connectionSummary, type SalesPoint, salesByBucket, salesByFlow } from '../queries.js';
import { type Scope, scopeFor, scopeSelector, withScope } from '../scope.js';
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
  const pairing = status === 'qr' ? ctx.opts.live.pairing(conn) : null;
  const help: Record<string, string> = {
    open: 'El bot está conectado y respondiendo.',
    connecting: 'Conectando con WhatsApp…',
    reconnecting: 'Se cortó la conexión; el bot reintenta solo.',
    qr: pairing
      ? 'Escribe este código en el teléfono que vas a vincular.'
      : 'Escanea el código con el teléfono: WhatsApp › Dispositivos vinculados › Vincular un dispositivo.',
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
    ${pairing
      ? html`<p class="codigo-vincular" aria-label="Código de vinculación">${pairing.code.slice(0, 4)}-${pairing.code.slice(4)}</p>
          <ol class="pasos-solicitud">
            <li><span>1</span><span>Abre el WhatsApp de <strong>${formatPhone(pairing.phone)}</strong>.</span></li>
            <li><span>2</span><span>Dispositivos vinculados › Vincular un dispositivo › «Vincular con el número de teléfono».</span></li>
            <li><span>3</span><span>Escribe el código. Dura un par de minutos; si vence, aquí vuelve a aparecer el QR y puedes pedir otro.</span></li>
          </ol>
          <p><a href="/c/${conn}/codigo">Pedir otro código o cambiar el teléfono</a></p>`
      : status === 'qr'
        ? html`<p><a class="boton primario" href="/c/${conn}/codigo">Vincular con un código</a>
            <small>Sin escanear: sirve si estás en el mismo teléfono.</small></p>`
        : ''}
    ${svg && !pairing ? html`<figure class="qr">${raw(svg)}<figcaption>El código cambia cada ~20 segundos; esta página se actualiza sola.</figcaption></figure>` : ''}
    ${cloud.cloud && cloud.problem ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${cloud.problem}</p>` : ''}
    ${cloud.cloud && webhook && !webhook.app.appSecret()
      ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}Falta el App Secret de Meta: los mensajes de las clientas no
          llegan. ${req.user && isAdmin(req.user) ? html`Ponlo en <a href="/meta">Conexión con Meta</a>.` : 'Avísale al administrador.'}</p>`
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

/** Avisos del bot sin leer (lo que en QR llega también al chat «Yo»; la API oficial no tiene ese chat). */
function noticesCard(ctx: PanelContext, req: FastifyRequest, conn: string, scope: Scope): Html | '' {
  const unread = countUnreadNotices(ctx.db, scope.ids);
  if (!unread) return '';
  const now = ctx.now();
  const tz = getConnection(ctx.db, conn)!.timezone;
  const notices = listUnreadNotices(ctx.db, scope.ids, 8);
  const name = (id: string) => scope.numbers.find((n) => n.id === id)?.name ?? id;
  return html`<section class="tarjeta avisos-bot" id="avisos">
    <h2>Avisos del bot <span class="n">${unread}</span></h2>
    <ul>${notices.map(
      (n) => html`<li><p>${n.text}</p>
        <small>${scope.all ? `${name(n.connection_id)} · ` : ''}${fmtShort(n.created_at, now, tz)}</small></li>`,
    )}</ul>
    ${unread > notices.length ? html`<p class="sutil">Y ${unread - notices.length} más.</p>` : ''}
    <form method="post" action="${withScope(scope, `/c/${conn}/avisos/leidos`)}">${csrfField(req.session!.csrf_token)}
      <button>Marcar como leídos</button></form>
  </section>`;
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
/** ROAS de hoy para la meta: null si no hay Meta Ads conectado; `spend` 0 si todavía no hay gasto. */
type RoasToday = { roas: number; spend: number } | null;

const fmtRoas = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 2 });

function goalCard(req: FastifyRequest, conn: string, goal: SalesGoal | null, today: SalesPoint, numbers: number, roasToday: RoasToday): Html {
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
      <details class="meta-editar"><summary>Poner una meta</summary>${form}</details>
    </section>`;
  }
  let progress: Html;
  if (goal.kind === 'roas' && !roasToday) {
    progress = html`<p class="sutil">El ROAS se mide con lo que gastas en Meta Ads:
      <a href="/c/${conn}/meta-ads">conecta tu cuenta publicitaria</a> para ver cómo vas.</p>`;
  } else if (goal.kind === 'roas' && roasToday!.spend === 0) {
    progress = html`<p class="sutil">Hoy todavía no hay gasto en Meta Ads: el ROAS se calcula apenas haya.</p>`;
  } else if (goal.kind === 'roas') {
    const roas = roasToday!.roas;
    const pct = Math.min(100, Math.round((roas / goal.value) * 100));
    progress = html`<div class="meta-avance">
        <span class="pista" role="progressbar" aria-label="Avance de la meta" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
          <span class="relleno ancho-${pct}${roas >= goal.value ? ' cumplida' : ''}"></span></span>
        <p><strong>Hoy vas en ROAS ${fmtRoas(roas)}</strong> (${pct} %) ·
          ${roas >= goal.value ? html`<span class="meta-cumplida">${icon('check')}Meta cumplida</span>` : `te falta llegar a ${fmtRoas(goal.value)}`}</p>
      </div>`;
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
      const { counts } = listInbox(db, c.id, {}, now, { vista: 'esperan', limit: 0, official: (id) => ctx.opts.live.official(id) });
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
        ${counts.esperan
          ? html`<span class="etiqueta etiqueta-alerta">${counts.esperan} ${counts.esperan === 1 ? 'te espera' : 'te esperan'}</span>`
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
    const keyButton = ctx.opts.aiKeys ? html`<a class="boton" href="${AI_KEY_PATH}">${icon('ia')} Clave de la IA</a>` : '';
    const claudeButton = html`<a class="boton" href="${CONNECTORS_PATH}">${icon('compartir')} Conectar con Claude</a>`;
    // Solo si la cuenta ya escribió prompts: sin clave, la IA dejó de responderles a sus clientas.
    const noKey =
      user.ai_allowed === 1 && listFlowNames(db, user.id).some((n) => getActiveAiContext(db, user.id, n)) ? missingKeyText(ctx, user.id, user.id) : null;
    const keyAlert = noKey ? html`<p class="aviso aviso-error" role="alert">${noKey}</p>` : '';
    const grid = (list: ConnectionRow[], add = false) => html`<div class="grilla">${list.map(card)}${add ? addCard : ''}</div>`;

    if (!admin) {
      return ctx.render(req, reply, {
        title: 'Mis números',
        body: html`<div class="encabezado"><h1>Mis números</h1>
            <span class="sutil">${usageText(ids.length, user.max_connections)}</span>
            <div class="acciones">${keyButton}${claudeButton}</div></div>
          ${keyAlert}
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

    // Administrador: sus números primero, luego los de cada cuenta y al final los sin dueña.
    const owners = listPanelUsers(db).filter((u) => u.status !== 'pending');
    const groups = [user, ...owners.filter((u) => u.id !== user.id)]
      .map((u) => ({ u, list: conns.filter((c) => c.owner_id === u.id) }))
      .filter((g) => g.u.id === user.id || g.list.length > 0);
    const unowned = conns.filter((c) => c.owner_id === null);
    return ctx.render(req, reply, {
      title: 'Números',
      body: html`<div class="encabezado"><h1>Números</h1>
          <span class="sutil">${ids.length} ${ids.length === 1 ? 'número' : 'números'} en el panel</span>
          <div class="acciones"><a class="boton" href="/cuentas">${icon('cuentas')} Administrar cuentas</a>${keyButton}${claudeButton}</div></div>
        ${keyAlert}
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

    // Meta Ads: el gasto es de toda la cuenta publicitaria, así que se compara con las ventas de todos los números.
    const metaCfg = ctx.opts.metaAds ? readMetaConfig(accountDir(ctx.opts.dataDir ?? 'data', c.owner_id)) : null;
    const periodDays = p.byHour ? [dayKey(p.from, tz)] : p.buckets.map((d) => dayKey(d, tz));
    const todayKey = dayKey(today.from, tz);
    // Aviso de anuncio que pierde: últimos 7 días, pero solo desde el día siguiente al primer anuncio guardado
    // (antes no se sabía de qué anuncio venía cada clienta y sus ventas no se contarían) y desde el día
    // siguiente a conectar Meta Ads (pedido del 2026-12-22).
    const tracked = firstAdReferralAt(db, accountIds);
    const trackFrom =
      tracked && metaCfg
        ? new Date(Math.max(...[tracked, new Date(metaCfg.conectadaEl)].map((d) => localDayAt(d, 1, 0, 0, tz).getTime())))
        : null;
    const weekFrom = parsePeriod({ periodo: '7' }, now, tz).from;
    const lossFrom = trackFrom && trackFrom > weekFrom ? trackFrom : weekFrom;
    const lossReady = trackFrom !== null && now.getTime() - trackFrom.getTime() >= LOSING_MIN_TRACKED_DAYS * 86_400_000;
    const lossDays = lossReady ? parsePeriod({ periodo: '7' }, now, tz).buckets.filter((d) => d >= lossFrom).map((d) => dayKey(d, tz)) : [];
    let spend: SpendResult | null = null;
    let fxNow: FxRate | null = null;
    if (metaCfg && ctx.opts.metaAds) {
      const all = [...new Set([...periodDays, todayKey, ...lossDays])];
      const yesterday = dayKey(parsePeriod({ periodo: 'ayer' }, now, tz).from, tz);
      const since = all.reduce((a, b) => (a < b ? a : b));
      for (const err of await ensureRates(db, ctx.opts.fx, metaCfg.moneda, since, now)) {
        ctx.opts.log.warn({ err, connectionId: conn, moneda: metaCfg.moneda }, 'no se pudo buscar el valor de la moneda');
      }
      fxNow = metaCfg.moneda === 'CLP' ? null : rateOn(db, metaCfg.moneda, todayKey);
      spend = await adSpendForDays(db, ctx.opts.metaAds, metaCfg, c.owner_id, all, yesterday, now);
    }
    const periodSpend = spend ? periodDays.reduce((a, d) => a + (spend!.byDay.get(d) ?? 0), 0) : 0;
    const accountSales =
      scope.all || accountIds.length === 1 ? totals.amount : salesByBucket(db, accountIds, p.from, p.to, 1, () => 0).totals.amount;
    const todaySpend = spend?.byDay.get(todayKey) ?? 0;
    const roasToday: RoasToday = spend ? { spend: todaySpend, roas: todaySpend > 0 ? todayTotals.amount / todaySpend : 0 } : null;
    const roas = spend && periodSpend > 0 ? accountSales / periodSpend : null;
    const allNumbers = accountIds.length > 1 && !scope.all ? ` de tus ${accountIds.length} números` : '';
    if (spend?.error && (spend.error.kind === 'token' || spend.error.kind === 'permiso')) {
      alerts.unshift({ kind: 'meta_ads', text: spend.error.message, href: `/c/${conn}/meta-ads`, action: 'Revisar la conexión' });
    }
    // Ventas por anuncio (de todos los números: el gasto es de toda la cuenta publicitaria).
    const ads = adRows(salesByAd(db, accountIds, p.from, p.to), spend && metaCfg ? spendByAd(db, metaCfg, c.owner_id, periodDays) : null);
    const showAds = ads.some((r) => r.adId !== null);
    if (spend && metaCfg && lossDays.length > 0) {
      const losing = losingAds(adRows(salesByAd(db, accountIds, lossFrom, today.to), spendByAd(db, metaCfg, c.owner_id, lossDays)));
      const since = lossFrom > weekFrom ? `desde el ${fmtDay(lossFrom, now, tz)}` : `en los últimos ${LOSING_DAYS} días`;
      for (const a of losing.slice(0, 2)) {
        alerts.push({
          kind: 'anuncio_pierde',
          text: `El anuncio «${a.name}» gastó ${pesos(a.spend!)} ${since} y vendió ${pesos(a.amount)} (ROAS ${fmtRoas(a.amount / a.spend!)}): gasta más de lo que vende.`,
          href: withScope(scope, `/c/${conn}?periodo=7#anuncios`),
          action: 'Ver anuncios',
        });
      }
      if (losing.length > 2) {
        alerts.push({
          kind: 'anuncio_pierde',
          text: `Y ${losing.length - 2} ${losing.length - 2 === 1 ? 'anuncio más' : 'anuncios más'} con ROAS menor que 1.`,
          href: withScope(scope, `/c/${conn}?periodo=7#anuncios`),
          action: 'Ver anuncios',
        });
      }
    }

    const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('es-CL')}`;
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
    const kpi = (label: string, value: string, note: string | Html, cls = '') =>
      html`<div class="kpi${cls}"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
    const spendNote = !ctx.opts.metaAds
      ? 'Meta Ads no disponible'
      : !spend
        ? html`<a href="/c/${conn}/meta-ads">Conectar Meta Ads</a>`
        : spend.error
          ? html`<span class="texto-alerta">No se pudo leer Meta: se muestra lo guardado.</span> <a href="/c/${conn}/meta-ads">Ajustes</a>`
          : spend.missing > 0
            ? html`Faltan ${spend.missing} ${spend.missing === 1 ? 'día' : 'días'} por leer · <a href="/c/${conn}/meta-ads">Ajustes</a>`
            : html`en Meta Ads${fxNow && metaCfg ? ` · ${fxText(metaCfg.moneda, fxNow.clp)}` : ''} · <a href="/c/${conn}/meta-ads">Ajustes</a>`;
    const kept = accountSales - periodSpend;

    return ctx.render(req, reply, {
      title: c.name,
      current: { id: conn, section: 'resumen' },
      body: html`<div class="tablero-ventas">
        <div class="encabezado tv-cabeza"><h1>Resumen de ventas</h1>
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
          </details>
          ${scopeSelector(ctx, req, scope, '', p.query)}</div>
        ${p.error ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${p.error} Se muestra hoy.</p>` : ''}
        ${alerts.length === 0
          ? ''
          : html`<ul class="avisos-ventas" aria-label="Avisos">${alerts.map(
              (a) => html`<li class="aviso aviso-error">${icon('alerta')}<span>${a.text}</span><a href="${a.href}">${a.action}</a></li>`,
            )}</ul>`}
        <div class="kpis-fila" aria-label="Ventas del período">
          <div class="kpi kpi-principal"><span class="sobretitulo">Te compraron · ${p.label}</span>
            <strong class="monto">${money(totals.amount)}</strong>
            <small>${count(totals.paid)} de ${count(totals.arrived)} ${totals.arrived === 1 ? 'clienta' : 'clientas'} · ${percent(totals.paid, totals.arrived)} conv.</small></div>
          ${kpi('Conversión', percent(totals.paid, totals.arrived), 'compraron de las que llegaron', ' kpi-conversion')}
          ${spend
            ? kpi('ROAS', roas === null ? '—' : `${fmtRoas(roas)}x`, 'ventas ÷ inversión', ` roas${roas !== null && roas < 1 ? ' roas-bajo' : ''}`)
            : ''}
          ${kpi('Invertiste (Meta)', spend ? money(periodSpend) : '—', spendNote)}
          ${kpi(
            'Te quedó',
            spend ? money(kept) : '—',
            spend ? `ventas${allNumbers} − inversión` : 'conecta Meta Ads',
            spend && kept < 0 ? ' kpi-negativo' : '',
          )}
          ${kpi('Compraron', count(totals.paid), 'compras válidas')}
          ${kpi('Llegaron', count(totals.arrived), 'entraron a un flujo')}
          ${kpi('Ticket promedio', totals.paid ? money(totals.amount / totals.paid) : '—', 'por compra')}
          ${kpi('Por clienta', totals.arrived ? money(totals.amount / totals.arrived) : '—', 'monto ÷ llegadas')}
        </div>
        <div class="tv-cuerpo">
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
          <aside class="tv-lado" aria-label="Detalle">
          ${noticesCard(ctx, req, conn, scope)}
          ${goalCard(req, conn, goal, todayTotals, accountIds.length, roasToday)}
          ${showAds
            ? html`<section id="anuncios" class="tarjeta tabla-flujos tabla-chica">
                <h2>Ventas por anuncio</h2>
                <p class="sutil nota-tabla">Último anuncio desde el que escribió la clienta, en los 28 días antes de pagar.
                  Incluye${allNumbers ? allNumbers.replace(' de', '') : ' todos tus números'}; las que escribieron antes de que el panel
                  guardara el anuncio quedan «sin anuncio».</p>
                <div class="tabla-scroll"><table>
                  <thead><tr><th>Anuncio</th>${spend ? html`<th class="num">Gasto</th>` : ''}<th class="num">Llegaron</th>
                    <th class="num">Compraron</th><th class="num">Monto</th>${spend ? html`<th class="num">ROAS</th>` : ''}</tr></thead>
                  <tbody>${ads.map(
                    (a) => html`<tr class="${a.roas !== null && a.roas < 1 && (a.spend ?? 0) > 0 ? 'fila-pierde' : ''}">
                      <td>${a.adId === null
                        ? html`<span class="sutil">Sin anuncio</span>`
                        : html`${a.name}${a.campaign ? html`<small class="campana">${a.campaign}</small>` : ''}`}</td>
                      ${spend ? html`<td class="num">${a.spend === null ? '—' : money(a.spend)}</td>` : ''}
                      <td class="num">${a.adId === null ? '—' : count(a.arrived)}</td>
                      <td class="num">${count(a.paid)}</td>
                      <td class="num">${money(a.amount)}</td>
                      ${spend ? html`<td class="num">${a.roas === null ? '—' : `${fmtRoas(a.roas)}x`}</td>` : ''}
                    </tr>`,
                  )}</tbody>
                </table></div>
              </section>`
            : ''}
          <section class="tarjeta tabla-flujos tabla-chica">
            <h2>Ventas por flujo</h2>
            ${flows.length === 0
              ? html`<p class="vacio">Ningún flujo tuvo llegadas ni compras en este período.</p>`
              : html`<div class="tabla-scroll"><table>
                  <thead><tr><th>Flujo</th><th class="num">Llegaron</th><th class="num">Compraron</th><th class="num">Conv.</th>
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
          </aside>
        </div>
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
              ${numberLinks(ctx, conn)}
              <li><a class="peligro-enlace" href="/c/${conn}/eliminar">Eliminar número</a><small>Lo saca del panel y libera un lugar.</small></li>
            </ul>
          </section>
        </div>`,
    });
  });

  /** Los avisos del bot quedan leídos. */
  app.post('/c/:conn/avisos/leidos', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const scope = scopeFor(ctx, req, conn);
    markNoticesRead(db, scope.ids, ctx.now());
    return reply.redirect(withScope(scope, `/c/${conn}`), 303);
  });

  app.get('/c/:conn/estado', async (req, reply) => {
    // Si el número ya no está (se eliminó en otra pestaña), se vuelve al inicio.
    if (!ctx.connectionFor(req)) reply.header('hx-redirect', '/');
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return reply.type('text/html; charset=utf-8').send((await statusFragment(ctx, req, conn)).value);
  });
}
