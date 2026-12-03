import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { listConnections } from '../../db/repos/connections.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import {
  approvePanelUser,
  getPanelUser,
  listPanelUsers,
  type PanelUserRow,
  rejectPanelUser,
  setPanelUserStatus,
  setUserConnections,
  userConnectionIds,
} from '../../db/repos/panel-users.js';
import { field, fields, type PanelContext } from '../context.js';
import { avatar } from '../cards.js';
import { fmtShort, html } from '../html.js';
import { icon } from '../icons.js';
import { connectionMark, csrfField } from '../layout.js';
import { errorPage } from '../server.js';

/**
 * Cuentas: solicitudes pendientes (aprobar eligiendo conexiones, o rechazar) y acceso de las
 * cuentas activas. Solo para quien ve todas las conexiones (la dueña).
 */
export function accountRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  const ownerOnly = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (req.user?.all_connections) return true;
    void errorPage(ctx, req, reply, 404, 'Esta página no existe o no tienes acceso.');
    return false;
  };

  /** Casillas de acceso como chips: "Todas" (también administra cuentas) o conexiones sueltas. */
  const accessChoices = (u: PanelUserRow) => {
    const current = new Set(userConnectionIds(db, u));
    const all = u.all_connections === 1;
    return html`<fieldset class="elegir-acceso">
      <legend>Puede ver</legend>
      <div class="chips-acceso">
        <label class="chip-acceso chip-todas"><input type="checkbox" name="todas" value="1" ${all ? 'checked' : ''}>
          ${icon('cuentas')}<span>Todas las conexiones <small>también aprueba cuentas</small></span></label>
        ${listConnections(db).map(
          (c) => html`<label class="chip-acceso"><input type="checkbox" name="conexion" value="${c.id}"
            ${!all && current.has(c.id) ? 'checked' : ''}>${connectionMark(c)}<span>${c.name}</span></label>`,
        )}
      </div>
    </fieldset>`;
  };

  /** Lo que ve una cuenta, como chips de solo lectura. */
  const accessSummary = (u: PanelUserRow) => {
    if (u.all_connections) return html`<span class="chip-leer">${icon('cuentas')} Todas · administra cuentas</span>`;
    const ids = new Set(userConnectionIds(db, u));
    const conns = listConnections(db).filter((c) => ids.has(c.id));
    if (conns.length === 0) return html`<span class="sutil">Ninguna conexión</span>`;
    return conns.map((c) => html`<span class="chip-leer">${connectionMark(c)}${c.name}</span>`);
  };

  const readAccess = (body: unknown): { all: boolean; connectionIds: string[] } | null => {
    const all = field(body, 'todas') === '1';
    const valid = new Set(listConnections(db).map((c) => c.id));
    const connectionIds = fields(body, 'conexion').filter((id) => valid.has(id));
    if (!all && connectionIds.length === 0) return null;
    return { all, connectionIds: all ? [] : connectionIds };
  };

  app.get('/cuentas', (req, reply) => {
    if (!ownerOnly(req, reply)) return reply;
    const csrf = req.session!.csrf_token;
    const now = ctx.now();
    const pending = listPanelUsers(db, 'pending');
    const others = listPanelUsers(db).filter((u) => u.status !== 'pending');
    const activeCount = others.filter((u) => u.status === 'active').length;
    return ctx.render(req, reply, {
      title: 'Cuentas',
      body: html`<div class="encabezado">
          <h1>Cuentas</h1>
          <span class="sutil">${activeCount} ${activeCount === 1 ? 'cuenta activa' : 'cuentas activas'}${pending.length
            ? ` · ${pending.length} ${pending.length === 1 ? 'solicitud pendiente' : 'solicitudes pendientes'}`
            : ''}</span>
        </div>
        <div class="columnas columnas-editor">
          <div>
            <section class="tarjeta">
              <h2 class="titulo-con-contador">Solicitudes pendientes ${pending.length ? html`<span class="contador">${pending.length}</span>` : ''}</h2>
              ${pending.length === 0
                ? html`<p class="vacio">No hay solicitudes por revisar.</p>`
                : pending.map(
                    (u) => html`<article class="solicitud" id="solicitud-${u.id}">
                      <form method="post" action="/cuentas/${u.id}/aprobar">
                        ${csrfField(csrf)}
                        <header class="persona">
                          ${avatar(u.name, `u${u.id}`, 'grande')}
                          <span><strong>${u.name}</strong><small>@${u.username} · pidió acceso ${fmtShort(u.created_at, now)}</small></span>
                        </header>
                        ${u.request_note ? html`<blockquote>${u.request_note}</blockquote>` : ''}
                        ${accessChoices(u)}
                        <div class="solicitud-acciones">
                          <button class="peligro" formaction="/cuentas/${u.id}/rechazar">Rechazar</button>
                          <button class="primario">${icon('check')} Aprobar</button>
                        </div>
                      </form>
                    </article>`,
                  )}
            </section>
            <section class="tarjeta">
              <h2>Cuentas</h2>
              <ul class="cuentas-lista">
              ${others.map((u) => {
                const self = u.id === req.user!.id;
                const off = u.status === 'disabled';
                return html`<li class="cuenta${off ? ' cuenta-apagada' : ''}" id="cuenta-${u.id}">
                  <div class="cuenta-fila">
                    <header class="persona">
                      ${avatar(u.name, `u${u.id}`)}
                      <span><strong>${u.name}${self ? html` <span class="etiqueta">tú</span>` : ''}${off
                        ? html` <span class="etiqueta etiqueta-gris">sin acceso</span>`
                        : ''}</strong>
                        <small>@${u.username} · ${u.last_login_at ? `último ingreso ${fmtShort(u.last_login_at, now)}` : 'nunca ha entrado'}</small></span>
                    </header>
                    <div class="cuenta-acceso">${accessSummary(u)}</div>
                  </div>
                  ${self
                    ? ''
                    : html`<details class="cuenta-cambiar"><summary>Cambiar</summary>
                        <form method="post" action="/cuentas/${u.id}/acceso">
                          ${csrfField(csrf)}${accessChoices(u)}
                          <div class="solicitud-acciones">
                            <button class="${off ? '' : 'peligro'}" formaction="/cuentas/${u.id}/${off ? 'activar' : 'desactivar'}">
                              ${off ? 'Devolver acceso' : 'Quitar acceso al panel'}</button>
                            <button class="primario">Guardar acceso</button>
                          </div>
                        </form>
                      </details>`}
                </li>`;
              })}
              </ul>
            </section>
          </div>
          <aside class="lateral">
            <section class="tarjeta">
              <h2>Cómo se agrega a alguien</h2>
              <ol class="pasos-solicitud">
                <li><span>1</span><span>La persona pide una cuenta en <code>/registro</code> (el enlace «Pide una» de la página de entrar).</span></li>
                <li><span>2</span>Su solicitud aparece aquí.</li>
                <li><span>3</span>Eliges qué conexiones puede ver y la apruebas.</li>
              </ol>
              <p class="ayuda">«Todas las conexiones» también deja aprobar cuentas: dáselo solo a quien administre el panel contigo.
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

  app.post('/cuentas/:id/aprobar', (req, reply) => {
    if (!ownerOnly(req, reply)) return reply;
    const u = target(req);
    if (!u || u.status !== 'pending') return reply.redirect('/cuentas', 303);
    const access = readAccess(req.body);
    if (!access) return errorPage(ctx, req, reply, 400, 'Elige al menos una conexión (o "Todas") antes de aprobar.');
    approvePanelUser(db, u.id, req.user!.id, access, ctx.now());
    logPanelAction(db, { userId: req.user!.id, action: 'aprobar_cuenta', detail: { usuario: u.username, ...access }, at: ctx.now() });
    return reply.redirect('/cuentas?aviso=aprobada', 303);
  });

  app.post('/cuentas/:id/rechazar', (req, reply) => {
    if (!ownerOnly(req, reply)) return reply;
    const u = target(req);
    if (u && rejectPanelUser(db, u.id)) {
      logPanelAction(db, { userId: req.user!.id, action: 'rechazar_cuenta', detail: { usuario: u.username }, at: ctx.now() });
    }
    return reply.redirect('/cuentas?aviso=rechazada', 303);
  });

  app.post('/cuentas/:id/acceso', (req, reply) => {
    if (!ownerOnly(req, reply)) return reply;
    const u = target(req);
    if (!u || u.status === 'pending' || u.id === req.user!.id) return reply.redirect('/cuentas', 303);
    const access = readAccess(req.body);
    if (!access) return errorPage(ctx, req, reply, 400, 'Elige al menos una conexión (o "Todas").');
    setUserConnections(db, u.id, access);
    logPanelAction(db, { userId: req.user!.id, action: 'cambiar_acceso', detail: { usuario: u.username, ...access }, at: ctx.now() });
    return reply.redirect('/cuentas?aviso=acceso', 303);
  });

  for (const [action, status] of [['desactivar', 'disabled'], ['activar', 'active']] as const) {
    app.post(`/cuentas/:id/${action}`, (req, reply) => {
      if (!ownerOnly(req, reply)) return reply;
      const u = target(req);
      if (!u || u.status === 'pending' || u.id === req.user!.id) return reply.redirect('/cuentas', 303);
      setPanelUserStatus(db, u.id, status);
      logPanelAction(db, { userId: req.user!.id, action: `${action}_cuenta`, detail: { usuario: u.username }, at: ctx.now() });
      return reply.redirect(`/cuentas?aviso=${status === 'disabled' ? 'desactivada' : 'activada'}`, 303);
    });
  }
}
