import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getConnection, listConnections } from '../../db/repos/connections.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { countOwnedConnections, createNumberFor } from '../../db/repos/panel-users.js';
import { ensureLocalConfig } from '../../flows/loader.js';
import {
  type CloudCredentials,
  cloudInfo,
  parseCloudCredentials,
  saveCloudCredentials,
} from '../../whatsapp/cloud/credentials.js';
import { field, type PanelContext } from '../context.js';
import { type Html, html } from '../html.js';
import { icon } from '../icons.js';
import { csrfField } from '../layout.js';
import { errorPage } from '../server.js';
import { requireConnection } from './connections.js';
import { validNumberName } from './numbers.js';

/** Dónde encontrar cada dato en Meta (para alguien no técnica). */
export const CLOUD_HELP = html`<ol class="pasos-solicitud">
  <li><span>1</span><span>En <strong>developers.facebook.com</strong> › tu app › WhatsApp › Configuración de la API: copia el
    «Identificador del número de teléfono» y, si quieres, el «Identificador de la cuenta de WhatsApp Business».</span></li>
  <li><span>2</span><span>En <strong>business.facebook.com</strong> › Configuración › Usuarios del sistema: genera un token
    <strong>permanente</strong> con los permisos <code>whatsapp_business_messaging</code> y <code>whatsapp_business_management</code>.</span></li>
  <li><span>3</span><span>Una sola vez para todos los números: la administradora configura la «Conexión con Meta» (en
    «Cuentas»), para que lleguen los mensajes de las clientas.</span></li>
  <li><span>4</span><span>El panel revisa con Meta que funcionen antes de guardarlos. El token queda solo en el servidor
    (<code>data/</code>), nunca en la base ni a la vista.</span></li>
</ol>`;

/** Campos del formulario de la API oficial. Con `keepToken`, el token vacío conserva el guardado. */
export function cloudFields(o: { phoneNumberId?: string; wabaId?: string; keepToken?: boolean }): Html {
  return html`<label>Identificador del número de teléfono <input name="phone_number_id" required inputmode="numeric"
      pattern="[0-9]{5,30}" maxlength="30" value="${o.phoneNumberId ?? ''}" autocomplete="off" placeholder="Ej.: 123456789012345"></label>
    <label>Token permanente <input name="token" type="password" ${o.keepToken ? '' : html`required`} autocomplete="off"
      placeholder="${o.keepToken ? 'Déjalo vacío para mantener el actual' : 'EAAG…'}"></label>
    <label>Identificador de la cuenta de WhatsApp Business <small class="sutil">(recomendado: con él, el panel suscribe tu app
      a la cuenta para que te lleguen los mensajes)</small>
      <input name="waba_id" inputmode="numeric" pattern="[0-9]{5,30}" maxlength="30" value="${o.wabaId ?? ''}" autocomplete="off"></label>`;
}

/**
 * Números por la API oficial de WhatsApp desde el panel: agregar uno nuevo, pasar uno de QR a la API
 * y cambiar su token. Antes de guardar se revisa con Meta (`cloudVerifier`); sin verificador (p. ej.
 * en la demostración) estas páginas no existen.
 */
export function cloudRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const dataDir = ctx.opts.dataDir ?? 'data';
  const verify = ctx.opts.cloudVerifier;
  if (!verify) return;

  /** Suscribe la app a la cuenta de WhatsApp Business (si se dio su identificador). No corta el guardado. */
  const subscribe = async (credentials: CloudCredentials): Promise<'ok' | 'fallo' | 'sin_waba'> => {
    if (!credentials.wabaId || !ctx.opts.cloudSubscriber) return 'sin_waba';
    const r = await ctx.opts.cloudSubscriber(credentials);
    if (!r.ok) ctx.opts.log.warn({ motivo: r.reason }, 'Meta no suscribió la app a la cuenta de WhatsApp Business');
    return r.ok ? 'ok' : 'fallo';
  };

  /** El mismo número de Meta no puede estar en dos números del panel. */
  const usedBy = (phoneNumberId: string, except?: string): string | null => {
    for (const c of listConnections(db)) {
      if (c.id === except) continue;
      const info = cloudInfo(dataDir, c.id);
      if (info.cloud && info.credentials?.phoneNumberId === phoneNumberId) return c.name;
    }
    return null;
  };

  /** Valida, revisa duplicados y prueba con Meta. Devuelve el error para mostrar, o las credenciales. */
  const check = async (
    req: FastifyRequest,
    except: string | undefined,
    previous: CloudCredentials | null,
  ): Promise<{ ok: true; credentials: CloudCredentials; phone: string } | { ok: false; error: string }> => {
    const token = field(req.body, 'token').trim() || previous?.token || '';
    const parsed = parseCloudCredentials({ phoneNumberId: field(req.body, 'phone_number_id'), token, wabaId: field(req.body, 'waba_id') });
    if (!parsed.ok) return { ok: false, error: `Revisa los datos: ${parsed.problems.join(' · ')}.` };
    const other = usedBy(parsed.credentials.phoneNumberId, except);
    if (other) return { ok: false, error: `Ese número de Meta ya está conectado en «${other}».` };
    const r = await verify(parsed.credentials);
    if (!r.ok) return { ok: false, error: r.reason };
    return { ok: true, credentials: parsed.credentials, phone: r.phone };
  };

  const startNumber = async (conn: string): Promise<string | null> => {
    try {
      await ctx.opts.live.start(conn);
      return null;
    } catch (err) {
      ctx.opts.log.error({ err, connectionId: conn }, 'no se pudo encender el número');
      return 'Los datos quedaron guardados, pero el número no se pudo encender. El detalle quedó en el log.';
    }
  };

  // ── agregar un número nuevo por la API ──
  app.post('/numeros/nuevo-api', async (req, reply) => {
    const user = req.user!;
    const raw = field(req.body, 'nombre');
    const back = (error: string) => {
      reply.code(400);
      return ctx.render(req, reply, {
        title: 'Agregar número',
        body: html`<p class="volver"><a href="/numeros/nuevo">${icon('volver')} Agregar un número</a></p>
          <div class="acceso acceso-ancho agregar-numero"><section class="tarjeta acceso-tarjeta">
            <h1>Agregar por la API oficial</h1>
            <p class="aviso aviso-error" role="alert">${icon('alerta')}${error}</p>
            ${newCloudForm(req, { name: raw, phoneNumberId: field(req.body, 'phone_number_id'), wabaId: field(req.body, 'waba_id') })}
          </section></div>`,
      });
    };
    const name = validNumberName(raw);
    if (!name) return back('Escribe un nombre de hasta 40 caracteres, con letras o números.');
    if (countOwnedConnections(db, user.id) >= user.max_connections) return back('Llegaste a tu tope de números.');
    const c = await check(req, undefined, null);
    if (!c.ok) return back(c.error);
    const created = createNumberFor(db, user.id, name);
    if (!created.ok) return back('No se pudo crear el número (¿llegaste a tu tope?).');
    saveCloudCredentials(dataDir, created.id, c.credentials);
    ensureLocalConfig(dataDir, created.id);
    const subscription = await subscribe(c.credentials);
    logPanelAction(db, {
      userId: user.id,
      connectionId: created.id,
      action: 'crear_numero',
      detail: { nombre: name, via: 'api_oficial', telefono: c.phone, suscripcion: subscription },
      at: ctx.now(),
    });
    const problem = await startNumber(created.id);
    if (problem) return errorPage(ctx, req, reply, 500, problem);
    return reply.redirect(`/c/${created.id}/numero?aviso=${subscription === 'fallo' ? 'api_sin_suscripcion' : 'numero_creado_api'}`, 303);
  });

  // ── pasar a la API / cambiar el token ──
  const editPage = (req: FastifyRequest, reply: FastifyReply, conn: string, o: { error?: string; phoneNumberId?: string; wabaId?: string } = {}) => {
    const info = cloudInfo(dataDir, conn);
    const current = info.cloud ? info.credentials : null;
    const c = getConnection(db, conn)!;
    return ctx.render(req, reply, {
      title: 'API oficial de WhatsApp',
      current: { id: conn, section: 'resumen' },
      body: html`<p class="volver"><a href="/c/${conn}">${icon('volver')} Resumen</a></p>
        <div class="acceso acceso-ancho agregar-numero"><section class="tarjeta acceso-tarjeta">
          <h1>${info.cloud ? 'Datos de la API oficial' : 'Pasar a la API oficial'}</h1>
          <p class="sutil">${c.name}</p>
          ${info.cloud
            ? info.problem
              ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}Los datos guardados tienen un problema: ${info.problem}</p>`
              : ''
            : html`<p class="aviso aviso-info" role="status">Al guardar se cierra la sesión por QR de este número (el teléfono deja de
                tenerlo vinculado) y desde ahí responde por la API oficial. Las conversaciones, pagos y flujos quedan igual.</p>`}
          ${o.error ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${o.error}</p>` : ''}
          ${CLOUD_HELP}
          <form method="post" action="/c/${conn}/api-oficial" class="formulario">
            ${csrfField(req.session!.csrf_token)}
            ${cloudFields({
              phoneNumberId: o.phoneNumberId ?? current?.phoneNumberId ?? '',
              wabaId: o.wabaId ?? current?.wabaId ?? '',
              keepToken: Boolean(current),
            })}
            <button class="primario ancho-completo">${icon('check')} Revisar con Meta y guardar</button>
          </form>
        </section></div>`,
    });
  };

  app.get('/c/:conn/api-oficial', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return editPage(req, reply, conn);
  });

  app.post('/c/:conn/api-oficial', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const info = cloudInfo(dataDir, conn);
    const c = await check(req, conn, info.cloud ? info.credentials : null);
    if (!c.ok) {
      reply.code(400);
      return editPage(req, reply, conn, { error: c.error, phoneNumberId: field(req.body, 'phone_number_id'), wabaId: field(req.body, 'waba_id') });
    }
    // Se apaga con lo de antes (si era QR, se cierra esa sesión) y se enciende por la API.
    await ctx.opts.live.unlink(conn);
    saveCloudCredentials(dataDir, conn, c.credentials);
    ensureLocalConfig(dataDir, conn);
    const subscription = await subscribe(c.credentials);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: info.cloud ? 'cambiar_api_oficial' : 'pasar_a_api_oficial',
      detail: { telefono: c.phone, suscripcion: subscription },
      at: ctx.now(),
    });
    const problem = await startNumber(conn);
    if (problem) return errorPage(ctx, req, reply, 500, problem);
    return reply.redirect(`/c/${conn}/numero?aviso=${subscription === 'fallo' ? 'api_sin_suscripcion' : 'api_guardada'}`, 303);
  });
}

/** Formulario «Agregar por la API oficial» (página de agregar número). */
export function newCloudForm(req: FastifyRequest, o: { name?: string; phoneNumberId?: string; wabaId?: string } = {}): Html {
  return html`${CLOUD_HELP}
    <form method="post" action="/numeros/nuevo-api" class="formulario">
      ${csrfField(req.session!.csrf_token)}
      <label>Nombre del número <input name="nombre" required maxlength="40" value="${o.name ?? ''}" placeholder="Ej.: Ventas tejido" autocomplete="off"></label>
      ${cloudFields(o)}
      <button class="primario ancho-completo">${icon('check')} Revisar con Meta y agregar</button>
    </form>`;
}
