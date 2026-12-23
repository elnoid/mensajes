import { z } from 'zod';
import { scaleDelay } from '../core/time-scale.js';
import { localDayAt } from '../core/time.js';
import { getActiveAiContext } from '../db/repos/ai-contexts.js';
import { aiStatusFor } from '../db/repos/ai-settings.js';
import { clearPause, getChatState, isPaused, markChatHandled, setChatNote, setPause } from '../db/repos/chat-state.js';
import { type ConnectionRow, getConnection } from '../db/repos/connections.js';
import { type ContactRow, getContact } from '../db/repos/contacts.js';
import { activeFlowsForConnection } from '../db/repos/flows.js';
import { listMessages } from '../db/repos/messages.js';
import { getPanelUser } from '../db/repos/panel-users.js';
import { listPayments } from '../db/repos/payments.js';
import { addTag, listContactTags, removeTag } from '../db/repos/tags.js';
import type { FlowDefinition } from '../flows/schema.js';
import { BoardDescriber } from '../panel/board.js';
import { flowTitle } from '../panel/flow-editor.js';
import { fmtDateTime } from '../panel/html.js';
import { type InboxChat, listInbox, type Vista, VISTAS } from '../panel/inbox.js';
import { DELIVERY, messagePreview, PAYMENT_STATUS } from '../panel/labels.js';
import { STATUS_LABEL } from '../panel/layout.js';
import { bucketer, parsePeriod } from '../panel/period.js';
import { connectionSummary, ESTADOS, type Estado, salesByBucket, salesByFlow } from '../panel/queries.js';
import { formatPhone } from '../pipeline/format.js';
import { MAX_MANUAL_TEXT } from '../pipeline/manual.js';
import { type McpToolkit, ToolProblem } from './context.js';

const TZ = 'America/Santiago';
const MAX_BODY = 2000;
const MAX_TAG = 40;
const MAX_NOTE = 2000;
const MAX_PAUSE_MIN = 30 * 1440;

const SENDER: Record<string, string> = { contact: 'contacto', flow: 'bot (flujo)', ai: 'bot (IA)', human: 'persona de la cuenta', system: 'sistema' };

const numero = z.string().max(32).describe('Id del número, como lo da listar_numeros.');
const numeroOpcional = numero.optional().describe('Id del número (de listar_numeros). Sin él, todos los números que ves.');
const chat = z.number().int().positive().describe('Id del chat, como lo da listar_chats.');
const deChat = z.object({ numero, chat });

/** Herramientas de los números: en el MCP de clientes, los propios; en el de administradores, todos. */
export function numberTools(kit: McpToolkit): void {
  const { db } = kit;
  const { live } = kit.opts;
  const official = (id: string) => live.official(id);

  const connection = (id: string): ConnectionRow => {
    const c = kit.numbers().includes(id) ? getConnection(db, id) : undefined;
    if (!c) throw new ToolProblem(`No existe el número «${id}» o no tienes acceso. Usa listar_numeros para ver los tuyos.`);
    return c;
  };
  const scope = (id: string | undefined): ConnectionRow[] => (id ? [connection(id)] : kit.numbers().map((x) => getConnection(db, x)!));
  const contactOf = (a: { numero: string; chat: number }): { c: ConnectionRow; contact: ContactRow } => {
    const c = connection(a.numero);
    const contact = getContact(db, c.id, a.chat);
    if (!contact) throw new ToolProblem('No existe ese chat en ese número. Usa listar_chats para encontrarlo.');
    return { c, contact };
  };
  const zone = (list: ConnectionRow[]) => (list.length === 1 ? list[0]!.timezone : TZ);
  const statusOf = (id: string) => STATUS_LABEL[live.status(id) ?? 'stopped'] ?? 'Detenida';
  const ownerOf = (c: ConnectionRow) => (c.owner_id === null ? null : (getPanelUser(db, c.owner_id)?.username ?? null));

  const pause = (c: ConnectionRow, contact: ContactRow, minutes: number): Date => {
    const now = kit.now();
    const until = new Date(now.getTime() + scaleDelay(minutes * 60_000, live.timeScale ?? 1));
    setPause(db, c.id, contact.id, until, `mcp: ${kit.user.username}`, now);
    return until;
  };

  const chatRow = (r: InboxChat, describe: BoardDescriber, tz: string) => ({
    numero: r.connection_id,
    chat: r.id,
    nombre: r.name?.trim() || null,
    telefono: r.phone ? formatPhone(r.phone) : null,
    situacion: describe.describe(r).state,
    te_espera: r.waiting,
    ...(r.waiting_since ? { espera_desde: fmtDateTime(r.waiting_since, tz) } : {}),
    sin_leer: r.unread,
    ultimo_mensaje: messagePreview(r.last_type, r.last_body).slice(0, 200),
    ultimo_de: SENDER[r.last_sent_by] ?? r.last_sent_by,
    ultimo_el: fmtDateTime(r.last_at, tz),
    etiquetas: r.tags?.split('|') ?? [],
  });

  // ───────────── consultas ─────────────

  kit.tool(
    'listar_numeros',
    {
      title: 'Ver números',
      description: 'Números de WhatsApp a los que tienes acceso: estado de conexión, chats que esperan respuesta y actividad. Empieza por aquí: las demás herramientas piden el id del número.',
      input: z.object({}),
      effect: 'leer',
    },
    () => {
      const now = kit.now();
      return kit.numbers().map((id) => {
        const c = getConnection(db, id)!;
        const s = connectionSummary(db, id, now, localDayAt(now, 0, 0, 0, c.timezone));
        const { counts } = listInbox(db, id, {}, now, { vista: 'esperan', limit: 0, official });
        return {
          numero: id,
          nombre: c.name,
          telefono: c.self_phone ? formatPhone(c.self_phone) : null,
          estado: statusOf(id),
          conexion: official(id) ? 'API oficial de Meta' : 'QR',
          ...(kit.kind === 'admin' ? { cuenta: ownerOf(c) } : {}),
          te_esperan: counts.esperan,
          entraron_hoy: s.startedToday,
          en_flujo: s.activeRuns,
          esperando_pago: s.waitingPayment,
          pagos_7_dias: s.paid7d,
        };
      });
    },
  );

  kit.tool(
    'resumen_ventas',
    {
      title: 'Resumen de ventas',
      description: 'Personas que llegaron, pagos válidos y monto en pesos chilenos de un período, en total, por número y por flujo.',
      input: z.object({
        numero: numeroOpcional,
        periodo: z.enum(['hoy', 'ayer', '7', '30', 'rango']).default('hoy').describe('7 y 30 son los últimos días, con hoy. Con «rango» van también desde y hasta.'),
        desde: z.string().optional().describe('AAAA-MM-DD, solo con periodo «rango».'),
        hasta: z.string().optional().describe('AAAA-MM-DD, incluido, solo con periodo «rango».'),
      }),
      effect: 'leer',
    },
    (a) => {
      const list = scope(a.numero);
      const tz = zone(list);
      const p = parsePeriod({ periodo: a.periodo, desde: a.desde, hasta: a.hasta }, kit.now(), tz);
      if (p.error) throw new ToolProblem(p.error);
      const bucket = bucketer(p, tz);
      const sales = (ids: string[]) => salesByBucket(db, ids, p.from, p.to, p.buckets.length, bucket);
      const out = (t: { arrived: number; paid: number; amount: number }) => ({ llegaron: t.arrived, pagaron: t.paid, monto_clp: t.amount });
      const ids = list.map((c) => c.id);
      const all = sales(ids);
      return {
        periodo: p.label,
        total: out(all.totals),
        por_numero: list.map((c) => ({ numero: c.id, nombre: c.name, ...(kit.kind === 'admin' ? { cuenta: ownerOf(c) } : {}), ...out(sales([c.id]).totals) })),
        por_flujo: salesByFlow(db, ids, p.from, p.to).map((f) => ({ flujo: f.name ?? '(sin flujo)', ...out(f) })),
        ...(p.byHour ? {} : { por_dia: all.points.map((x, i) => ({ dia: fmtDateTime(p.buckets[i]!, tz).slice(0, 10), ...out(x) })) }),
      };
    },
  );

  kit.tool(
    'listar_chats',
    {
      title: 'Buscar chats',
      description: 'Bandeja de chats, con filtros. «esperan» (la vista normal) trae a quienes hay que responder, los más urgentes primero.',
      input: z.object({
        numero: numeroOpcional,
        vista: z.enum(Object.keys(VISTAS) as [Vista, ...Vista[]]).default('esperan')
          .describe('esperan: hay que responderles; vencer: se cierra pronto su ventana de 24 h; bot: los lleva el bot; todos.'),
        buscar: z.string().max(80).optional().describe('Nombre, teléfono o algo que se dijo en el chat. Usa vista «todos» para buscar en todo.'),
        etiqueta: z.string().max(MAX_TAG).optional(),
        estado: z.enum(Object.keys(ESTADOS) as [Estado, ...Estado[]]).optional(),
        limite: z.number().int().min(1).max(100).default(25),
      }),
      effect: 'leer',
    },
    (a) => {
      const list = scope(a.numero);
      const tz = zone(list);
      const now = kit.now();
      const { rows, counts } = listInbox(
        db,
        list.map((c) => c.id),
        { ...(a.buscar ? { q: a.buscar } : {}), ...(a.etiqueta ? { tag: a.etiqueta } : {}), ...(a.estado ? { estado: a.estado } : {}) },
        now,
        { vista: a.vista, limit: a.limite, official },
      );
      const describe = new BoardDescriber(db, now, tz);
      return { total_en_la_vista: counts[a.vista], mostrados: rows.length, chats: rows.map((r) => chatRow(r, describe, tz)) };
    },
  );

  kit.tool(
    'ver_chat',
    {
      title: 'Leer un chat',
      description: 'Últimos mensajes de un chat, del más antiguo al más nuevo, con su situación, etiquetas, nota privada y pagos. No lo marca como leído.',
      input: deChat.extend({ limite: z.number().int().min(1).max(100).default(30).describe('Cuántos mensajes, contando desde el último.') }),
      effect: 'leer',
    },
    (a) => {
      const { c, contact } = contactOf(a);
      const now = kit.now();
      const tz = c.timezone;
      const messages = listMessages(db, c.id, contact.id);
      const row = listInbox(db, c.id, { id: contact.id }, now, { vista: 'todos', limit: 1, official }).rows[0];
      const state = getChatState(db, c.id, contact.id);
      const body = (m: (typeof messages)[number]) => messagePreview(m.type, m.type === 'document' ? (m.file_name ?? m.body) : m.body);
      return {
        numero: c.id,
        chat: contact.id,
        nombre: contact.name?.trim() || null,
        telefono: contact.phone ? formatPhone(contact.phone) : null,
        ...(row ? { situacion: new BoardDescriber(db, now, tz).describe(row).state, te_espera: row.waiting } : {}),
        bot_pausado_hasta: isPaused(db, c.id, contact.id, now) ? fmtDateTime(state!.paused_until, tz) : null,
        ...(row?.window ? { ventana_24h: row.window.open ? `abierta hasta ${fmtDateTime(row.window.closesAt, tz)}` : 'cerrada: solo se le puede escribir con una plantilla, desde el panel' } : {}),
        etiquetas: listContactTags(db, c.id, contact.id),
        nota: state?.note ?? null,
        pagos: listPayments(db, c.id, contact.id).map((p) => ({ estado: PAYMENT_STATUS[p.status], monto_clp: p.amount, motivo: p.reason, el: fmtDateTime(p.created_at, tz) })),
        mensajes_en_total: messages.length,
        mensajes: messages.slice(-a.limite).map((m) => ({
          el: fmtDateTime(m.wa_timestamp, tz),
          de: SENDER[m.sent_by] ?? m.sent_by,
          texto: body(m).length > MAX_BODY ? `${body(m).slice(0, MAX_BODY)}… (cortado)` : body(m),
          ...(m.status ? { entrega: DELIVERY[m.status] } : {}),
        })),
      };
    },
  );

  kit.tool(
    'listar_flujos',
    {
      title: 'Ver flujos',
      description: 'Flujos automáticos que funcionan en cada número: si están encendidos, con qué frases empiezan y si responde la IA. Para ver o editar uno completo, ver_flujo.',
      input: z.object({ numero: numeroOpcional }),
      effect: 'leer',
    },
    (a) =>
      scope(a.numero).map((c) => ({
        numero: c.id,
        nombre: c.name,
        flujos: activeFlowsForConnection(db, c.id).map((f) => {
          const def = JSON.parse(f.definition_json) as FlowDefinition;
          return {
            flujo: f.name,
            nombre: flowTitle(f.name, def),
            encendido: def.enabled !== false,
            empieza_con: def.triggers,
            version: f.version,
            ia: aiStatusFor(db, c.id).active && Boolean(getActiveAiContext(db, c.owner_id, f.name)) && (kit.opts.aiKeys?.readyFor(c.id) ?? false),
          };
        }),
      })),
  );

  // ───────────── cambios ─────────────

  kit.tool(
    'responder_chat',
    {
      title: 'Enviar un mensaje de WhatsApp',
      description:
        'Envía un texto por WhatsApp a la persona de un chat. No se puede deshacer: antes muéstrale a quien te lo pidió el texto exacto y a quién le llega, y espera su aprobación. Si falla o tarda, revisa con ver_chat antes de repetirlo.',
      input: deChat.extend({
        texto: z.string().trim().min(1).max(MAX_MANUAL_TEXT),
        pausar_bot: z.boolean().default(true).describe('Pausa el bot en ese chat después de enviar, para que no se cruce con la conversación.'),
      }),
      effect: 'delicado',
      external: true,
    },
    async (a) => {
      const { c, contact } = contactOf(a);
      const result = await live.sendManual(c.id, contact.id, { kind: 'text', text: a.texto.replace(/\r\n/g, '\n') });
      if (!result.ok) throw new ToolProblem(result.reason);
      kit.log('responder_chat', { contacto: contact.id, tipo: 'texto' }, c.id);
      // Igual que en el panel: no acorta una pausa que ya había.
      const paused = a.pausar_bot && !isPaused(db, c.id, contact.id, kit.now());
      if (paused) pause(c, contact, c.pause_default_min);
      const until = getChatState(db, c.id, contact.id)?.paused_until;
      return { enviado: true, bot_pausado_hasta: isPaused(db, c.id, contact.id, kit.now()) ? fmtDateTime(until, c.timezone) : null };
    },
  );

  kit.tool(
    'pausar_bot',
    {
      title: 'Pausar el bot en un chat',
      description: 'El bot deja de responder y de enviar en ese chat por un rato. Si estaba a mitad de una secuencia, puede que no la retome.',
      input: deChat.extend({ minutos: z.number().int().min(1).max(MAX_PAUSE_MIN).optional().describe('Sin este dato, la duración normal de ese número.') }),
      effect: 'cambiar',
    },
    (a) => {
      const { c, contact } = contactOf(a);
      const minutes = a.minutos ?? c.pause_default_min;
      const until = pause(c, contact, minutes);
      kit.log('pausar', { contacto: contact.id, minutos: minutes }, c.id);
      return { bot_pausado_hasta: fmtDateTime(until, c.timezone) };
    },
  );

  kit.tool(
    'reanudar_bot',
    { title: 'Reactivar el bot en un chat', description: 'Quita la pausa: el bot vuelve a responder en ese chat.', input: deChat, effect: 'cambiar' },
    (a) => {
      const { c, contact } = contactOf(a);
      clearPause(db, c.id, contact.id, kit.now());
      kit.log('reanudar', { contacto: contact.id }, c.id);
      return 'Bot reactivado en ese chat.';
    },
  );

  kit.tool(
    'marcar_sin_pendiente',
    { title: 'Marcar que no requiere respuesta', description: 'Saca el chat de «Te esperan» hasta que la persona vuelva a escribir.', input: deChat, effect: 'cambiar' },
    (a) => {
      const { c, contact } = contactOf(a);
      markChatHandled(db, c.id, contact.id, kit.now());
      kit.log('sin_pendiente', { contacto: contact.id }, c.id);
      return 'Listo: sale de «Te esperan» hasta que vuelva a escribir.';
    },
  );

  kit.tool(
    'etiquetar_chat',
    {
      title: 'Poner o quitar una etiqueta',
      description: 'Agrega o quita una etiqueta de un chat.',
      input: deChat.extend({ etiqueta: z.string().trim().min(1).max(MAX_TAG), accion: z.enum(['poner', 'quitar']) }),
      effect: 'cambiar',
    },
    (a) => {
      const { c, contact } = contactOf(a);
      const tag = a.etiqueta.replace(/\s+/g, ' ');
      if (tag.includes('|')) throw new ToolProblem('La etiqueta no puede llevar el signo «|».');
      if (a.accion === 'poner') {
        addTag(db, c.id, contact.id, tag, kit.now());
        kit.log('etiquetar', { contacto: contact.id, etiqueta: tag }, c.id);
      } else if (removeTag(db, c.id, contact.id, tag)) kit.log('quitar_etiqueta', { contacto: contact.id, etiqueta: tag }, c.id);
      return { etiquetas: listContactTags(db, c.id, contact.id) };
    },
  );

  kit.tool(
    'guardar_nota',
    {
      title: 'Guardar la nota de un chat',
      description: 'Reemplaza la nota privada del chat (la persona no la ve). Para agregarle algo, lee antes la que hay con ver_chat y envíala completa. Vacía la borra.',
      input: deChat.extend({ nota: z.string().max(MAX_NOTE) }),
      effect: 'cambiar',
    },
    (a) => {
      const { c, contact } = contactOf(a);
      setChatNote(db, c.id, contact.id, a.nota, kit.now());
      kit.log('guardar_nota', { contacto: contact.id }, c.id);
      return { nota: getChatState(db, c.id, contact.id)?.note ?? null };
    },
  );
}
