import type { FlowRunRow } from '../db/repos/runs.js';
import { type FlowDefinition, isWaitStep, type Step } from './schema.js';

export type SituationInput = {
  /** La ejecución activa (o, si terminó, la última) con la definición de su flujo; undefined = sin flujo. */
  run: (Pick<FlowRunRow, 'status' | 'current_sequence' | 'current_step'> & { definition: FlowDefinition }) | undefined;
  /** Flujos que pueden iniciarse en este número (para decir con qué frase se inicia cada uno). */
  startFlows: FlowDefinition[];
  /** Etiquetas de la clienta. */
  tags: string[];
  /** Texto del flujo con sus variables resueltas. */
  render: (def: FlowDefinition, key: string) => string;
};

const STATUS_TEXT: Record<string, string> = {
  running: 'Está recibiendo los mensajes y el material automático.',
  waiting_payment: 'Ya recibió todo el material y los datos de transferencia; aún no hay un comprobante válido de su aporte.',
  paid: 'Ya pagó o aportó (comprobante validado) y recibió lo que se entrega por eso.',
  lost: 'Dijo que no le interesa pagar ni aportar.',
  completed: 'Terminó el flujo.',
  cancelled: 'El flujo anterior quedó detenido.',
};

/**
 * En qué parte del flujo está la clienta, en palabras, para la IA. Las frases propias de cada negocio
 * (con qué se inicia el flujo y qué se le preguntó) salen de la definición del flujo, no del código.
 */
export function describeSituation(input: SituationInput): string {
  const { run, tags } = input;
  const parts: string[] = [];
  if (!run) parts.push(notStarted(input.startFlows));
  else if (run.status === 'waiting_reply') parts.push(question(run, input.render));
  else parts.push(STATUS_TEXT[run.status] ?? `Estado del flujo: ${run.status}.`);
  if (tags.includes('revisar')) parts.push('Envió un comprobante que el equipo está revisando a mano.');
  if (tags.includes('dice que pagó') && !tags.includes('pagado')) parts.push('Dijo que ya pagó; se le pidió el comprobante.');
  return parts.join(' ');
}

/** Sin flujo: la primera frase de inicio de cada flujo encendido ("quiero coser" → "Quiero coser"). */
function notStarted(flows: FlowDefinition[]): string {
  const phrases = [
    ...new Set(
      flows
        .filter((d) => d.enabled !== false && d.triggers.length > 0)
        .map((d) => `"${d.triggers[0]!.charAt(0).toUpperCase()}${d.triggers[0]!.slice(1)}"`),
    ),
  ];
  if (phrases.length === 0) return 'No va en ningún flujo; puede ser su primer mensaje.';
  return `Todavía no inicia el flujo (no ha escrito ${phrases.join(' ni ')}); puede ser su primer mensaje.`;
}

/** Esperando respuesta: la última línea del último texto que envió el flujo antes de la espera. */
function question(run: NonNullable<SituationInput['run']>, render: SituationInput['render']): string {
  const def = run.definition;
  const steps = run.current_sequence ? (def.sequences[run.current_sequence]?.steps ?? []) : [];
  const at = steps.findIndex((st) => st.id === run.current_step);
  for (let i = (at < 0 ? steps.length : at) - 1; i >= 0; i--) {
    const st = steps[i]!;
    if (!('send' in st) || st.send !== 'text') continue;
    let text: string;
    try {
      text = render(def, st.text);
    } catch {
      break; // usa una variable que falta: descripción general
    }
    const last = text.trim().split('\n').at(-1)!.trim().slice(0, 200);
    if (last) return `Se le preguntó "${last}" y se espera su respuesta.`;
    break;
  }
  return 'Se le hizo una pregunta y se espera su respuesta.';
}

/** Un paso del flujo como lo ve la IA en la conversación (los archivos, entre corchetes). */
export function describeStep(def: FlowDefinition, step: Step, render: SituationInput['render']): string {
  if (isWaitStep(step)) return '[el flujo espera a que ella conteste]';
  if (step.send === 'text') return render(def, step.text);
  if (step.send === 'voice') return '[nota de voz de bienvenida]';
  if (step.send === 'image') return step.caption ? `[imagen] ${render(def, step.caption)}` : '[imagen]';
  return `[documento: ${step.filename}]`;
}
