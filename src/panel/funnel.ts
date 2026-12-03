import type { DB } from '../db/database.js';
import { nowIso } from '../db/database.js';
import { type FlowDefinition, isWaitStep } from '../flows/schema.js';

/**
 * Embudo de un flujo: de las ejecuciones iniciadas en el período, cuántas llegaron a cada paso.
 * Se calcula desde flow_events (step_sent, reply_received/reply_before_wait, followup_sent).
 */
export type FunnelRow = {
  sequence: string;
  id: string;
  kind: 'texto' | 'audio' | 'imagen' | 'documento' | 'espera' | 'recordatorio' | 'seguimiento';
  label: string;
  count: number;
};

export type Funnel = {
  started: number;
  rows: FunnelRow[];
  statuses: { status: string; count: number }[];
  endReasons: { reason: string; count: number }[];
  events: { event: string; count: number }[];
  tags: { tag: string; count: number }[];
};

const KIND: Record<string, FunnelRow['kind']> = { text: 'texto', voice: 'audio', image: 'imagen', document: 'documento' };

export function computeFunnel(
  db: DB,
  connectionId: string,
  flowName: string,
  def: FlowDefinition,
  opts: { since: Date | null; version: number | null },
): Funnel {
  const runFilter = `SELECT r.id FROM flow_runs r JOIN flows f ON f.id = r.flow_id
    WHERE r.connection_id = @conn AND f.name = @name AND (@since IS NULL OR r.started_at >= @since)
    AND (@version IS NULL OR r.flow_version = @version)`;
  const params = { conn: connectionId, name: flowName, since: opts.since ? nowIso(opts.since) : null, version: opts.version };

  const started = (db.prepare(`SELECT COUNT(*) n FROM (${runFilter})`).get(params) as { n: number }).n;
  const counts = new Map<string, number>();
  for (const r of db
    .prepare(
      `SELECT step_id, event, COUNT(DISTINCT flow_run_id) n FROM flow_events
       WHERE connection_id = @conn AND flow_run_id IN (${runFilter}) AND step_id IS NOT NULL
       AND event IN ('step_sent', 'reply_received', 'reply_before_wait', 'followup_sent')
       GROUP BY step_id, event`,
    )
    .all(params) as { step_id: string; event: string; n: number }[]) {
    const key = r.event === 'reply_before_wait' ? 'reply_received' : r.event;
    counts.set(`${r.step_id}|${key}`, (counts.get(`${r.step_id}|${key}`) ?? 0) + r.n);
  }

  const rows: FunnelRow[] = [];
  const sequences = [def.start, ...Object.keys(def.sequences).filter((s) => s !== def.start)];
  for (const name of sequences) {
    const seq = def.sequences[name]!;
    for (const step of seq.steps) {
      if (isWaitStep(step)) {
        for (const r of step.reminders) {
          rows.push({ sequence: name, id: r.id, kind: 'recordatorio', label: `recordatorio (${r.text})`, count: counts.get(`${r.id}|followup_sent`) ?? 0 });
        }
        rows.push({ sequence: name, id: step.id, kind: 'espera', label: 'respondió', count: counts.get(`${step.id}|reply_received`) ?? 0 });
      } else {
        const label = step.send === 'text' ? step.text : step.send === 'document' ? step.filename : step.file;
        rows.push({ sequence: name, id: step.id, kind: KIND[step.send]!, label, count: counts.get(`${step.id}|step_sent`) ?? 0 });
      }
    }
    for (const f of seq.followups) {
      rows.push({ sequence: name, id: f.id, kind: 'seguimiento', label: f.text, count: counts.get(`${f.id}|followup_sent`) ?? 0 });
    }
  }

  const statuses = db
    .prepare(`SELECT status, COUNT(*) count FROM flow_runs WHERE id IN (${runFilter}) GROUP BY status ORDER BY count DESC`)
    .all(params) as { status: string; count: number }[];
  const endReasons = db
    .prepare(
      `SELECT end_reason AS reason, COUNT(*) count FROM flow_runs WHERE id IN (${runFilter}) AND end_reason IS NOT NULL
       GROUP BY end_reason ORDER BY count DESC`,
    )
    .all(params) as { reason: string; count: number }[];
  const events = db
    .prepare(
      `SELECT event, COUNT(DISTINCT flow_run_id) count FROM flow_events WHERE connection_id = @conn
       AND flow_run_id IN (${runFilter}) AND (event LIKE 'intent:%' OR event LIKE 'receipt_%' OR event = 'reminder_scheduled'
       OR event = 'reminder_default') GROUP BY event ORDER BY count DESC`,
    )
    .all(params) as { event: string; count: number }[];
  const tags = db
    .prepare(
      `SELECT t.name AS tag, COUNT(DISTINCT ct.contact_id) count FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
       WHERE ct.connection_id = @conn AND ct.contact_id IN (SELECT contact_id FROM flow_runs WHERE id IN (${runFilter}))
       GROUP BY t.name ORDER BY count DESC`,
    )
    .all(params) as { tag: string; count: number }[];
  return { started, rows, statuses, endReasons, events, tags };
}
