import type { DB } from '../db/database.js';
import { nowIso } from '../db/database.js';
import { ACTIVE_RUN_STATUSES } from '../db/repos/runs.js';

/** Consultas de lectura del panel. Todas filtran por connection_id. */

const ACTIVE_IN = `(${ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(', ')})`;

export const ESTADOS = {
  todos: 'Todos',
  en_flujo: 'En el flujo',
  esperando_pago: 'Esperando aporte',
  pagado: 'Pagado',
  perdida: 'No le interesa',
  terminado: 'Flujo terminado',
  sin_flujo: 'Sin flujo',
  pausado: 'Bot pausado',
} as const;
export type Estado = keyof typeof ESTADOS;

export type ChatFilters = { q?: string; tag?: string; estado?: Estado; paso?: string };

export type ChatListRow = {
  id: number;
  name: string | null;
  phone: string | null;
  lid: string | null;
  last_at: string;
  last_body: string | null;
  last_type: string;
  last_direction: 'in' | 'out';
  last_sent_by: string;
  messages: number;
  run_status: string | null;
  run_step: string | null;
  run_end_reason: string | null;
  flow_name: string | null;
  paused_until: string | null;
  tags: string | null;
};

function chatWhere(f: ChatFilters, now: Date): { sql: string; params: Record<string, unknown> } {
  const conds: string[] = [];
  const params: Record<string, unknown> = { now: nowIso(now) };
  const q = f.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, '');
    conds.push(`(c.name LIKE @q ESCAPE '\\' ${digits.length >= 3 ? 'OR c.phone LIKE @digits' : ''})`);
    params.q = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    if (digits.length >= 3) params.digits = `%${digits}%`;
  }
  if (f.tag) {
    conds.push(`EXISTS (SELECT 1 FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
      WHERE ct.connection_id = c.connection_id AND ct.contact_id = c.id AND t.name = @tag)`);
    params.tag = f.tag;
  }
  switch (f.estado) {
    case 'en_flujo':
      conds.push(`r.status IN ${ACTIVE_IN}`);
      break;
    case 'esperando_pago':
      conds.push(`r.status IN ('waiting_payment', 'asking_when')`);
      break;
    case 'pagado':
      conds.push(`r.status = 'paid'`);
      break;
    case 'perdida':
      conds.push(`r.status = 'lost'`);
      break;
    case 'terminado':
      conds.push(`r.status IN ('completed', 'cancelled')`);
      break;
    case 'sin_flujo':
      conds.push('r.id IS NULL');
      break;
    case 'pausado':
      conds.push('s.paused_until > @now');
      break;
    default:
      break;
  }
  if (f.paso) {
    conds.push(`r.current_step = @paso AND r.status IN ${ACTIVE_IN}`);
    params.paso = f.paso;
  }
  return { sql: conds.length ? `AND ${conds.join(' AND ')}` : '', params };
}

const CHAT_SELECT = `
  SELECT c.id, c.name, c.phone, c.lid,
    lm.wa_timestamp AS last_at, lm.body AS last_body, lm.type AS last_type, lm.direction AS last_direction,
    lm.sent_by AS last_sent_by,
    (SELECT COUNT(*) FROM messages m WHERE m.connection_id = c.connection_id AND m.contact_id = c.id) AS messages,
    r.status AS run_status, r.current_step AS run_step, r.end_reason AS run_end_reason, f.name AS flow_name,
    s.paused_until,
    (SELECT group_concat(t.name, '|') FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
      WHERE ct.connection_id = c.connection_id AND ct.contact_id = c.id) AS tags
  FROM contacts c
  JOIN messages lm ON lm.id = (SELECT m.id FROM messages m WHERE m.connection_id = c.connection_id AND m.contact_id = c.id
                               ORDER BY m.wa_timestamp DESC, m.id DESC LIMIT 1)
  LEFT JOIN flow_runs r ON r.id = (SELECT x.id FROM flow_runs x WHERE x.connection_id = c.connection_id AND x.contact_id = c.id
                                   ORDER BY x.id DESC LIMIT 1)
  LEFT JOIN flows f ON f.id = r.flow_id
  LEFT JOIN chat_state s ON s.connection_id = c.connection_id AND s.contact_id = c.id
  WHERE c.connection_id = @conn`;

/** Chats con actividad, del más reciente al más antiguo. */
export function listChats(
  db: DB,
  connectionId: string,
  f: ChatFilters,
  now: Date,
  page: { limit: number; offset: number } = { limit: 50, offset: 0 },
): { rows: ChatListRow[]; total: number } {
  const w = chatWhere(f, now);
  const params = { ...w.params, conn: connectionId };
  const rows = db
    .prepare(`${CHAT_SELECT} ${w.sql} ORDER BY lm.wa_timestamp DESC, c.id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: page.limit, offset: page.offset }) as ChatListRow[];
  const total = (db.prepare(`SELECT COUNT(*) n FROM (${CHAT_SELECT} ${w.sql})`).get(params) as { n: number }).n;
  return { rows, total };
}

export function listTagNames(db: DB, connectionId: string): string[] {
  return (
    db
      .prepare(
        `SELECT t.name FROM tags t WHERE t.connection_id = ?
         AND EXISTS (SELECT 1 FROM contact_tags ct WHERE ct.tag_id = t.id) ORDER BY t.name`,
      )
      .all(connectionId) as { name: string }[]
  ).map((r) => r.name);
}

/** Pasos en los que hay clientas ahora mismo (para el filtro "paso"). */
export function listCurrentSteps(db: DB, connectionId: string): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT current_step FROM flow_runs WHERE connection_id = ? AND current_step IS NOT NULL
         AND status IN ${ACTIVE_IN} ORDER BY current_step`,
      )
      .all(connectionId) as { current_step: string }[]
  ).map((r) => r.current_step);
}

export function removeTag(db: DB, connectionId: string, contactId: number, name: string): boolean {
  return (
    db
      .prepare(
        `DELETE FROM contact_tags WHERE connection_id = ? AND contact_id = ?
         AND tag_id = (SELECT id FROM tags WHERE connection_id = ? AND name = ?)`,
      )
      .run(connectionId, contactId, connectionId, name).changes > 0
  );
}

export type Summary = {
  chatsToday: number;
  chats7d: number;
  activeRuns: number;
  waitingPayment: number;
  paid7d: number;
  paused: number;
  review: number;
  pendingJobs: number;
};

export function connectionSummary(db: DB, connectionId: string, now: Date, dayStart: Date): Summary {
  const n = (sql: string, ...p: unknown[]): number => (db.prepare(sql).get(connectionId, ...p) as { n: number }).n;
  const week = nowIso(new Date(now.getTime() - 7 * 86_400_000));
  return {
    chatsToday: n(`SELECT COUNT(DISTINCT contact_id) n FROM messages WHERE connection_id = ? AND direction = 'in' AND wa_timestamp >= ?`, nowIso(dayStart)),
    chats7d: n(`SELECT COUNT(DISTINCT contact_id) n FROM messages WHERE connection_id = ? AND direction = 'in' AND wa_timestamp >= ?`, week),
    activeRuns: n(`SELECT COUNT(*) n FROM flow_runs WHERE connection_id = ? AND status IN ${ACTIVE_IN}`),
    waitingPayment: n(`SELECT COUNT(*) n FROM flow_runs WHERE connection_id = ? AND status IN ('waiting_payment', 'asking_when')`),
    paid7d: n(`SELECT COUNT(*) n FROM flow_runs WHERE connection_id = ? AND status = 'paid' AND ended_at >= ?`, week),
    paused: n(`SELECT COUNT(*) n FROM chat_state WHERE connection_id = ? AND paused_until > ?`, nowIso(now)),
    review: n(
      `SELECT COUNT(*) n FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.connection_id = ? AND t.name = 'revisar'`,
    ),
    pendingJobs: n(`SELECT COUNT(*) n FROM scheduled_jobs WHERE connection_id = ? AND status = 'pending'`),
  };
}

export type WaLabelProblem = { etiqueta: string; resultado: 'no_business' | 'no_existe' | 'error'; veces: number };

/**
 * Etiquetas de WhatsApp que el flujo pidió y no se pudieron poner desde `since`
 * (solo las que siguen fallando: si la última vez salió bien, no se muestra).
 */
export function waLabelProblems(db: DB, connectionId: string, since: Date): WaLabelProblem[] {
  return db
    .prepare(
      `WITH e AS (
         SELECT json_extract(detail_json, '$.etiqueta') AS etiqueta, json_extract(detail_json, '$.resultado') AS resultado, id
         FROM flow_events WHERE connection_id = ? AND event = 'wa_label' AND created_at >= ?)
       SELECT etiqueta, resultado, (SELECT COUNT(*) FROM e e2 WHERE e2.etiqueta = e.etiqueta AND e2.resultado <> 'ok') AS veces
       FROM e WHERE id = (SELECT MAX(id) FROM e e3 WHERE e3.etiqueta = e.etiqueta) AND resultado <> 'ok'
       ORDER BY etiqueta`,
    )
    .all(connectionId, nowIso(since)) as WaLabelProblem[];
}
