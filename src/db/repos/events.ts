import { type DB, nowIso } from '../database.js';

export type FlowEventRow = {
  id: number;
  connection_id: string;
  contact_id: number | null;
  flow_run_id: number | null;
  step_id: string | null;
  event: string;
  detail_json: string | null;
  created_at: string;
};

/** Pagó: falta ponerle «Pagado» a mano en WhatsApp Business. */
export const SALE_TO_LABEL = 'sale_to_label';

export type SaleToLabel = { id: number; connection_id: string; contact_id: number; name: string | null; phone: string | null; created_at: string };

/** Ventas por etiquetar en esos números desde `since`. */
export function salesToLabel(db: DB, ids: string[], since: Date): SaleToLabel[] {
  return db
    .prepare(
      `SELECT e.id, e.connection_id, e.contact_id, c.name, c.phone, e.created_at
       FROM flow_events e JOIN contacts c ON c.id = e.contact_id AND c.connection_id = e.connection_id
       WHERE e.event = ? AND e.created_at >= ? AND e.connection_id IN (SELECT value FROM json_each(?)) ORDER BY e.id`,
    )
    .all(SALE_TO_LABEL, nowIso(since), JSON.stringify(ids)) as SaleToLabel[];
}

export function logFlowEvent(
  db: DB,
  e: { connectionId: string; contactId?: number | null; runId?: number | null; stepId?: string | null; event: string; detail?: unknown; at: Date },
): void {
  db.prepare(
    `INSERT INTO flow_events (connection_id, contact_id, flow_run_id, step_id, event, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    e.connectionId,
    e.contactId ?? null,
    e.runId ?? null,
    e.stepId ?? null,
    e.event,
    e.detail === undefined ? null : JSON.stringify(e.detail),
    nowIso(e.at),
  );
}

export function listFlowEvents(db: DB, connectionId: string, runId?: number): FlowEventRow[] {
  return db
    .prepare(
      'SELECT * FROM flow_events WHERE connection_id = ? AND (? IS NULL OR flow_run_id = ?) ORDER BY id',
    )
    .all(connectionId, runId ?? null, runId ?? null) as FlowEventRow[];
}

/** true si hubo un evento de ese tipo desde `since` (opcionalmente de un contacto). */
export function lastEventSince(db: DB, connectionId: string, event: string, since: Date, contactId?: number): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM flow_events WHERE connection_id = ? AND event = ? AND created_at >= ?
         AND (? IS NULL OR contact_id = ?) LIMIT 1`,
      )
      .get(connectionId, event, nowIso(since), contactId ?? null, contactId ?? null),
  );
}
