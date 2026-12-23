import type { FastifyInstance } from 'fastify';
import {
  deletePushEndpoint, getPushPrefs, listPushSubscriptions, PUSH_KINDS, type PushKind, savePushSubscription, setPushPrefs,
} from '../../db/repos/push.js';
import { sendToAll } from '../../push/watcher.js';
import { field, fields, type PanelContext } from '../context.js';
import { html } from '../html.js';
import { icon } from '../icons.js';
import { APP_NAME, csrfField } from '../layout.js';

const KIND_LABEL: Record<PushKind, { label: string; help: string }> = {
  venta: { label: 'Venta nueva', help: 'Para que le pongas «Pagado» en WhatsApp Business: Meta solo la cuenta si la pones tú (números por QR).' },
  espera: { label: 'Alguien te espera', help: 'Te toca responder a ti, no al bot.' },
  comprobante: { label: 'Comprobante por revisar', help: 'El bot no pudo confirmarlo solo.' },
  vencer: { label: 'Por vencer', help: 'Quedan menos de 4 h para escribirle (solo números por la API oficial).' },
  desconectado: { label: 'Número desconectado', help: 'Lleva más de 5 minutos sin conexión.' },
};

/** Servicios de notificaciones de los navegadores: el servidor no le envía nada a ninguna otra dirección. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

function validEndpoint(raw: string): boolean {
  if (raw.length > 1000) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

/** Notificaciones de la cuenta: qué recibir y en qué teléfonos (cada uno se activa desde ese mismo teléfono). */
export function notificationRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const push = ctx.opts.push;
  if (!push) return;

  app.get('/notificaciones', (req, reply) => {
    const prefs = getPushPrefs(db, req.user!.id);
    const csrf = csrfField(req.session!.csrf_token);
    return ctx.render(req, reply, {
      title: 'Notificaciones',
      back: true,
      body: html`<p class="volver"><a href="/">${icon('volver')} Números</a></p>
        <div class="encabezado"><h1>Notificaciones</h1></div>
        <div class="numero-pagina">
          <section class="tarjeta" id="este-equipo">
            <h2>En este teléfono</h2>
            <div data-push-estado="apagado" hidden><p>Están apagadas.</p><button type="button" class="primario" data-push="activar">Activar</button></div>
            <div data-push-estado="encendido" hidden><p class="tono-ok">Están activadas.</p>
              <p class="ajuste-acciones"><button type="button" data-push="probar">Enviar una de prueba</button>
                <button type="button" data-push="desactivar">Desactivar</button></p></div>
            <div data-push-estado="bloqueado" hidden><p>Están bloqueadas para ${APP_NAME}. Permítelas en los ajustes del teléfono o del navegador y vuelve aquí.</p></div>
            <div data-push-estado="sin-soporte" hidden><p>Este navegador no las permite. En iPhone, agrega ${APP_NAME} a la pantalla de inicio
              (Compartir › Agregar a inicio) y ábrela desde su ícono.</p></div>
            <p class="aviso aviso-info" role="status" data-push-mensaje hidden></p>
          </section>
          <section class="tarjeta">
            <h2>Qué recibir</h2>
            <form method="post" action="/notificaciones/preferencias" class="formulario">${csrf}
              ${PUSH_KINDS.map(
                (k) => html`<label class="casilla"><input type="checkbox" name="tipo" value="${k}" ${prefs.off.includes(k) ? '' : html`checked`}>
                  <span>${KIND_LABEL[k].label}<small>${KIND_LABEL[k].help}</small></span></label>`,
              )}
              <label class="casilla"><input type="checkbox" name="ocultar" value="1" ${prefs.hideNames ? html`checked` : ''}>
                <span>Ocultar los nombres<small>Lo que te escriben no se muestra nunca.</small></span></label>
              <button class="primario">Guardar</button>
            </form>
          </section>
        </div>`,
    });
  });

  app.post('/notificaciones/preferencias', (req, reply) => {
    const on = fields(req.body, 'tipo');
    setPushPrefs(db, req.user!.id, { off: PUSH_KINDS.filter((k) => !on.includes(k)), hideNames: field(req.body, 'ocultar') === '1' });
    return reply.redirect('/notificaciones?aviso=notificaciones_guardadas', 303);
  });

  // Las tres siguientes las llama el script de la app (APP_JS), no un formulario.
  app.post('/notificaciones/dispositivo', (req, reply) => {
    const endpoint = field(req.body, 'endpoint');
    const p256dh = field(req.body, 'p256dh');
    const auth = field(req.body, 'auth');
    if (!validEndpoint(endpoint) || !/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,40}$/.test(auth)) return reply.code(400).send('Suscripción inválida');
    savePushSubscription(db, {
      endpoint, p256dh, auth,
      // Apple y Google piden una dirección de contacto https o mailto.
      subject: ctx.opts.https ? `https://${req.headers.host}` : 'mailto:panel@example.com',
      userId: req.user!.id,
      sessionHash: req.session!.token_hash,
      at: ctx.now(),
    });
    return reply.code(204).send();
  });

  app.post('/notificaciones/quitar', (req, reply) => {
    deletePushEndpoint(db, req.user!.id, field(req.body, 'endpoint'));
    return reply.code(204).send();
  });

  app.post('/notificaciones/probar', async (req, reply) => {
    const subs = listPushSubscriptions(db, ctx.now(), req.user!.id).filter((s) => s.endpoint === field(req.body, 'endpoint'));
    const results = await sendToAll(db, push, subs, { title: APP_NAME, body: 'Las notificaciones funcionan.', url: '/notificaciones', tag: 'prueba' });
    return reply.code(results.includes('ok') ? 204 : 502).send();
  });
}
