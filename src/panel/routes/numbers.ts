import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { archiveConnection, getConnection } from '../../db/repos/connections.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { countOwnedConnections, createNumberFor } from '../../db/repos/panel-users.js';
import { ensureLocalConfig, FlowConfigError } from '../../flows/loader.js';
import { field, type PanelContext } from '../context.js';
import { html } from '../html.js';
import { icon } from '../icons.js';
import { connectionMark, csrfField } from '../layout.js';
import { errorPage } from '../server.js';
import { usageText } from './accounts.js';
import { cloudInfo, removeCloudCredentials } from '../../whatsapp/cloud/credentials.js';
import { linkPhone } from '../../whatsapp/jid.js';
import { newCloudForm } from './cloud.js';
import { requireConnection } from './connections.js';

/** Nombre visible de un número: 1 a 40 caracteres, con al menos una letra o número. */
export function validNumberName(raw: string): string | null {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (name.length === 0 || name.length > 40 || !/[\p{L}\p{N}]/u.test(name)) return null;
  return name;
}

/**
 * Números desde el panel: agregar (queda de la cuenta que lo crea, dentro de su tope), encender
 * (muestra el QR), desvincular WhatsApp y eliminar. En panel:demo, además, simular el escaneo.
 */
export function numberRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const dataDir = ctx.opts.dataDir ?? 'data';

  /** Enciende el número; si no puede, explica por qué (p. ej. su config.json tiene un error). */
  const startOrExplain = async (req: FastifyRequest, reply: FastifyReply, conn: string): Promise<boolean> => {
    try {
      await ctx.opts.live.start(conn);
      return true;
    } catch (err) {
      ctx.opts.log.error({ err, connectionId: conn }, 'no se pudo encender el número');
      const detail = err instanceof FlowConfigError ? ` Falta corregir: ${err.problems.join(' · ')}` : ' El detalle quedó en el log.';
      void errorPage(ctx, req, reply, 500, `No se pudo encender el número.${detail}`);
      return false;
    }
  };

  const newForm = (req: FastifyRequest, reply: FastifyReply, o: { error?: string; name?: string } = {}) => {
    const user = req.user!;
    const owned = countOwnedConnections(db, user.id);
    const full = owned >= user.max_connections;
    return ctx.render(req, reply, {
      title: 'Agregar número',
      body: html`<p class="volver"><a href="/">${icon('volver')} Números</a></p>
        <div class="acceso acceso-ancho agregar-numero">
          <section class="tarjeta acceso-tarjeta">
            <h1>Agregar un número</h1>
            <p class="sutil uso-texto">Tienes ${usageText(owned, user.max_connections)}.</p>
            ${full
              ? html`<p class="aviso aviso-info" role="status">Llegaste a tu tope de números. Para agregar otro, elimina uno que ya no uses
                  o pídele a la administradora que suba tu tope.</p>`
              : html`<ol class="pasos-solicitud">
                    <li><span>1</span>Le pones un nombre para reconocerlo (por ejemplo, «Ventas tejido»).</li>
                    <li><span>2</span>Aparece un código QR en la página del número. Si estás en el mismo teléfono, pide ahí un código para escribir.</li>
                    <li><span>3</span><span>En el teléfono: WhatsApp › Dispositivos vinculados › Vincular un dispositivo, y escaneas o escribes el código.</span></li>
                  </ol>
                  ${o.error ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${o.error}</p>` : ''}
                  <form method="post" action="/numeros/nuevo" class="formulario">
                    ${csrfField(req.session!.csrf_token)}
                    <label>Nombre del número <input name="nombre" required maxlength="40" value="${o.name ?? ''}"
                      placeholder="Ej.: Ventas tejido" autocomplete="off"></label>
                    <button class="primario ancho-completo">${icon('mas')} Agregar número</button>
                  </form>
                  <p class="acceso-pie">Parte sin flujos: no responde a nadie hasta que le crees uno.</p>
                  ${ctx.opts.cloudVerifier
                    ? html`<details class="agregar-api">
                        <summary>O conéctalo por la <strong>API oficial de WhatsApp</strong> (sin QR)</summary>
                        <p class="sutil">Sin riesgo de bloqueo por conectar un bot por QR. Necesitas una app en Meta con WhatsApp.</p>
                        ${newCloudForm(req)}
                      </details>`
                    : ''}`}
          </section>
        </div>`,
    });
  };

  app.get('/numeros/nuevo', (req, reply) => newForm(req, reply));

  app.post('/numeros/nuevo', async (req, reply) => {
    const raw = field(req.body, 'nombre');
    const name = validNumberName(raw);
    if (!name) {
      reply.code(400);
      return newForm(req, reply, { error: 'Escribe un nombre de hasta 40 caracteres, con letras o números.', name: raw });
    }
    const result = createNumberFor(db, req.user!.id, name);
    if (!result.ok) {
      reply.code(400);
      return newForm(req, reply, { name: raw });
    }
    ensureLocalConfig(dataDir, result.id);
    logPanelAction(db, { userId: req.user!.id, connectionId: result.id, action: 'crear_numero', detail: { nombre: name }, at: ctx.now() });
    if (!(await startOrExplain(req, reply, result.id))) return reply;
    return reply.redirect(`/c/${result.id}/numero?aviso=numero_creado`, 303);
  });

  app.post('/c/:conn/conectar', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    ensureLocalConfig(dataDir, conn);
    if (!(await startOrExplain(req, reply, conn))) return reply;
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'conectar_numero', at: ctx.now() });
    return reply.redirect(`/c/${conn}/numero?aviso=conectando`, 303);
  });

  const codeForm = (req: FastifyRequest, reply: FastifyReply, conn: string, o: { error?: string; phone?: string } = {}) =>
    ctx.render(req, reply, {
      title: 'Vincular con un código',
      current: { id: conn, section: 'numero' },
      body: html`<p class="volver"><a href="/c/${conn}/numero">${icon('volver')} Número</a></p>
        <div class="acceso acceso-ancho">
          <section class="tarjeta acceso-tarjeta">
            <h1>Vincular con un código</h1>
            ${o.error ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${o.error}</p>` : ''}
            <form method="post" action="/c/${conn}/codigo" class="formulario">
              ${csrfField(req.session!.csrf_token)}
              <label>Teléfono de WhatsApp que vas a vincular <input name="telefono" type="tel" inputmode="tel" autocomplete="tel" required
                maxlength="30" value="${o.phone ?? ''}" placeholder="+56 9 1234 5678">
                <small>Con el código del país (+56 para Chile).</small></label>
              <button class="primario ancho-completo">Pedir código</button>
            </form>
          </section>
        </div>`,
    });

  app.get('/c/:conn/codigo', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    // Ya vinculado, apagado o por la API: la página del número dice qué hacer.
    if (ctx.opts.live.status(conn) !== 'qr') return reply.redirect(`/c/${conn}/numero`, 303);
    const phone = ctx.opts.live.pairing(conn)?.phone;
    return codeForm(req, reply, conn, phone ? { phone: `+${phone}` } : {});
  });

  app.post('/c/:conn/codigo', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const raw = field(req.body, 'telefono');
    const phone = linkPhone(raw);
    if (!phone) {
      reply.code(400);
      return codeForm(req, reply, conn, { phone: raw, error: 'Escribe el teléfono completo, con el código del país.' });
    }
    if (!(await ctx.opts.live.requestPairing(conn, phone))) {
      reply.code(503);
      return codeForm(req, reply, conn, { phone: raw, error: 'WhatsApp no entregó el código. Espera unos segundos e intenta de nuevo.' });
    }
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'pedir_codigo_vinculacion', at: ctx.now() });
    return reply.redirect(`/c/${conn}/numero`, 303);
  });

  /** Página de confirmación (sin scripts: un segundo paso con su propio botón). */
  const confirmPage = (
    req: FastifyRequest,
    reply: FastifyReply,
    conn: string,
    o: { title: string; points: string[]; action: string; button: string },
  ) => {
    const c = getConnection(db, conn)!;
    return ctx.render(req, reply, {
      title: o.title,
      current: { id: conn, section: 'numero' },
      body: html`<p class="volver"><a href="/c/${conn}/numero">${icon('volver')} Número</a></p>
        <section class="tarjeta confirmar">
          <h1>${o.title}</h1>
          <p class="persona">${connectionMark(c, 'grande')}<span><strong>${c.name}</strong>
            <small>${c.self_phone ? `+${c.self_phone}` : 'sin teléfono vinculado'}</small></span></p>
          <ul class="confirmar-lista">${o.points.map((p) => html`<li>${p}</li>`)}</ul>
          <form method="post" action="${o.action}" class="solicitud-acciones">
            ${csrfField(req.session!.csrf_token)}
            <a class="boton" href="/c/${conn}/numero">Cancelar</a>
            <button class="peligro">${o.button}</button>
          </form>
        </section>`,
    });
  };

  app.get('/c/:conn/desvincular', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    if (cloudInfo(dataDir, conn).cloud) {
      return confirmPage(req, reply, conn, {
        title: 'Desconectar de la API oficial',
        points: [
          'El bot deja de responder en este número y se borra el token guardado en el servidor.',
          'El número sigue en tu cuenta de Meta; las conversaciones, pagos y flujos quedan guardados.',
          'Después puedes volver a conectarlo por la API (con un token) o por QR.',
        ],
        action: `/c/${conn}/desvincular`,
        button: 'Sí, desconectar',
      });
    }
    return confirmPage(req, reply, conn, {
      title: 'Desvincular WhatsApp',
      points: [
        'Se cierra la sesión: el teléfono deja de tener este dispositivo vinculado y el bot deja de responder.',
        'Las conversaciones, pagos y flujos quedan guardados.',
        'Después puedes vincular este u otro teléfono con «Conectar» (con un QR o un código nuevo).',
      ],
      action: `/c/${conn}/desvincular`,
      button: 'Sí, desvincular',
    });
  });

  app.post('/c/:conn/desvincular', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const cloud = cloudInfo(dataDir, conn).cloud;
    await ctx.opts.live.unlink(conn);
    if (cloud) removeCloudCredentials(dataDir, conn);
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: cloud ? 'desconectar_api_oficial' : 'desvincular_numero', at: ctx.now() });
    return reply.redirect(`/c/${conn}/numero?aviso=${cloud ? 'api_desconectada' : 'desvinculado'}`, 303);
  });

  app.get('/c/:conn/eliminar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return confirmPage(req, reply, conn, {
      title: 'Eliminar número',
      points: [
        'Se cierra la sesión de WhatsApp y se cancelan los envíos programados.',
        'El número desaparece del panel y libera un lugar en tu tope.',
        'Sus conversaciones y pagos quedan guardados para el historial.',
      ],
      action: `/c/${conn}/eliminar`,
      button: 'Sí, eliminar número',
    });
  });

  app.post('/c/:conn/eliminar', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    await ctx.opts.live.unlink(conn);
    removeCloudCredentials(dataDir, conn); // el token no queda guardado en un número eliminado
    archiveConnection(db, conn, ctx.now());
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'eliminar_numero', at: ctx.now() });
    return reply.redirect('/?aviso=numero_eliminado', 303);
  });

  app.post('/c/:conn/simular-escaneo', async (req, reply) => {
    const simulate = ctx.opts.demo ? ctx.opts.live.simulateScan : undefined;
    if (!simulate) return errorPage(ctx, req, reply, 404, 'Esta página no existe o no tienes acceso.');
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    await simulate(conn);
    return reply.redirect(`/c/${conn}/numero?aviso=escaneo_simulado`, 303);
  });
}
