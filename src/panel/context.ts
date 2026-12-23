import type { FastifyReply, FastifyRequest } from 'fastify';
import { getConnection } from '../db/repos/connections.js';
import { canAccessConnection, countPanelUsers, isAdmin, userConnectionIds } from '../db/repos/panel-users.js';
import { ConnectionIdSchema } from '../core/config.js';
import { type NavConnection, page, type PageOptions } from './layout.js';
import type { PanelOptions } from './types.js';

/** Avisos tras una acción (redirección con ?aviso=código, para que recargar no repita la acción). */
export const NOTICES: Record<string, { kind: 'ok' | 'error' | 'info'; text: string }> = {
  pausado: { kind: 'ok', text: 'Bot pausado en este chat.' },
  reanudado: { kind: 'ok', text: 'Bot reactivado en este chat.' },
  api_sin_suscripcion: {
    kind: 'error',
    text: 'Se guardó, pero Meta no suscribió tu app a la cuenta de WhatsApp Business: puede que no te lleguen los mensajes. Revisa el identificador de la cuenta en «Datos de la API oficial» y vuelve a guardar.',
  },
  meta_guardado: { kind: 'ok', text: 'App Secret guardado.' },
  meta_token_nuevo: { kind: 'info', text: 'Token nuevo creado: pégalo de nuevo en Meta (paso 1).' },
  respuesta_enviada_pausa: { kind: 'ok', text: 'Mensaje enviado. El bot quedó en pausa en este chat.' },
  aporte_aprobado: { kind: 'ok', text: 'Comprobante aprobado: el bot le está enviando los mensajes de quien pagó.' },
  aporte_registrado: { kind: 'ok', text: 'Comprobante aprobado y sumado a tus ventas. No se le envió nada.' },
  flujo_iniciado: { kind: 'ok', text: 'Flujo iniciado: el bot le está escribiendo.' },
  sin_pendiente: { kind: 'ok', text: 'Listo: sale de «Te esperan» hasta que vuelva a escribir.' },
  nota_guardada: { kind: 'ok', text: 'Nota guardada.' },
  envio_cancelado: { kind: 'ok', text: 'Envío cancelado.' },
  envio_no_cancelado: { kind: 'info', text: 'Ese envío ya no estaba pendiente.' },
  rapida_guardada: { kind: 'ok', text: 'Respuesta rápida guardada.' },
  rapida_borrada: { kind: 'ok', text: 'Respuesta rápida borrada.' },
  respuesta_enviada: { kind: 'ok', text: 'Mensaje enviado.' },
  etiqueta: { kind: 'ok', text: 'Etiqueta agregada.' },
  etiqueta_quitada: { kind: 'ok', text: 'Etiqueta quitada.' },
  flujo_guardado: { kind: 'ok', text: 'Flujo guardado: las clientas nuevas reciben esta versión.' },
  flujo_activado: { kind: 'ok', text: 'Versión activada: las clientas nuevas reciben esta versión.' },
  flujo_encendido: { kind: 'ok', text: 'Flujo encendido: las clientas que escriban su frase lo empiezan a recibir.' },
  flujo_apagado: { kind: 'ok', text: 'Flujo apagado: no empieza con nadie nuevo (las que ya iban siguen).' },
  flujo_creado: { kind: 'ok', text: 'Flujo creado. Está apagado: enciéndelo cuando esté listo.' },
  donde_guardado: { kind: 'ok', text: 'Listo: el flujo funciona en los números marcados.' },
  sin_cambios: { kind: 'info', text: 'No hubo cambios: el flujo sigue igual.' },
  ia_guardada: { kind: 'ok', text: 'Listo: la IA usa este límite desde ahora.' },
  clave_ia_conectada: { kind: 'ok', text: 'Clave conectada: la IA de tus números la usa desde ahora.' },
  clave_ia_quitada: { kind: 'ok', text: 'Clave quitada. Se borró del servidor.' },
  contexto_guardado: { kind: 'ok', text: 'Prompt guardado: la IA lo usa desde la próxima respuesta.' },
  contexto_activado: { kind: 'ok', text: 'Versión activada: la IA la usa desde la próxima respuesta.' },
  contexto_sin_cambios: { kind: 'info', text: 'No hubo cambios: el prompt sigue igual.' },
  momentos_guardados: { kind: 'ok', text: 'Listo: la IA responde en los momentos marcados.' },
  mcp_quitado: { kind: 'ok', text: 'Permiso quitado: ese programa ya no tiene acceso.' },
  meta_guardada: { kind: 'ok', text: 'Meta guardada: el Resumen muestra cuánto llevas hoy.' },
  meta_quitada: { kind: 'ok', text: 'Meta quitada.' },
  meta_invalida: {
    kind: 'error',
    text: 'Escribe la meta como un número mayor que cero: pesos o ventas sin decimales, ROAS con hasta dos decimales (por ejemplo, 2,5).',
  },
  meta_ads_conectada: { kind: 'ok', text: 'Meta Ads conectado: el Resumen ya muestra la inversión, lo que te quedó y el ROAS.' },
  meta_ads_desconectada: { kind: 'ok', text: 'Meta Ads desconectado. El token se borró del servidor.' },
  meta_ads_cancelada: { kind: 'info', text: 'No se conectó: cancelaste en Facebook.' },
  meta_ads_expirada: { kind: 'error', text: 'Pasó demasiado tiempo desde que aprobaste en Facebook. Vuelve a pulsar «Conectar con Facebook».' },
  numero_creado: { kind: 'ok', text: 'Número agregado. Ahora vincúlalo con tu WhatsApp.' },
  conectando: { kind: 'ok', text: 'Encendiendo el número…' },
  numero_creado_api: { kind: 'ok', text: 'Número agregado por la API oficial: Meta confirmó los datos.' },
  api_guardada: { kind: 'ok', text: 'Datos de la API oficial guardados: Meta los confirmó y el número se encendió.' },
  api_desconectada: { kind: 'ok', text: 'Número desconectado de la API oficial: se borró su token. Puedes conectarlo por QR o volver a la API.' },
  desvinculado: { kind: 'ok', text: 'WhatsApp desvinculado. Pulsa «Conectar» cuando quieras vincular un teléfono.' },
  numero_eliminado: { kind: 'ok', text: 'Número eliminado. Sus conversaciones quedan guardadas.' },
  escaneo_simulado: { kind: 'ok', text: 'Escaneo simulado: el número quedó conectado (solo demostración).' },
  aprobada: { kind: 'ok', text: 'Cuenta aprobada.' },
  rechazada: { kind: 'ok', text: 'Solicitud rechazada.' },
  numero_asignado: { kind: 'ok', text: 'Número asignado: la cuenta ya puede manejarlo.' },
  numero_quitado: { kind: 'ok', text: 'Número quitado: queda sin dueña (solo lo ve el administrador).' },
  tope: { kind: 'ok', text: 'Tope de números actualizado.' },
  ia_permitida: { kind: 'ok', text: 'Listo: esa cuenta puede usar la IA.' },
  ia_sin_permiso: { kind: 'ok', text: 'Listo: la IA ya no responde en los números de esa cuenta.' },
  admin: { kind: 'ok', text: 'Ahora es administrador: ve todas las cuentas y números.' },
  no_admin: { kind: 'ok', text: 'Ya no es administrador: ve solo sus números.' },
  desactivada: { kind: 'ok', text: 'La cuenta ya no puede entrar.' },
  activada: { kind: 'ok', text: 'La cuenta puede entrar de nuevo.' },
  solicitud: {
    kind: 'ok',
    text: 'Solicitud enviada. Podrás entrar cuando el administrador del panel apruebe tu cuenta.',
  },
  sesion_terminada: { kind: 'info', text: 'Tu sesión terminó: entra de nuevo y vuelves a donde estabas.' },
  notificaciones_guardadas: { kind: 'ok', text: 'Guardado.' },
  salida: { kind: 'info', text: 'Sesión cerrada.' },
};

export class PanelContext {
  constructor(readonly opts: PanelOptions) {}

  get db() {
    return this.opts.db;
  }

  now(): Date {
    return this.opts.clock.now();
  }

  /** Estado visible: en vivo si corre en este proceso; si no, "Detenida". */
  connectionStatus(id: string): string {
    return this.opts.live.status(id) ?? 'stopped';
  }

  navConnections(req: FastifyRequest): NavConnection[] {
    if (!req.user) return [];
    return userConnectionIds(this.db, req.user).map((id) => ({
      id,
      name: getConnection(this.db, id)?.name ?? id,
      status: this.connectionStatus(id),
    }));
  }

  notice(req: FastifyRequest): PageOptions['notice'] {
    const code = (req.query as Record<string, unknown> | undefined)?.aviso;
    return typeof code === 'string' ? (NOTICES[code] ?? null) : null;
  }

  render(req: FastifyRequest, reply: FastifyReply, o: Omit<PageOptions, 'user' | 'csrf' | 'connections' | 'demo' | 'pushKey'>): FastifyReply {
    const notice = o.notice === undefined ? this.notice(req) : o.notice;
    return reply.type('text/html; charset=utf-8').send(
      page({
        ...o,
        notice,
        user: req.user,
        csrf: req.session?.csrf_token ?? '',
        connections: this.navConnections(req),
        pendingRequests: isAdmin(req.user) ? countPanelUsers(this.db, 'pending') : 0,
        demo: this.opts.demo ?? false,
        pushKey: this.opts.push?.publicKey ?? null,
        allNumbers: query(req, 'numeros') === 'todos',
      }),
    );
  }

  /** Conexión de la ruta si el usuario tiene acceso; si no, null (la ruta responde 404 sin revelar si existe). */
  connectionFor(req: FastifyRequest): string | null {
    const raw = (req.params as { conn?: string }).conn;
    const parsed = ConnectionIdSchema.safeParse(raw);
    if (!parsed.success || !req.user) return null;
    return canAccessConnection(this.db, req.user, parsed.data) ? parsed.data : null;
  }
}

/** Valor de texto de un formulario (si llegó repetido, el primero). */
export function field(body: unknown, name: string): string {
  const v = (body as Record<string, unknown> | null | undefined)?.[name];
  if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : '';
  return typeof v === 'string' ? v : '';
}

/** Todos los valores de un campo repetido (checkboxes). */
export function fields(body: unknown, name: string): string[] {
  const v = (body as Record<string, unknown> | null | undefined)?.[name];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return typeof v === 'string' ? [v] : [];
}

export function query(req: FastifyRequest, name: string): string {
  return field(req.query, name);
}
