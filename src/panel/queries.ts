import type { DB } from '../db/database.js';
import { nowIso } from '../db/database.js';
import { ACTIVE_RUN_STATUSES } from '../db/repos/runs.js';

/**
 * Consultas de lectura del panel. Todas filtran por connection_id: un número, o varios de la misma
 * cuenta (vista «Todos mis números»).
 */
export type Numbers = string | string[];

/** Lista de números como JSON, para `connection_id IN (SELECT value FROM json_each(?))`. */
export const idsJson = (n: Numbers): string => JSON.stringify(typeof n === 'string' ? [n] : n);
const IN_IDS = 'IN (SELECT value FROM json_each(?))';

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

/** `id`: un solo chat (para saber en qué está el que se tiene abierto). */
export type ChatFilters = { q?: string; tag?: string; estado?: Estado; paso?: string; id?: number };

export type ChatListRow = {
  id: number;
  connection_id: string;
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
  run_id: number | null;
  flow_id: number | null;
  run_sequence: string | null;
  paused_until: string | null;
  tags: string | null;
};

export function chatWhere(f: ChatFilters, now: Date): { sql: string; params: Record<string, unknown> } {
  const conds: string[] = [];
  const params: Record<string, unknown> = { now: nowIso(now) };
  const q = f.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, '');
    // También lo que se dijo en el chat, desde 3 letras.
    const body = q.length >= 3
      ? `OR EXISTS (SELECT 1 FROM messages b WHERE b.connection_id = c.connection_id AND b.contact_id = c.id AND b.body LIKE @q ESCAPE '\\')`
      : '';
    conds.push(`(c.name LIKE @q ESCAPE '\\' ${digits.length >= 3 ? 'OR c.phone LIKE @digits' : ''} ${body})`);
    params.q = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    if (digits.length >= 3) params.digits = `%${digits}%`;
  }
  if (f.id !== undefined) {
    conds.push('c.id = @id');
    params.id = f.id;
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

export const CHAT_SELECT = `
  SELECT c.id, c.connection_id, c.name, c.phone, c.lid,
    lm.wa_timestamp AS last_at, lm.body AS last_body, lm.type AS last_type, lm.direction AS last_direction,
    lm.sent_by AS last_sent_by,
    (SELECT COUNT(*) FROM messages m WHERE m.connection_id = c.connection_id AND m.contact_id = c.id) AS messages,
    r.status AS run_status, r.current_step AS run_step, r.end_reason AS run_end_reason, f.name AS flow_name,
    r.id AS run_id, r.flow_id, r.current_sequence AS run_sequence,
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
  WHERE c.connection_id IN (SELECT value FROM json_each(@conns))`;

/** Chats con actividad, del más reciente al más antiguo. */
export function listChats(
  db: DB,
  numbers: Numbers,
  f: ChatFilters,
  now: Date,
  page: { limit: number; offset: number } = { limit: 50, offset: 0 },
): { rows: ChatListRow[]; total: number } {
  const w = chatWhere(f, now);
  const params = { ...w.params, conns: idsJson(numbers) };
  const rows = db
    .prepare(`${CHAT_SELECT} ${w.sql} ORDER BY lm.wa_timestamp DESC, c.id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: page.limit, offset: page.offset }) as ChatListRow[];
  const total = (db.prepare(`SELECT COUNT(*) n FROM (${CHAT_SELECT} ${w.sql})`).get(params) as { n: number }).n;
  return { rows, total };
}

export function listTagNames(db: DB, numbers: Numbers): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT t.name FROM tags t WHERE t.connection_id ${IN_IDS}
         AND EXISTS (SELECT 1 FROM contact_tags ct WHERE ct.tag_id = t.id) ORDER BY t.name`,
      )
      .all(idsJson(numbers)) as { name: string }[]
  ).map((r) => r.name);
}

/** Pasos en los que hay clientas ahora mismo (para el filtro "paso"). */
export function listCurrentSteps(db: DB, numbers: Numbers): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT current_step FROM flow_runs WHERE connection_id ${IN_IDS} AND current_step IS NOT NULL
         AND status IN ${ACTIVE_IN} ORDER BY current_step`,
      )
      .all(idsJson(numbers)) as { current_step: string }[]
  ).map((r) => r.current_step);
}

export type Summary = {
  /** Personas que entraron al flujo hoy. */
  startedToday: number;
  activeRuns: number;
  waitingPayment: number;
  paid7d: number;
  paused: number;
  review: number;
  pendingJobs: number;
};

export function connectionSummary(db: DB, numbers: Numbers, now: Date, dayStart: Date): Summary {
  const ids = idsJson(numbers);
  const n = (sql: string, ...p: unknown[]): number => (db.prepare(sql).get(ids, ...p) as { n: number }).n;
  const week = nowIso(new Date(now.getTime() - 7 * 86_400_000));
  return {
    startedToday: n(`SELECT COUNT(*) n FROM flow_runs WHERE connection_id ${IN_IDS} AND started_at >= ?`, nowIso(dayStart)),
    activeRuns: n(`SELECT COUNT(*) n FROM flow_runs WHERE connection_id ${IN_IDS} AND status IN ${ACTIVE_IN}`),
    waitingPayment: n(`SELECT COUNT(*) n FROM flow_runs WHERE connection_id ${IN_IDS} AND status IN ('waiting_payment', 'asking_when')`),
    paid7d: n(`SELECT COUNT(*) n FROM flow_runs WHERE connection_id ${IN_IDS} AND status = 'paid' AND ended_at >= ?`, week),
    paused: n(`SELECT COUNT(*) n FROM chat_state WHERE connection_id ${IN_IDS} AND paused_until > ?`, nowIso(now)),
    review: n(
      `SELECT COUNT(*) n FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.connection_id ${IN_IDS} AND t.name = 'revisar'`,
    ),
    pendingJobs: n(`SELECT COUNT(*) n FROM scheduled_jobs WHERE connection_id ${IN_IDS} AND status = 'pending'`),
  };
}

/** Definición (JSON sin validar) de una versión de flujo por id; para mostrar pasos e intenciones. */
export function flowDefinitionById(db: DB, flowId: number): unknown {
  const row = db.prepare('SELECT definition_json FROM flows WHERE id = ?').get(flowId) as
    | { definition_json: string }
    | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.definition_json) as unknown;
  } catch {
    return null;
  }
}

/* ── Resumen de ventas: llegadas y compras por hora o día, y por flujo ── */

/** Una columna del gráfico: clientas que entraron a un flujo y aportes válidos (cantidad y monto). */
export type SalesPoint = { arrived: number; paid: number; amount: number };

/**
 * Llegadas (flujos iniciados) y compras (comprobantes válidos, por el día en que llegaron) entre
 * `from` (incluido) y `to` (excluido). `bucketOf` dice en qué columna cae cada instante (-1: fuera).
 */
export function salesByBucket(
  db: DB,
  numbers: Numbers,
  from: Date,
  to: Date,
  size: number,
  bucketOf: (iso: string) => number,
): { points: SalesPoint[]; totals: SalesPoint } {
  const range = [idsJson(numbers), nowIso(from), nowIso(to)];
  const points = Array.from({ length: size }, () => ({ arrived: 0, paid: 0, amount: 0 }));
  for (const r of db
    .prepare(`SELECT started_at AS at FROM flow_runs WHERE connection_id ${IN_IDS} AND started_at >= ? AND started_at < ?`)
    .all(...range) as { at: string }[]) {
    const p = points[bucketOf(r.at)];
    if (p) p.arrived += 1;
  }
  for (const r of db
    .prepare(
      `SELECT created_at AS at, COALESCE(amount, 0) AS amount FROM payments
       WHERE connection_id ${IN_IDS} AND status = 'valid' AND created_at >= ? AND created_at < ?`,
    )
    .all(...range) as { at: string; amount: number }[]) {
    const p = points[bucketOf(r.at)];
    if (p) {
      p.paid += 1;
      p.amount += r.amount;
    }
  }
  const totals = points.reduce(
    (a, p) => ({ arrived: a.arrived + p.arrived, paid: a.paid + p.paid, amount: a.amount + p.amount }),
    { arrived: 0, paid: 0, amount: 0 },
  );
  return { points, totals };
}

/** Ventas de un flujo en el período; `name` null = aportes que no vienen de ningún flujo. */
export type FlowSales = SalesPoint & { name: string | null };

/** Llegadas y compras del período agrupadas por nombre de flujo, de más a menos monto. */
export function salesByFlow(db: DB, numbers: Numbers, from: Date, to: Date): FlowSales[] {
  const range = [idsJson(numbers), nowIso(from), nowIso(to)];
  const rows = new Map<string | null, FlowSales>();
  const row = (name: string | null) => {
    let r = rows.get(name);
    if (!r) rows.set(name, (r = { name, arrived: 0, paid: 0, amount: 0 }));
    return r;
  };
  for (const r of db
    .prepare(
      `SELECT f.name, COUNT(*) n FROM flow_runs r JOIN flows f ON f.id = r.flow_id
       WHERE r.connection_id ${IN_IDS} AND r.started_at >= ? AND r.started_at < ? GROUP BY f.name`,
    )
    .all(...range) as { name: string; n: number }[]) {
    row(r.name).arrived = r.n;
  }
  for (const r of db
    .prepare(
      `SELECT f.name, COUNT(*) n, SUM(COALESCE(p.amount, 0)) amount FROM payments p
       LEFT JOIN flow_runs r ON r.id = p.flow_run_id LEFT JOIN flows f ON f.id = r.flow_id
       WHERE p.connection_id ${IN_IDS} AND p.status = 'valid' AND p.created_at >= ? AND p.created_at < ? GROUP BY f.name`,
    )
    .all(...range) as { name: string | null; n: number; amount: number }[]) {
    const x = row(r.name);
    x.paid = r.n;
    x.amount = r.amount;
  }
  return [...rows.values()].sort(
    (a, b) => b.amount - a.amount || b.paid - a.paid || b.arrived - a.arrived || (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff'),
  );
}
