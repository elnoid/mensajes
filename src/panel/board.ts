import type { DB } from '../db/database.js';
import { fmtShort } from './html.js';
import { JOB_KIND, messagePreview, runLabel } from './labels.js';
import { type BoardRow, flowDefinitionById } from './queries.js';

/** Lo que el tablero necesita de un flujo: pasos por secuencia y etiquetas de las intenciones. */
type FlowInfo = { sequences: Record<string, string[]>; intentTags: Record<string, string> };

function readFlowInfo(def: unknown): FlowInfo {
  const info: FlowInfo = { sequences: {}, intentTags: {} };
  if (!def || typeof def !== 'object') return info;
  const d = def as { sequences?: Record<string, { steps?: { id?: unknown }[] }>; intents?: Record<string, { tag?: unknown }> };
  for (const [name, seq] of Object.entries(d.sequences ?? {})) {
    info.sequences[name] = (seq.steps ?? []).map((s) => (typeof s.id === 'string' ? s.id : '')).filter(Boolean);
  }
  for (const [name, intent] of Object.entries(d.intents ?? {})) {
    if (typeof intent.tag === 'string') info.intentTags[name] = intent.tag;
  }
  return info;
}

/** "te_lo_mando" → "Te lo mando". */
export function humanize(id: string): string {
  const s = id.replace(/_/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

export type Card = {
  row: BoardRow;
  reason: string;
  /** Avance en la secuencia actual (solo mientras el bot conversa). */
  progress: { step: number; total: number; label: string } | null;
  urgent: boolean;
};

const money = (n: number): string => `$${n.toLocaleString('es-CL')}`;

/** Convierte filas del tablero en tarjetas: una frase de por qué está ahí y el avance. */
export class BoardDescriber {
  private readonly flows = new Map<number, FlowInfo>();

  constructor(
    private readonly db: DB,
    private readonly connectionId: string,
    private readonly now: Date,
    private readonly timezone: string,
  ) {}

  private flow(id: number | null): FlowInfo | null {
    if (id === null) return null;
    let info = this.flows.get(id);
    if (!info) {
      info = readFlowInfo(flowDefinitionById(this.db, this.connectionId, id));
      this.flows.set(id, info);
    }
    return info;
  }

  private when(iso: string): string {
    return fmtShort(iso, this.now, this.timezone);
  }

  describe(r: BoardRow): Card {
    const flow = this.flow(r.flow_id);
    let progress: Card['progress'] = null;
    if (flow && r.run_sequence && r.run_step && (r.run_status === 'running' || r.run_status === 'waiting_reply')) {
      const steps = flow.sequences[r.run_sequence] ?? [];
      const i = steps.indexOf(r.run_step);
      if (i >= 0) progress = { step: i + 1, total: steps.length, label: humanize(r.run_step) };
    }
    return { row: r, reason: this.reason(r, flow), progress, urgent: r.carril === 'atencion' };
  }

  private reason(r: BoardRow, flow: FlowInfo | null): string {
    const next = r.next_job_at ? this.when(r.next_job_at) : '';
    if (r.paused_until && r.paused_until > this.now.toISOString()) return `Bot pausado hasta ${this.when(r.paused_until)}`;
    if (r.pay_status === 'doubtful' && r.run_status !== 'paid') {
      return `Comprobante por revisar${r.pay_reason ? `: ${r.pay_reason}` : ''}`;
    }
    if (!r.run_status) {
      const preview = messagePreview(r.last_type, r.last_body).slice(0, 80);
      return r.last_direction === 'in' ? `Escribió fuera del flujo: «${preview}»` : 'Sin flujo';
    }
    switch (r.run_status) {
      case 'running':
        return 'Recibiendo los mensajes del flujo';
      case 'waiting_reply':
        return next ? `Esperando su respuesta · próximo envío ${next}` : 'Esperando su respuesta';
      case 'asking_when':
        return 'Le preguntamos cuándo puede hacer el aporte';
      case 'waiting_payment': {
        if (next && r.next_job_kind === 'reminder') return `Pidió que le recordemos ${next}`;
        if (next) return `Próximo ${JOB_KIND[r.next_job_kind ?? ''] ?? 'envío'} ${next}`;
        if (r.last_intent) {
          const tag = flow?.intentTags[r.last_intent] ?? humanize(r.last_intent);
          return `«${tag}»: revisa si llegó el aporte`;
        }
        return r.last_direction === 'out' ? `Último seguimiento ${this.when(r.last_at)}, sin respuesta` : 'Respondió; revisa el chat';
      }
      case 'paid':
        return r.paid_amount ? `Aporte de ${money(r.paid_amount)} confirmado` : 'Aporte confirmado';
      default:
        return runLabel(r.run_status, r.run_end_reason);
    }
  }
}
