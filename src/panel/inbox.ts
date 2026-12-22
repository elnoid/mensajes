import type { DB } from '../db/database.js';
import { ACTIVE_RUN_STATUSES } from '../db/repos/runs.js';
import { SERVICE_WINDOW_MS } from '../whatsapp/adapter.js';
import { CHAT_SELECT, type ChatFilters, type ChatListRow, chatWhere, idsJson, type Numbers } from './queries.js';

/** Bandeja de «Chats»: una sola lista, con vistas según qué hay que hacer. */
export const VISTAS = {
  esperan: 'Te esperan',
  vencer: 'Por vencer',
  bot: 'Con el bot',
  todos: 'Todos',
} as const;
export type Vista = keyof typeof VISTAS;

/** «Por vencer»: a la ventana de 24 h de la API oficial le queda menos que esto. */
export const VENCE_PRONTO_MS = 4 * 60 * 60_000;

export type InboxRow = ChatListRow & {
  /** Último mensaje de la clienta (`last_in_at` cuenta también las llamadas; `last_msg_at`, no). */
  last_in_at: string | null;
  last_msg_at: string | null;
  last_human_at: string | null;
  handled_at: string | null;
  /** Desde cuándo espera: su primer mensaje después de lo último que se le respondió. */
  waiting_since: string | null;
  /** Mensajes suyos sin ver en el panel, posteriores a lo último que se le envió. */
  unread: number;
  run_ended_at: string | null;
  last_intent: string | null;
  pay_status: string | null;
  pay_amount: number | null;
  pay_reason: string | null;
  paid_amount: number | null;
  next_job_kind: string | null;
  next_job_at: string | null;
  /** La IA tiene una respuesta en camino. */
  ai_pending: number;
  /** La IA dijo que su último mensaje lo tiene que responder una persona. */
  ai_needs_human: number;
};

export type InboxChat = InboxRow & {
  /** Le toca responder o revisar a la dueña. */
  waiting: boolean;
  /** Ventana de 24 h (null: el número va por QR y no la tiene). */
  window: { closesAt: string; open: boolean; soon: boolean } | null;
};

const INBOX_SQL = (where: string) => `
  SELECT q.*,
    (SELECT MIN(m.wa_timestamp) FROM messages m WHERE m.connection_id = q.connection_id AND m.contact_id = q.id AND m.direction = 'in'
       AND m.wa_timestamp > MAX(COALESCE(q.handled_at, ''),
         COALESCE((SELECT MAX(o.wa_timestamp) FROM messages o WHERE o.connection_id = q.connection_id AND o.contact_id = q.id
                     AND o.direction = 'out' AND o.wa_timestamp < q.last_in_at), ''))) AS waiting_since,
    (SELECT substr(e.event, 8) FROM flow_events e WHERE e.connection_id = q.connection_id AND e.flow_run_id = q.run_id
       AND e.event LIKE 'intent:%' ORDER BY e.id DESC LIMIT 1) AS last_intent,
    COALESCE((SELECT e.created_at >= q.last_in_at AND json_extract(e.detail_json, '$.needsHuman') = 1 FROM flow_events e
       WHERE e.connection_id = q.connection_id AND e.contact_id = q.id AND e.event = 'ai_reply' ORDER BY e.id DESC LIMIT 1), 0) AS ai_needs_human,
    EXISTS (SELECT 1 FROM scheduled_jobs a WHERE a.connection_id = q.connection_id AND a.contact_id = q.id
       AND a.kind = 'ai_reply' AND a.status IN ('pending', 'running')) AS ai_pending,
    p.status AS pay_status, p.amount AS pay_amount, p.reason AS pay_reason,
    (SELECT pv.amount FROM payments pv WHERE pv.connection_id = q.connection_id AND pv.contact_id = q.id AND pv.status = 'valid'
       ORDER BY pv.id DESC LIMIT 1) AS paid_amount,
    j.kind AS next_job_kind, j.run_at AS next_job_at
  FROM (SELECT b.*, r2.ended_at AS run_ended_at, s2.handled_at,
      (SELECT MAX(m.wa_timestamp) FROM messages m WHERE m.connection_id = b.connection_id AND m.contact_id = b.id AND m.direction = 'in') AS last_in_at,
      (SELECT MAX(m.wa_timestamp) FROM messages m WHERE m.connection_id = b.connection_id AND m.contact_id = b.id AND m.direction = 'in'
         AND m.type <> 'call') AS last_msg_at,
      (SELECT MAX(m.wa_timestamp) FROM messages m WHERE m.connection_id = b.connection_id AND m.contact_id = b.id
         AND m.direction = 'out' AND m.sent_by = 'human') AS last_human_at,
      (SELECT COUNT(*) FROM messages m WHERE m.connection_id = b.connection_id AND m.contact_id = b.id AND m.direction = 'in'
         AND m.id > MAX(COALESCE(s2.read_message_id, 0), COALESCE((SELECT MAX(o.id) FROM messages o WHERE o.connection_id = b.connection_id
           AND o.contact_id = b.id AND o.direction = 'out'), 0))) AS unread
    FROM (${CHAT_SELECT} ${where}) b
    LEFT JOIN flow_runs r2 ON r2.id = b.run_id
    LEFT JOIN chat_state s2 ON s2.connection_id = b.connection_id AND s2.contact_id = b.id) q
  LEFT JOIN payments p ON p.id = (SELECT y.id FROM payments y WHERE y.connection_id = q.connection_id AND y.contact_id = q.id
                                  ORDER BY y.id DESC LIMIT 1)
  LEFT JOIN scheduled_jobs j ON j.id = (SELECT z.id FROM scheduled_jobs z WHERE z.connection_id = q.connection_id
                                        AND z.contact_id = q.id AND z.status = 'pending' ORDER BY z.run_at LIMIT 1)`;

export const isPausedRow = (r: Pick<InboxRow, 'paused_until'>, now: Date): boolean =>
  Boolean(r.paused_until && r.paused_until > now.toISOString());

/** ¿Le toca a la dueña? Deja de esperar cuando ella responde o marca «No requiere respuesta». */
export function isWaiting(r: InboxRow, now: Date): boolean {
  if (!r.last_in_at) return false;
  const attended = [r.last_human_at, r.handled_at].filter((x): x is string => Boolean(x)).sort().at(-1);
  if (attended && r.last_in_at <= attended) return false;
  if (r.ai_needs_human) return true;
  if (r.pay_status === 'doubtful' && r.run_status !== 'paid') return true;
  const wroteLast = r.last_direction === 'in';
  if (isPausedRow(r, now)) return wroteLast;
  if (!wroteLast) return r.run_status === 'waiting_payment' && !r.next_job_at && r.last_intent !== null;
  if (r.ai_pending) return false;
  switch (r.run_status) {
    case 'running':
    case 'waiting_reply':
      return false; // sigue el flujo
    case null:
    case 'waiting_payment':
    case 'asking_when':
      return true;
    default:
      // Terminado: solo si escribió después (el «no» que cerró el flujo no espera respuesta).
      return !r.run_ended_at || r.last_in_at > r.run_ended_at || ['pausa', 'error', 'atraso'].includes(r.run_end_reason ?? '');
  }
}

function toChat(r: InboxRow, now: Date, official: (connectionId: string) => boolean): InboxChat {
  let window: InboxChat['window'] = null;
  if (official(r.connection_id)) {
    const closes = r.last_msg_at ? new Date(r.last_msg_at).getTime() + SERVICE_WINDOW_MS : 0;
    const left = closes - now.getTime();
    window = { closesAt: new Date(closes).toISOString(), open: left > 0, soon: left > 0 && left <= VENCE_PRONTO_MS };
  }
  return { ...r, waiting: isWaiting(r, now), window };
}

/**
 * Urgencia: primero a quienes se les cierra pronto la ventana de 24 h (la que vence antes, arriba) y
 * después quienes llevan más tiempo esperando.
 */
export function byUrgency(a: InboxChat, b: InboxChat): number {
  const soonA = a.window?.soon ?? false;
  const soonB = b.window?.soon ?? false;
  if (soonA !== soonB) return soonA ? -1 : 1;
  if (soonA) return a.window!.closesAt.localeCompare(b.window!.closesAt) || a.id - b.id;
  return (a.waiting_since ?? a.last_at).localeCompare(b.waiting_since ?? b.last_at) || a.id - b.id;
}

const isActive = (r: InboxRow): boolean => (ACTIVE_RUN_STATUSES as readonly string[]).includes(r.run_status ?? '');

/** A la ventana de 24 h le queda poco y la conversación todavía interesa. */
export function expiresSoon(c: InboxChat): boolean {
  return Boolean(c.window?.soon) && (c.waiting || isActive(c) || c.run_status === null);
}

/** Chats de esos números con algún mensaje desde `since` (para las notificaciones). */
export function recentInbox(db: DB, numbers: Numbers, since: Date, now: Date, official: (connectionId: string) => boolean): InboxChat[] {
  const raw = db.prepare(INBOX_SQL('AND lm.wa_timestamp >= @since')).all({ conns: idsJson(numbers), since: since.toISOString() }) as InboxRow[];
  return raw.map((r) => toChat(r, now, official));
}

/** En qué vistas cae un chat. */
function inVista(c: InboxChat, v: Vista, now: Date): boolean {
  switch (v) {
    case 'esperan':
      return c.waiting;
    case 'vencer':
      // Quien ya pagó o cerró no interesa, salvo que esté esperando.
      return expiresSoon(c);
    case 'bot':
      return !c.waiting && isActive(c) && !isPausedRow(c, now);
    default:
      return true;
  }
}

/** Chats de una vista (los primeros `limit`) y cuántos hay en cada una, con los mismos filtros. */
export function listInbox(
  db: DB,
  numbers: Numbers,
  f: ChatFilters,
  now: Date,
  opts: { vista: Vista; limit: number; official: (connectionId: string) => boolean },
): { rows: InboxChat[]; counts: Record<Vista, number> } {
  const w = chatWhere(f, now);
  const raw = db
    .prepare(`${INBOX_SQL(w.sql)} ORDER BY q.last_at DESC, q.id DESC`)
    .all({ ...w.params, conns: idsJson(numbers) }) as InboxRow[];
  const all = raw.map((r) => toChat(r, now, opts.official));
  const views = {} as Record<Vista, InboxChat[]>;
  for (const v of Object.keys(VISTAS) as Vista[]) views[v] = all.filter((c) => inVista(c, v, now));
  if (opts.vista === 'esperan' || opts.vista === 'vencer') views[opts.vista].sort(byUrgency);
  const counts = Object.fromEntries(Object.entries(views).map(([k, v]) => [k, v.length])) as Record<Vista, number>;
  return { rows: views[opts.vista].slice(0, opts.limit), counts };
}
