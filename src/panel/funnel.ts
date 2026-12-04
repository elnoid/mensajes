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
  /** Nombre legible: la primera línea del texto, el nombre del PDF o "Nota de voz". */
  label: string;
  count: number;
};

/** Etapa del embudo resumido (inicio → respondieron → final de la secuencia → comprobante). */
export type FunnelStage = { label: string; count: number };

export type Funnel = {
  started: number;
  rows: FunnelRow[];
  statuses: { status: string; count: number }[];
  endReasons: { reason: string; count: number }[];
  events: { event: string; count: number }[];
  tags: { tag: string; count: number }[];
  stages: FunnelStage[];
};

const readable = (id: string): string => {
  const t = id.replace(/_/g, ' ').trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : t;
};

/** Primera línea de un texto del flujo, sin variables y corta: "¡Hola! 👋 Somos Anto y Leo 😍". */
export function firstLine(text: string | undefined, max = 60): string {
  const line = (text ?? '').replace(/\{\{[^}]*\}\}/g, '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const KIND: Record<string, FunnelRow['kind']> = { text: 'texto', voice: 'audio', image: 'imagen', document: 'documento' };

/**
 * Embudo de un flujo de la cuenta `owner` en uno o varios de sus números (las conversaciones
 * guardan en qué número ocurrieron).
 */
export function computeFunnel(
  db: DB,
  numbers: string[],
  owner: number | null,
  flowName: string,
  def: FlowDefinition,
  opts: { since: Date | null; version: number | null },
): Funnel {
  const runFilter = `SELECT r.id FROM flow_runs r JOIN flows f ON f.id = r.flow_id
    WHERE r.connection_id IN (SELECT value FROM json_each(@conns)) AND f.owner_id IS @owner AND f.name = @name AND (@since IS NULL OR r.started_at >= @since)
    AND (@version IS NULL OR r.flow_version = @version)`;
  const params = { conns: JSON.stringify(numbers), owner, name: flowName, since: opts.since ? nowIso(opts.since) : null, version: opts.version };

  const started = (db.prepare(`SELECT COUNT(*) n FROM (${runFilter})`).get(params) as { n: number }).n;
  const counts = new Map<string, number>();
  for (const r of db
    .prepare(
      `SELECT step_id, event, COUNT(DISTINCT flow_run_id) n FROM flow_events
       WHERE flow_run_id IN (${runFilter}) AND step_id IS NOT NULL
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
          rows.push({ sequence: name, id: r.id, kind: 'recordatorio', label: firstLine(def.texts[r.text]), count: counts.get(`${r.id}|followup_sent`) ?? 0 });
        }
        rows.push({ sequence: name, id: step.id, kind: 'espera', label: 'Contestaron y siguieron', count: counts.get(`${step.id}|reply_received`) ?? 0 });
      } else {
        const label =
          step.send === 'text'
            ? firstLine(def.texts[step.text])
            : step.send === 'document'
              ? step.filename
              : step.send === 'image'
                ? firstLine(step.caption ? def.texts[step.caption] : '') || readable(step.id)
                : readable(step.id);
        rows.push({ sequence: name, id: step.id, kind: KIND[step.send]!, label, count: counts.get(`${step.id}|step_sent`) ?? 0 });
      }
    }
    for (const f of seq.followups) {
      rows.push({ sequence: name, id: f.id, kind: 'seguimiento', label: firstLine(def.texts[f.text]), count: counts.get(`${f.id}|followup_sent`) ?? 0 });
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
      `SELECT event, COUNT(DISTINCT flow_run_id) count FROM flow_events WHERE flow_run_id IN (${runFilter}) AND (event LIKE 'intent:%' OR event LIKE 'receipt_%' OR event = 'reminder_scheduled'
       OR event = 'reminder_default') GROUP BY event ORDER BY count DESC`,
    )
    .all(params) as { event: string; count: number }[];
  const tags = db
    .prepare(
      `SELECT t.name AS tag, COUNT(DISTINCT ct.contact_id) count FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
       WHERE ct.connection_id IN (SELECT value FROM json_each(@conns))
       AND ct.contact_id IN (SELECT contact_id FROM flow_runs WHERE id IN (${runFilter}))
       GROUP BY t.name ORDER BY count DESC`,
    )
    .all(params) as { tag: string; count: number }[];
  // Embudo resumido: las respuestas que esperamos en la secuencia inicial, su final y el comprobante.
  const stages: FunnelStage[] = [{ label: 'Personas que escribieron', count: started }];
  const startSteps = def.sequences[def.start]!.steps;
  startSteps.forEach((step, i) => {
    if (!isWaitStep(step)) return;
    const asked = [...startSteps.slice(0, i)].reverse().find((s) => !isWaitStep(s) && s.send === 'text');
    const question = asked && !isWaitStep(asked) && asked.send === 'text' ? firstLine(def.texts[asked.text], 40) : '';
    stages.push({ label: question ? `Respondieron a «${question}»` : 'Respondieron', count: counts.get(`${step.id}|reply_received`) ?? 0 });
  });
  const last = startSteps.at(-1)!;
  if (!isWaitStep(last)) stages.push({ label: 'Recibieron todos los mensajes', count: counts.get(`${last.id}|step_sent`) ?? 0 });
  const valid = events.find((e) => e.event === 'receipt_valid')?.count ?? 0;
  if (def.receipt) stages.push({ label: 'Enviaron un comprobante válido', count: valid });
  return { started, rows, statuses, endReasons, events, tags, stages };
}
