import type { FastifyReply, FastifyRequest } from 'fastify';
import { localParts } from '../../core/time.js';
import { getConnection } from '../../db/repos/connections.js';
import { listMessages } from '../../db/repos/messages.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import type { PanelContext } from '../context.js';
import { fmtDateTime } from '../html.js';
import { runLabel, SENT_BY } from '../labels.js';
import { type ChatFilters, listChats } from '../queries.js';
import type { Scope } from '../scope.js';

/** Máximo de chats por exportación (evita respuestas gigantes). */
export const EXPORT_MAX_CHATS = 5000;

/** Celda CSV para Excel en español: separador ";", comillas dobladas y sin fórmulas inyectadas. */
export function csvCell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Exporta los chats que cumplen los filtros: CSV (una fila por mensaje, UTF-8 con BOM y ";"
 * para que Excel lo abra bien) o JSON (un objeto por chat con sus mensajes). Queda registrado.
 */
export function exportChats(
  ctx: PanelContext,
  req: FastifyRequest,
  reply: FastifyReply,
  scope: Scope,
  f: ChatFilters,
): FastifyReply {
  const conn = scope.conn;
  const names = new Map(scope.numbers.map((c) => [c.id, c.name]));
  const now = ctx.now();
  const format = (req.query as { formato?: string }).formato === 'json' ? 'json' : 'csv';
  const tz = getConnection(ctx.db, conn)?.timezone ?? 'America/Santiago';
  const { rows } = listChats(ctx.db, scope.ids, f, now, { limit: EXPORT_MAX_CHATS, offset: 0 });
  const p = localParts(now, tz);
  const stamp = `${p.year}${String(p.month).padStart(2, '0')}${String(p.day).padStart(2, '0')}`;
  logPanelAction(ctx.db, {
    userId: req.user!.id,
    connectionId: conn,
    action: 'exportar',
    detail: { formato: format, chats: rows.length, filtros: f, ...(scope.all ? { numeros: scope.ids } : {}) },
    at: now,
  });
  reply.header('content-disposition', `attachment; filename="chats-${scope.all ? 'todos' : conn}-${stamp}.${format}"`);

  if (format === 'json') {
    const data = rows.map((r) => ({
      ...(scope.all ? { numero: names.get(r.connection_id) ?? r.connection_id } : {}),
      contacto: { nombre: r.name, telefono: r.phone, etiquetas: (r.tags ?? '').split('|').filter(Boolean) },
      flujo: r.run_status ? { nombre: r.flow_name, estado: r.run_status, paso: r.run_step, motivo_fin: r.run_end_reason } : null,
      pausado_hasta: r.paused_until && r.paused_until > now.toISOString() ? r.paused_until : null,
      mensajes: listMessages(ctx.db, r.connection_id, r.id).map((m) => ({
        fecha: m.wa_timestamp,
        direccion: m.direction === 'in' ? 'recibido' : 'enviado',
        enviado_por: m.sent_by,
        tipo: m.type,
        texto: m.body,
      })),
    }));
    return reply
      .type('application/json; charset=utf-8')
      .send(JSON.stringify({ conexion: scope.all ? scope.ids : conn, exportado: now.toISOString(), filtros: f, chats: data }, null, 2));
  }

  const header = ['fecha', 'nombre', 'telefono', 'etiquetas', 'estado_flujo', 'direccion', 'enviado_por', 'tipo', 'texto'];
  if (scope.all) header.unshift('numero');
  const lines = [header.join(';')];
  for (const r of rows) {
    const tags = (r.tags ?? '').split('|').filter(Boolean).join(', ');
    const status = r.run_status ? runLabel(r.run_status, r.run_end_reason) : '';
    for (const m of listMessages(ctx.db, r.connection_id, r.id)) {
      lines.push(
        [
          ...(scope.all ? [names.get(r.connection_id) ?? r.connection_id] : []),
          fmtDateTime(m.wa_timestamp, tz),
          r.name ?? '',
          r.phone ?? '',
          tags,
          status,
          m.direction === 'in' ? 'recibido' : 'enviado',
          SENT_BY[m.sent_by] ?? m.sent_by,
          m.type,
          m.body ?? '',
        ]
          .map(csvCell)
          .join(';'),
      );
    }
  }
  return reply.type('text/csv; charset=utf-8').send(`\uFEFF${lines.join('\r\n')}\r\n`);
}
