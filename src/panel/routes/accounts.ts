import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ConnectionIdSchema } from '../../core/config.js';
import { type ConnectionRow, getConnection, listActiveConnections } from '../../db/repos/connections.js';
import { aiCostForOwnerSince } from '../../db/repos/ai-calls.js';
import { setPanelUserAiAllowed } from '../../db/repos/ai-settings.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import {
  approvePanelUser,
  type AssignResult,
  getPanelUser,
  isAdmin,
  listPanelUsers,
  MAX_CONNECTIONS_LIMIT,
  type PanelUserRow,
  rejectPanelUser,
  setMaxConnections,
  setPanelUserAdmin,
  setPanelUserStatus,
} from '../../db/repos/panel-users.js';
import { transferNumber } from '../../connections/ownership.js';
import { fmtUsd } from '../ai-context.js';
import { field, type PanelContext } from '../context.js';
import { avatar } from '../cards.js';
import { fmtShort, html } from '../html.js';
import { icon } from '../icons.js';
import { connectionMark, csrfField } from '../layout.js';
import { errorPage } from '../server.js';

/** "2 de 5 números". */
export function usageText(owned: number, max: number): string {
  return `${owned} de ${max} ${max === 1 ? 'número' : 'números'}`;
}

/**
 * Cuentas (solo el administrador): solicitudes pendientes (aprobar o rechazar), números de cada
 * cuenta con su tope, rol de administrador, acceso al panel y números sin dueña por asignar.
 */
export function accountRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  const adminOnly = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (isAdmin(req.user)) return true;
    void errorPage(ctx, req, reply, 404, 'Esta página no existe o no tienes acceso.');
    return false;
  };

  const numberChip = (c: Pick<ConnectionRow, 'id' | 'name'>) => html`<span class="chip-leer">${connectionMark(c)}${c.name}</span>`;

  /** Quién paga hoy la IA de la cuenta. */
  const keyText = (id: number): string => {
    if (!ctx.opts.aiKeys) return '';
    const source = ctx.opts.aiKeys.source(id);
    return source === 'propia' ? ' · con su clave' : source === 'servidor' ? ' · clave del servidor' : ' · falta su clave';
  };

  app.get('/cuentas', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const csrf = req.session!.csrf_token;
    const now = ctx.now();
    const pending = listPanelUsers(db, 'pending');
    const others = listPanelUsers(db).filter((u) => u.status !== 'pending');
    const activeCount = others.filter((u) => u.status === 'active').length;
    const conns = listActiveConnections(db);
    const ownedBy = (id: number) => conns.filter((c) => c.owner_id === id);
    const unowned = conns.filter((c) => c.owner_id === null);
    const assignable = others.filter((u) => u.status === 'active');
    const since30 = new Date(now.getTime() - 30 * 24 * 3600 * 1000);

    const accountItem = (u: PanelUserRow) => {
      const self = u.id === req.user!.id;
      const off = u.status === 'disabled';
      const mine = ownedBy(u.id);
      const full = mine.length >= u.max_connections;
      const aiOk = u.ai_allowed === 1;
      const spend = aiCostForOwnerSince(db, u.id, since30);
      return html`<li class="cuenta${off ? ' cuenta-apagada' : ''}" id="cuenta-${u.id}">
        <div class="cuenta-fila">
          <header class="persona">
            ${avatar(u.name, `u${u.id}`)}
            <span><strong>${u.name}${self ? html` <span class="etiqueta">tú</span>` : ''}${u.is_admin
              ? html` <span class="etiqueta etiqueta-admin">Administrador</span>`
              : ''}${off ? html` <span class="etiqueta etiqueta-gris">sin acceso</span>` : ''}</strong>
              <small>@${u.username} · ${u.last_login_at ? `último ingreso ${fmtShort(u.last_login_at, now)}` : 'nunca ha entrado'}</small></span>
          </header>
          <div class="cuenta-acceso">
            <span class="uso${full ? ' uso-lleno' : ''}">${usageText(mine.length, u.max_connections)}</span>
            ${mine.length === 0 ? html`<span class="sutil">Sin números</span>` : mine.map(numberChip)}
            <span class="cuenta-ia${aiOk ? '' : ' cuenta-ia-no'}">${icon('ia')} ${aiOk
              ? `IA: ${fmtUsd(spend.costUsd, 2)} en 30 días${keyText(u.id)}`
              : spend.calls > 0
                ? `Sin IA (gastó ${fmtUsd(spend.costUsd, 2)} en 30 días)`
                : 'Sin IA'}</span>
          </div>
        </div>
        <details class="cuenta-cambiar"><summary>Cambiar</summary>
          <div class="cuenta-ajustes">
            <section class="ajuste">
              <h3>Sus números</h3>
              ${mine.length === 0
                ? html`<p class="sutil">Todavía no tiene números.</p>`
                : html`<ul class="numeros-cuenta">${mine.map(
                    (c) => html`<li>${numberChip(c)}
                      <form method="post" action="/cuentas/numero/${c.id}/quitar">${csrfField(csrf)}
                        <button class="peligro-texto enlace" aria-label="Quitar ${c.name} de ${u.name}">Quitar</button></form></li>`,
                  )}</ul>`}
              ${off
                ? ''
                : unowned.length === 0
                  ? html`<p class="ayuda">No hay números sin dueña para asignar.</p>`
                  : full
                    ? html`<p class="ayuda">Llegó a su tope: súbelo para asignarle otro número.</p>`
                    : html`<form method="post" class="en-linea" action="/cuentas/${u.id}/asignar">${csrfField(csrf)}
                        <label class="oculto" for="asignar-${u.id}">Número para ${u.name}</label>
                        <select id="asignar-${u.id}" name="numero">${unowned.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
                        <button>${icon('mas')} Asignar</button></form>`}
            </section>
            <section class="ajuste">
              <h3>Tope de números</h3>
              <form method="post" class="en-linea" action="/cuentas/${u.id}/tope">${csrfField(csrf)}
                <label class="oculto" for="tope-${u.id}">Tope de números de ${u.name}</label>
                <input id="tope-${u.id}" class="numero-tope" name="tope" type="number" inputmode="numeric" min="${mine.length}"
                  max="${MAX_CONNECTIONS_LIMIT}" value="${u.max_connections}" required>
                <button>Guardar tope</button></form>
            </section>
            <section class="ajuste">
              <h3>IA</h3>
              <form method="post" action="/cuentas/${u.id}/ia">${csrfField(csrf)}
                <label class="casilla"><input type="checkbox" name="permitir" value="1"${aiOk ? ' checked' : ''}>
                  Puede usar IA</label>
                <p class="ayuda">${spend.calls === 0
                  ? 'Sin gasto de IA en los últimos 30 días.'
                  : `${spend.calls} ${spend.calls === 1 ? 'uso' : 'usos'} de IA en los últimos 30 días: ${fmtUsd(spend.costUsd)}.`}
                  Sin permiso, la IA no funciona en sus números. Los administradores usan la clave del servidor si no
                  conectan una propia; las demás cuentas necesitan conectar la suya en «Clave de la IA».</p>
                <button>Guardar</button></form>
            </section>
            ${self
              ? ''
              : html`<section class="ajuste ajuste-acciones">
                  <h3>Rol y acceso</h3>
                  <form method="post" class="en-linea">${csrfField(csrf)}
                    <button formaction="/cuentas/${u.id}/${u.is_admin ? 'quitar-admin' : 'hacer-admin'}"
                      ${u.is_admin ? '' : html`data-confirmar="¿Hacer administrador a ${u.name}? Verá todas las cuentas y números."`}>${u.is_admin
                      ? 'Quitar rol de administrador'
                      : 'Hacer administrador'}</button>
                    <button class="${off ? '' : 'peligro'}" formaction="/cuentas/${u.id}/${off ? 'activar' : 'desactivar'}"
                      ${off ? '' : html`data-confirmar="¿Quitarle a ${u.name} el acceso al panel?"`}>
                      ${off ? 'Devolver acceso' : 'Quitar acceso al panel'}</button>
                  </form>
                </section>`}
          </div>
        </details>
      </li>`;
    };

    return ctx.render(req, reply, {
      title: 'Cuentas',
      back: true,
      body: html`<div class="encabezado">
          <h1>Cuentas</h1>
          <span class="sutil">${activeCount} ${activeCount === 1 ? 'cuenta activa' : 'cuentas activas'}${pending.length
            ? ` · ${pending.length} ${pending.length === 1 ? 'solicitud pendiente' : 'solicitudes pendientes'}`
            : ''}</span>
          ${ctx.opts.metaWebhook ? html`<a class="boton" href="/meta">Conexión con Meta</a>` : ''}
        </div>
        <div class="columnas columnas-editor">
          <div>
            ${pending.length === 0
              ? ''
              : html`<section class="tarjeta">
                  <h2 class="titulo-con-contador">Solicitudes pendientes <span class="contador">${pending.length}</span></h2>
                  ${pending.map(
                    (u) => html`<article class="solicitud" id="solicitud-${u.id}">
                      <form method="post" action="/cuentas/${u.id}/aprobar">
                        ${csrfField(csrf)}
                        <header class="persona">
                          ${avatar(u.name, `u${u.id}`, 'grande')}
                          <span><strong>${u.name}</strong><small>@${u.username} · pidió acceso ${fmtShort(u.created_at, now)}</small></span>
                        </header>
                        ${u.request_note ? html`<blockquote>${u.request_note}</blockquote>` : ''}
                        <label class="casilla"><input type="checkbox" name="ia" value="1" checked> Puede usar IA</label>
                        <div class="solicitud-acciones">
                          <button class="peligro" formaction="/cuentas/${u.id}/rechazar" data-confirmar="¿Rechazar la solicitud de ${u.name}?">Rechazar</button>
                          <button class="primario">${icon('check')} Aprobar</button>
                        </div>
                      </form>
                    </article>`,
                  )}
                </section>`}
            ${unowned.length === 0
              ? ''
              : html`<section class="tarjeta" id="sin-duena">
                  <h2 class="titulo-con-contador">Números sin dueña <span class="contador contador-suave">${unowned.length}</span></h2>
                  <p class="ayuda">Solo tú los ves. Asígnale cada uno a una cuenta para que pueda manejarlo.</p>
                  <ul class="numeros-sueltos">
                    ${unowned.map(
                      (c) => html`<li>
                        <a class="numero-suelto" href="/c/${c.id}">${connectionMark(c)}<span>${c.name}<small>${c.self_phone ? `+${c.self_phone}` : 'sin vincular'}</small></span></a>
                        <form method="post" class="en-linea" action="/cuentas/numero/${c.id}/asignar">${csrfField(csrf)}
                          <label class="oculto" for="duena-${c.id}">Cuenta para ${c.name}</label>
                          <select id="duena-${c.id}" name="cuenta">${assignable.map(
                            (u) => html`<option value="${u.id}">${u.name} (${usageText(ownedBy(u.id).length, u.max_connections)})</option>`,
                          )}</select>
                          <button>Asignar</button>
                        </form>
                      </li>`,
                    )}
                  </ul>
                </section>`}
            <section class="tarjeta">
              <h2>Cuentas</h2>
              <ul class="cuentas-lista">${others.map(accountItem)}</ul>
            </section>
          </div>
          <aside class="lateral">
            <section class="tarjeta">
              <h2>Cómo se agrega a alguien</h2>
              <ol class="pasos-solicitud">
                <li><span>1</span><span>La persona pide una cuenta en <code>/registro</code> (el enlace «Pide una» de la página de entrar).</span></li>
                <li><span>2</span>Su solicitud aparece aquí y la apruebas.</li>
                <li><span>3</span>Entra y agrega sus propios números, hasta su tope. En «Cambiar» puedes subirlo o asignarle uno sin dueña.</li>
              </ol>
              <p class="ayuda">Cada cuenta ve y maneja solo sus números. El <strong>administrador</strong> ve todas las cuentas y
                todos los números, aprueba solicitudes y cambia topes: dale ese rol solo a quien administre el panel contigo.
                Quitar el acceso cierra sus sesiones de inmediato.</p>
            </section>
          </aside>
        </div>`,
    });
  });

  const target = (req: FastifyRequest): PanelUserRow | undefined => {
    const id = Number((req.params as { id: string }).id);
    return Number.isInteger(id) ? getPanelUser(db, id) : undefined;
  };

  const targetConnection = (req: FastifyRequest): ConnectionRow | undefined => {
    const parsed = ConnectionIdSchema.safeParse((req.params as { conn?: string }).conn);
    const c = parsed.success ? getConnection(db, parsed.data) : undefined;
    return c && !c.archived_at ? c : undefined;
  };

  /** Asigna el número y vuelve a Cuentas, o explica por qué no se pudo. */
  const assign = (req: FastifyRequest, reply: FastifyReply, conn: ConnectionRow | undefined, owner: PanelUserRow | undefined) => {
    if (!conn) return errorPage(ctx, req, reply, 400, 'Ese número ya no existe.');
    if (!owner || owner.status !== 'active') return errorPage(ctx, req, reply, 400, 'Elige una cuenta activa.');
    if (conn.owner_id !== null && conn.owner_id !== owner.id) {
      return errorPage(ctx, req, reply, 400, `«${conn.name}» ya tiene dueña. Quítaselo primero si quieres pasárselo a otra cuenta.`);
    }
    const result: AssignResult = transferNumber(db, ctx.opts.dataDir ?? 'data', conn.id, owner.id);
    if (result.ok) ctx.opts.live.ownerChanged(conn.id);
    if (!result.ok) {
      const text =
        result.reason === 'tope'
          ? `${owner.name} ya tiene ${usageText(result.owned ?? 0, result.max ?? 0)}. Sube su tope para asignarle otro.`
          : 'No se pudo asignar el número.';
      return errorPage(ctx, req, reply, 400, text);
    }
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn.id,
      action: 'asignar_numero',
      detail: { usuario: owner.username },
      at: ctx.now(),
    });
    return reply.redirect(`/cuentas?aviso=numero_asignado#cuenta-${owner.id}`, 303);
  };

  app.post('/cuentas/:id/aprobar', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const u = target(req);
    if (!u || u.status !== 'pending') return reply.redirect('/cuentas', 303);
    const ai = field(req.body, 'ia') === '1';
    db.transaction(() => {
      approvePanelUser(db, u.id, req.user!.id, ctx.now());
      setPanelUserAiAllowed(db, u.id, ai);
    })();
    logPanelAction(db, { userId: req.user!.id, action: 'aprobar_cuenta', detail: { usuario: u.username, ia: ai }, at: ctx.now() });
    return reply.redirect(`/cuentas?aviso=aprobada#cuenta-${u.id}`, 303);
  });

  app.post('/cuentas/:id/rechazar', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const u = target(req);
    if (u && rejectPanelUser(db, u.id)) {
      logPanelAction(db, { userId: req.user!.id, action: 'rechazar_cuenta', detail: { usuario: u.username }, at: ctx.now() });
    }
    return reply.redirect('/cuentas?aviso=rechazada', 303);
  });

  app.post('/cuentas/:id/asignar', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const parsed = ConnectionIdSchema.safeParse(field(req.body, 'numero'));
    const c = parsed.success ? getConnection(db, parsed.data) : undefined;
    return assign(req, reply, c && !c.archived_at ? c : undefined, target(req));
  });

  app.post('/cuentas/numero/:conn/asignar', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const id = Number(field(req.body, 'cuenta'));
    return assign(req, reply, targetConnection(req), Number.isInteger(id) ? getPanelUser(db, id) : undefined);
  });

  app.post('/cuentas/numero/:conn/quitar', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const conn = targetConnection(req);
    if (!conn || conn.owner_id === null) return reply.redirect('/cuentas', 303);
    const owner = getPanelUser(db, conn.owner_id);
    transferNumber(db, ctx.opts.dataDir ?? 'data', conn.id, null);
    ctx.opts.live.ownerChanged(conn.id);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn.id,
      action: 'quitar_numero',
      detail: { usuario: owner?.username ?? null },
      at: ctx.now(),
    });
    return reply.redirect(`/cuentas?aviso=numero_quitado#cuenta-${conn.owner_id}`, 303);
  });

  app.post('/cuentas/:id/tope', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const u = target(req);
    if (!u || u.status === 'pending') return reply.redirect('/cuentas', 303);
    const raw = field(req.body, 'tope').trim();
    const max = /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
    const result = setMaxConnections(db, u.id, max);
    if (!result.ok) {
      const text =
        result.reason === 'bajo_uso'
          ? `${u.name} ya tiene ${result.owned} ${result.owned === 1 ? 'número' : 'números'}: el tope no puede ser menor. Quítale alguno primero.`
          : `El tope tiene que ser un número entre 0 y ${MAX_CONNECTIONS_LIMIT}.`;
      return errorPage(ctx, req, reply, 400, text);
    }
    logPanelAction(db, { userId: req.user!.id, action: 'cambiar_tope', detail: { usuario: u.username, tope: max }, at: ctx.now() });
    return reply.redirect(`/cuentas?aviso=tope#cuenta-${u.id}`, 303);
  });

  app.post('/cuentas/:id/ia', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const u = target(req);
    if (!u || u.status === 'pending') return reply.redirect('/cuentas', 303);
    const allowed = field(req.body, 'permitir') === '1';
    setPanelUserAiAllowed(db, u.id, allowed);
    logPanelAction(db, { userId: req.user!.id, action: 'ia_permiso', detail: { usuario: u.username, permitir: allowed }, at: ctx.now() });
    return reply.redirect(`/cuentas?aviso=${allowed ? 'ia_permitida' : 'ia_sin_permiso'}#cuenta-${u.id}`, 303);
  });

  for (const [action, admin] of [['hacer-admin', true], ['quitar-admin', false]] as const) {
    app.post(`/cuentas/:id/${action}`, (req, reply) => {
      if (!adminOnly(req, reply)) return reply;
      const u = target(req);
      if (!u || u.status === 'pending' || u.id === req.user!.id) return reply.redirect('/cuentas', 303);
      setPanelUserAdmin(db, u.id, admin);
      logPanelAction(db, { userId: req.user!.id, action: admin ? 'hacer_admin' : 'quitar_admin', detail: { usuario: u.username }, at: ctx.now() });
      return reply.redirect(`/cuentas?aviso=${admin ? 'admin' : 'no_admin'}#cuenta-${u.id}`, 303);
    });
  }

  for (const [action, status] of [['desactivar', 'disabled'], ['activar', 'active']] as const) {
    app.post(`/cuentas/:id/${action}`, (req, reply) => {
      if (!adminOnly(req, reply)) return reply;
      const u = target(req);
      if (!u || u.status === 'pending' || u.id === req.user!.id) return reply.redirect('/cuentas', 303);
      setPanelUserStatus(db, u.id, status);
      logPanelAction(db, { userId: req.user!.id, action: `${action}_cuenta`, detail: { usuario: u.username }, at: ctx.now() });
      return reply.redirect(`/cuentas?aviso=${status === 'disabled' ? 'desactivada' : 'activada'}#cuenta-${u.id}`, 303);
    });
  }
}
