import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { isAdmin } from '../../db/repos/panel-users.js';
import { validAppSecret } from '../../whatsapp/cloud/app-config.js';
import { field, type PanelContext } from '../context.js';
import { fmtDateTime, html } from '../html.js';
import { icon } from '../icons.js';
import { csrfField } from '../layout.js';
import { errorPage } from '../server.js';
import { META_WEBHOOK_PATH } from './meta-webhook.js';

/**
 * «Conexión con Meta» (solo administradora): lo que se configura una vez en la app de Meta para que lleguen
 * los mensajes de los números por la API oficial (URL del webhook, token de verificación y App Secret), y
 * si el webhook está funcionando. Existe solo en el bot real (con webhook).
 */
export function metaAppRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const webhook = ctx.opts.metaWebhook;
  if (!webhook) return;
  const meta = webhook.app;

  const adminOnly = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (isAdmin(req.user)) return true;
    void errorPage(ctx, req, reply, 404, 'Esta página no existe o no tienes acceso.');
    return false;
  };

  const page = (req: FastifyRequest, reply: FastifyReply, o: { error?: string } = {}) => {
    const csrf = req.session!.csrf_token;
    const env = meta.fromEnv();
    const secret = meta.appSecret();
    const token = meta.verifyToken() ?? '';
    const url = `${req.protocol}://${req.host}${META_WEBHOOK_PATH}`;
    const s = meta.stats;
    const when = (d: Date | null, none: string) => (d ? fmtDateTime(d) : none);
    const estado = (ok: boolean, text: string) =>
      html`<li class="${ok ? 'ok' : 'falta'}">${icon(ok ? 'check' : 'alerta')}<span>${text}</span></li>`;
    return ctx.render(req, reply, {
      title: 'Conexión con Meta',
      body: html`<div class="encabezado"><h1>Conexión con Meta</h1></div>
        <p class="sutil">Se configura una sola vez, para todos los números por la API oficial de WhatsApp. Sin esto, el bot puede
          enviar, pero no le llegan los mensajes de las clientas.</p>
        ${o.error ? html`<p class="aviso aviso-error" role="alert">${o.error}</p>` : ''}
        <section class="tarjeta meta-estado">
          <h2>Estado</h2>
          <ul class="lista-estado">
            ${estado(Boolean(secret), secret ? 'App Secret guardado.' : 'Falta el App Secret (paso 3).')}
            ${estado(Boolean(s.verifiedAt), `Meta verificó la dirección del webhook: ${when(s.verifiedAt, 'todavía no, desde que arrancó el bot')}.`)}
            ${estado(Boolean(s.lastDeliveryAt), `Último aviso recibido de Meta: ${when(s.lastDeliveryAt, 'ninguno desde que arrancó el bot')}.`)}
            ${s.rejected
              ? estado(false, `${s.rejected} aviso(s) rechazado(s) por firma inválida (el último: ${when(s.lastRejectedAt, '—')}): el App Secret no es el de la app que configuraste en Meta.`)
              : ''}
          </ul>
          ${req.protocol !== 'https'
            ? html`<p class="aviso aviso-info">Meta solo acepta direcciones con https: esto funciona en el servidor, no en tu computador.</p>`
            : ''}
        </section>
        <section class="tarjeta">
          <h2>Pasos en Meta</h2>
          <ol class="pasos-solicitud">
            <li><span>1</span><span>En <strong>developers.facebook.com</strong> › Mis apps › tu app › WhatsApp › <strong>Configuración</strong> ›
              Webhook › Editar, pega estos dos datos y guarda (Meta los revisa en ese momento):
              <label>URL de devolución de llamada <input readonly value="${url}" class="copiable"></label>
              <label>Token de verificación <input readonly value="${token}" class="copiable"></label></span></li>
            <li><span>2</span><span>Ahí mismo, en «Campos del webhook», activa (suscribe) <code>messages</code>.</span></li>
            <li><span>3</span><span>En la app › Configuración de la app › <strong>Básica</strong> › «Clave secreta de la app» › Mostrar: cópiala y
              pégala abajo.</span></li>
            <li><span>4</span><span>Cuando todo esté listo, deja la app en modo <strong>Activo</strong> (arriba en la página de la app): en
              modo de desarrollo Meta no manda los mensajes reales.</span></li>
            <li><span>5</span><span>Agrega cada número en «Números» › «API oficial de WhatsApp», con el identificador de la cuenta de
              WhatsApp Business: así el panel suscribe tu app a esa cuenta.</span></li>
          </ol>
        </section>
        <section class="tarjeta">
          <h2>App Secret</h2>
          ${env.appSecret
            ? html`<p>Está definido en el archivo <code>.env</code> del servidor (<code>META_APP_SECRET</code>); para cambiarlo, edita ese archivo.</p>`
            : html`<form method="post" action="/meta/app-secret" class="formulario">${csrfField(csrf)}
                <label>Clave secreta de la app <input name="app_secret" type="password" required autocomplete="off" spellcheck="false"
                  placeholder="${secret ? 'Guardada: escribe otra solo si cambió' : '32 letras y números'}"></label>
                <button class="primario">Guardar</button>
                <p class="sutil">Queda solo en el servidor (<code>data/meta-app.json</code>), nunca en la base ni a la vista.</p>
              </form>`}
        </section>
        <section class="tarjeta">
          <h2>Token de verificación</h2>
          ${env.verifyToken
            ? html`<p>Está definido en el archivo <code>.env</code> del servidor (<code>META_VERIFY_TOKEN</code>).</p>`
            : html`<form method="post" action="/meta/token-nuevo">${csrfField(csrf)}
                <p class="sutil">Lo creó el bot al azar. Si generas otro, tienes que pegarlo de nuevo en Meta (paso 1).</p>
                <button>Generar otro token</button></form>`}
        </section>`,
    });
  };

  app.get('/meta', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    return page(req, reply);
  });

  app.post('/meta/app-secret', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    if (meta.fromEnv().appSecret) return reply.redirect('/meta', 303);
    const secret = field(req.body, 'app_secret').trim();
    if (!validAppSecret(secret)) {
      reply.code(400);
      return page(req, reply, { error: 'La clave secreta de la app tiene 32 letras (a–f) y números. Cópiala de nuevo desde Meta.' });
    }
    meta.saveAppSecret(secret.toLowerCase());
    logPanelAction(ctx.db, { userId: req.user!.id, connectionId: null, action: 'meta_app_secret', at: ctx.now() });
    return reply.redirect('/meta?aviso=meta_guardado', 303);
  });

  app.post('/meta/token-nuevo', (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    if (meta.fromEnv().verifyToken) return reply.redirect('/meta', 303);
    meta.newVerifyToken();
    logPanelAction(ctx.db, { userId: req.user!.id, connectionId: null, action: 'meta_token_nuevo', at: ctx.now() });
    return reply.redirect('/meta?aviso=meta_token_nuevo', 303);
  });
}
