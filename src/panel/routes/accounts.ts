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
import { fmtDateTime, html } from '../html.js';
import { csrfField } from '../layout.js';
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

  const accessForm = (u: PanelUserRow, csrf: string, action: string, button: string) => {
    const conns = listConnections(db);
    const current = new Set(userConnectionIds(db, u));
    const all = u.all_connections === 1;
    return html`<form method="post" action="${action}" class="acceso-conexiones">
      ${csrfField(csrf)}
      <fieldset>
        <legend>Puede ver</legend>
        <label class="check"><input type="checkbox" name="todas" value="1" ${all ? 'checked' : ''}>
          Todas las conexiones (también aprueba cuentas)</label>
        ${conns.map(
          (c) => html`<label class="check"><input type="checkbox" name="conexion" value="${c.id}"
            ${!all && current.has(c.id) ? 'checked' : ''}> ${c.name} <small>(${c.id})</small></label>`,
        )}
      </fieldset>
      <button class="primario">${button}</button>
    </form>`;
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
    const pending = listPanelUsers(db, 'pending');
    const others = listPanelUsers(db).filter((u) => u.status !== 'pending');
    return ctx.render(req, reply, {
      title: 'Cuentas',
      body: html`<h1>Cuentas del panel</h1>
        <section class="tarjeta">
          <h2>Solicitudes pendientes</h2>
          ${pending.length === 0
            ? html`<p class="vacio">No hay solicitudes. Quien necesite entrar puede pedir una cuenta en
                <code>/registro</code>; aparecerá aquí para que la apruebes.</p>`
            : pending.map(
                (u) => html`<article class="solicitud" id="solicitud-${u.id}">
                  <header><strong>${u.name}</strong> <span class="sutil">usuario «${u.username}» · pedida el
                    ${fmtDateTime(u.created_at)}</span></header>
                  ${u.request_note ? html`<blockquote>${u.request_note}</blockquote>` : ''}
                  <div class="fila-acciones">
                    ${accessForm(u, csrf, `/cuentas/${u.id}/aprobar`, 'Aprobar')}
                    <form method="post" action="/cuentas/${u.id}/rechazar">${csrfField(csrf)}
                      <button class="peligro">Rechazar</button></form>
                  </div>
                </article>`,
              )}
        </section>
        <section class="tarjeta">
          <h2>Cuentas</h2>
          <div class="tabla-scroll"><table>
            <thead><tr><th>Nombre</th><th>Usuario</th><th>Puede ver</th><th>Último ingreso</th><th></th></tr></thead>
            <tbody>
            ${others.map((u) => {
              const self = u.id === req.user!.id;
              return html`<tr>
                <td>${u.name}${u.status === 'disabled' ? html` <span class="etiqueta etiqueta-gris">desactivada</span>` : ''}</td>
                <td>${u.username}</td>
                <td>${u.all_connections ? 'todas' : userConnectionIds(db, u).join(', ') || '—'}</td>
                <td>${fmtDateTime(u.last_login_at)}</td>
                <td>${self
                  ? html`<span class="sutil">tú</span>`
                  : html`<details><summary>Cambiar</summary>
                      ${accessForm(u, csrf, `/cuentas/${u.id}/acceso`, 'Guardar acceso')}
                      <form method="post" action="/cuentas/${u.id}/${u.status === 'active' ? 'desactivar' : 'activar'}">
                        ${csrfField(csrf)}<button class="${u.status === 'active' ? 'peligro' : ''}">
                        ${u.status === 'active' ? 'Quitar acceso al panel' : 'Devolver acceso'}</button></form>
                    </details>`}</td>
              </tr>`;
            })}
            </tbody>
          </table></div>
        </section>`,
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
