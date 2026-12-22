import type { DB } from '../db/database.js';
import { fmtShort } from './html.js';
import { type InboxChat, isPausedRow } from './inbox.js';
import { JOB_KIND, runLabel } from './labels.js';
import { flowDefinitionById } from './queries.js';

/** Lo que la bandeja necesita de un flujo: pasos por secuencia y etiquetas de las intenciones. */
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

export type Tone = 'alerta' | 'acento' | 'ok' | 'gris';

/** Una frase de en qué está el chat, con su color. */
export type Card = { row: InboxChat; state: string; tone: Tone };

const money = (n: number): string => `$${n.toLocaleString('es-CL')}`;

/** "1 h 10 min", "25 min". */
export function fmtLeft(ms: number): string {
  const min = Math.max(1, Math.floor(ms / 60_000));
  const h = Math.floor(min / 60);
  return h === 0 ? `${min} min` : min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}

/** Convierte filas de la bandeja en fichas: por qué te espera o qué está haciendo el bot. */
export class BoardDescriber {
  private readonly flows = new Map<number, FlowInfo>();

  constructor(
    private readonly db: DB,
    private readonly now: Date,
    private readonly timezone: string,
  ) {}

  private flow(id: number | null): FlowInfo | null {
    if (id === null) return null;
    let info = this.flows.get(id);
    if (!info) {
      info = readFlowInfo(flowDefinitionById(this.db, id));
      this.flows.set(id, info);
    }
    return info;
  }

  private when(iso: string): string {
    return fmtShort(iso, this.now, this.timezone);
  }

  describe(r: InboxChat): Card {
    const left = r.window?.soon ? `Ventana vence en ${fmtLeft(new Date(r.window.closesAt).getTime() - this.now.getTime())}` : null;
    const closed = r.window && !r.window.open ? 'solo con plantilla' : null;
    if (r.waiting) return { row: r, state: [this.pending(r), left ?? closed].filter(Boolean).join(' · '), tone: 'alerta' };
    const [state, tone] = this.status(r);
    if (left && tone !== 'ok') return { row: r, state: `${left} · ${state}`, tone: 'acento' };
    return { row: r, state: [state, closed].filter(Boolean).join(' · '), tone };
  }

  /** Por qué te espera. */
  private pending(r: InboxChat): string {
    if (r.pay_status === 'doubtful' && r.run_status !== 'paid') return `Revisa su comprobante${r.pay_reason ? `: ${r.pay_reason}` : ''}`;
    if (isPausedRow(r, this.now)) return 'Bot pausado, te toca responder';
    if (r.ai_needs_human) return 'La IA pide que respondas tú';
    if (r.run_status === null) return 'Escribió fuera del flujo';
    if (r.run_status === 'waiting_payment' && r.last_direction === 'out' && r.last_intent) {
      const tag = this.flow(r.flow_id)?.intentTags[r.last_intent] ?? humanize(r.last_intent);
      return `«${tag}»: falta el comprobante`;
    }
    if (r.run_status === 'paid') return 'Ya pagó y te escribió';
    return 'Te escribió y nadie le ha respondido';
  }

  private status(r: InboxChat): [string, Tone] {
    const next = r.next_job_at ? this.when(r.next_job_at) : '';
    if (isPausedRow(r, this.now)) return [`Bot pausado hasta ${this.when(r.paused_until!)}`, 'gris'];
    switch (r.run_status) {
      case null:
        return ['Sin flujo', 'gris'];
      case 'running': {
        const steps = (r.run_sequence && this.flow(r.flow_id)?.sequences[r.run_sequence]) || [];
        const i = r.run_step ? steps.indexOf(r.run_step) : -1;
        return [`El bot está enviando${i >= 0 ? `, paso ${i + 1} de ${steps.length}` : ''}`, 'gris'];
      }
      case 'waiting_reply':
        return [next ? `Esperando su respuesta · próximo envío ${next}` : 'Esperando su respuesta', 'gris'];
      case 'asking_when':
        return ['Le preguntamos cuándo puede hacer el aporte', 'gris'];
      case 'waiting_payment':
        if (next && r.next_job_kind === 'reminder') return [`Pidió que le recordemos ${next}`, 'gris'];
        if (next) return [`Esperando aporte · ${JOB_KIND[r.next_job_kind ?? ''] ?? 'envío'} ${next}`, 'gris'];
        return ['Esperando aporte', 'gris'];
      case 'paid':
        return [r.paid_amount ? `Pagó ${money(r.paid_amount)}` : 'Pagó', 'ok'];
      default:
        return [runLabel(r.run_status, r.run_end_reason), 'gris'];
    }
  }
}
