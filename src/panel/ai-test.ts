import type { ChatLine, Intent, IntentClassifier, ReplyWriter, WhenParser } from '../ai/types.js';
import type { AiStage } from '../db/repos/ai-settings.js';
import { asksForReminder, isClearNo, isExitWord, matchesTrigger, mightBeNo } from '../flows/normalize.js';
import { type FlowDefinition, isWaitStep } from '../flows/schema.js';
import { describeSituation } from '../flows/situation.js';
import { describeWhen } from '../flows/when-text.js';

/**
 * «Probar la IA» del panel: una conversación de mentira con la clienta que imita lo que haría el bot
 * (iniciar el flujo con su frase, seguir la secuencia, entender «ya pagué» o «después») y pide a la IA
 * la respuesta que daría, con el contexto y la «situación» reales. No toca WhatsApp ni la base de las
 * clientas: el estado viaja en el formulario.
 */

/** Servicios de IA que usa la prueba (en el bot real, Claude; en la demo y los tests, simulados). */
export type AiTester = { intents: IntentClassifier; when: WhenParser; replies: ReplyWriter };

/**
 * Líneas de la conversación de prueba: `c` clienta, `a` mensaje automático del flujo, `n` respuesta de
 * la IA y `s` nota para quien prueba (lo que haría el bot), que no se le muestra a la IA.
 */
export type TestLine = { kind: 'c' | 'a' | 'n' | 's'; text: string };

export type TestState = {
  /** null = la clienta no va en ningún flujo. */
  flow: string | null;
  stage: AiStage;
  tags: string[];
  lines: TestLine[];
};

/** Momentos desde los que se puede empezar una prueba dentro de un flujo. */
export const TEST_STAGES = ['waiting_reply', 'waiting_payment', 'asking_when', 'paid', 'lost', 'completed'] as const;
export const MAX_TEST_LINES = 60;
export const MAX_TEST_TEXT = 2000;

const INTENT_TEXT: Record<Exclude<Intent, 'otro'>, string> = {
  ya_pague: 'dice que ya pagó',
  pago_mas_tarde: 'pagará más adelante',
  no_me_interesa: 'no le interesa',
};

type Render = (def: FlowDefinition, key: string, extra?: Record<string, string>) => string;

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Cómo ve la IA un paso del flujo que se envió (igual que en el historial del bot). */
function stepLines(def: FlowDefinition, steps: FlowDefinition['sequences'][string]['steps'], render: Render): TestLine[] {
  const out: TestLine[] = [];
  for (const st of steps) {
    if (!('send' in st)) continue;
    if (st.send === 'text') out.push({ kind: 'a', text: render(def, st.text) });
    else if (st.send === 'voice') out.push({ kind: 'a', text: '[nota de voz de bienvenida]' });
    else if (st.send === 'image') out.push({ kind: 'a', text: st.caption ? `[imagen] ${render(def, st.caption)}` : '[imagen]' });
    else out.push({ kind: 'a', text: `[documento: ${st.filename}]` });
  }
  return out;
}

/** Primera espera de respuesta de la secuencia de inicio (la pregunta del flujo), o -1. */
function firstWait(def: FlowDefinition): number {
  return (def.sequences[def.start]?.steps ?? []).findIndex((st) => !('send' in st));
}

/** La clienta escribe la frase de inicio: el flujo envía su secuencia hasta la primera pregunta (o entera). */
function startFlow(name: string, def: FlowDefinition, render: Render): { state: Omit<TestState, 'lines' | 'tags'>; lines: TestLine[] } {
  const seq = def.sequences[def.start]!;
  const wait = firstWait(def);
  if (wait >= 0) return { state: { flow: name, stage: 'waiting_reply' }, lines: stepLines(def, seq.steps.slice(0, wait), render) };
  return { state: { flow: name, stage: seq.end }, lines: stepLines(def, seq.steps, render) };
}

/** Conversación de partida para el momento elegido (lo que ya le habría enviado el flujo). */
export function initialState(flow: { name: string; def: FlowDefinition } | null, stage: AiStage, render: Render): TestState {
  if (!flow) return { flow: null, stage: 'sin_flujo', tags: [], lines: [] };
  const { name, def } = flow;
  const seq = def.sequences[def.start]!;
  const lines: TestLine[] = [{ kind: 'c', text: capitalize(def.triggers[0] ?? 'hola') }];
  const wait = firstWait(def);
  if (stage === 'waiting_reply' && wait >= 0) {
    return { flow: name, stage, tags: [], lines: [...lines, ...stepLines(def, seq.steps.slice(0, wait), render)] };
  }
  lines.push(...stepLines(def, wait >= 0 ? seq.steps.slice(0, wait) : seq.steps, render));
  if (wait >= 0) lines.push({ kind: 'c', text: 'Sí' }, ...stepLines(def, seq.steps.slice(wait + 1), render));
  const tags: string[] = [];
  const intentReply = (intent: Exclude<Intent, 'otro'>, says: string) => {
    lines.push({ kind: 'c', text: says });
    const reply = def.intents[intent]?.reply;
    if (reply) lines.push({ kind: 'a', text: render(def, reply) });
    const tag = def.intents[intent]?.tag;
    if (tag) tags.push(tag);
  };
  if (stage === 'asking_when') intentReply('pago_mas_tarde', 'Ahora no puedo, ¿me lo recuerdas más adelante?');
  if (stage === 'lost') intentReply('no_me_interesa', 'No me interesa, gracias');
  if (stage === 'paid' && def.receipt) {
    lines.push({ kind: 'c', text: '[imagen]' });
    lines.push(...stepLines(def, def.sequences[def.receipt.valid.sequence]?.steps ?? [], render));
    if (def.receipt.valid.tag) tags.push(def.receipt.valid.tag);
  }
  return { flow: name, stage, tags, lines };
}

export type TestTurn = {
  state: TestState;
  /** El bot real le pediría a la IA una respuesta libre a este mensaje. */
  askAi: boolean;
};

/**
 * La clienta escribe `text`: lo que haría el bot antes de la respuesta de la IA (igual que el motor:
 * primero la frase de inicio de un flujo, después según el momento del flujo en que va).
 */
export async function clientMessage(input: {
  state: TestState;
  text: string;
  /** Flujos que se inician en este número (con su frase). */
  startFlows: { name: string; def: FlowDefinition }[];
  def: FlowDefinition | null;
  render: Render;
  /** La IA respondería en ese momento del flujo (tiene prompt y el momento está marcado). */
  aiAnswers: (flow: string, stage: AiStage) => boolean;
  ai: Pick<AiTester, 'intents' | 'when'>;
  ids: { connectionId: string; now: Date; timeZone: string };
}): Promise<TestTurn> {
  const { text, def, render, ai, ids } = input;
  const state: TestState = { ...input.state, tags: [...input.state.tags], lines: [...input.state.lines, { kind: 'c', text }] };
  const note = (t: string) => state.lines.push({ kind: 's', text: t });

  const active = state.stage === 'waiting_reply' || state.stage === 'waiting_payment' || state.stage === 'asking_when';
  if (state.flow && def && active && isExitWord(text, def.exit_words ?? [])) {
    state.stage = 'completed';
    note('Escribió una palabra de salida: el flujo termina y no se le envía nada más.');
    return { state, askAi: false };
  }
  const starts = input.startFlows.find((f) => f.def.enabled !== false && matchesTrigger(text, f.def.triggers));
  if (starts) {
    const started = startFlow(starts.name, starts.def, render);
    Object.assign(state, started.state, { tags: [] });
    state.lines.push(...started.lines);
    note(`Escribió la frase de inicio de «${starts.name}»: el flujo empieza y la IA no responde este mensaje.`);
    return { state, askAi: false };
  }
  if (!state.flow || !def) return { state, askAi: true };

  if (state.stage === 'waiting_reply') {
    const seq = def.sequences[def.start]!;
    const wait = firstWait(def);
    const waitStep = seq.steps[wait];
    if (waitStep && isWaitStep(waitStep) && waitStep.on_no) {
      const no =
        isClearNo(text) ||
        (mightBeNo(text) && (await ai.intents.classify({ connectionId: ids.connectionId, contactId: null, text, recent: [] })) === 'no_me_interesa');
      if (no) {
        state.stage = 'lost';
        if (waitStep.on_no.tag) state.tags.push(waitStep.on_no.tag);
        note('Dijo que no: el flujo se corta y no se le envía nada más.');
        return { state, askAi: false };
      }
    }
    state.lines.push(...stepLines(def, seq.steps.slice(wait + 1), render));
    state.stage = seq.end;
    note('Contestó la pregunta: el flujo sigue con sus mensajes y, al terminar, la IA revisa si hay algo que responder.');
    return { state, askAi: true };
  }

  if (state.stage === 'waiting_payment' || state.stage === 'asking_when') {
    const recent: ChatLine[] = state.lines
      .slice(0, -1)
      .filter((l) => l.kind !== 's')
      .slice(-8)
      .map((l) => ({ from: l.kind === 'c' ? 'clienta' : 'negocio', text: l.text, at: ids.now, ...(l.kind === 'a' ? { auto: true } : {}) }));
    const intent = await ai.intents.classify({ connectionId: ids.connectionId, contactId: null, text, recent });
    const decisive = intent === 'ya_pague' || intent === 'no_me_interesa';
    if (state.stage === 'asking_when' && !decisive) {
      const when = await ai.when.parse({ connectionId: ids.connectionId, contactId: null, text, now: ids.now, timeZone: ids.timeZone });
      if (!when && input.aiAnswers(state.flow, 'asking_when')) {
        note('No dijo una fecha: contesta la IA y el flujo sigue esperando cuándo recordárselo.');
        return { state, askAi: true };
      }
      const confirm = def.intents.pago_mas_tarde?.confirm;
      const cuando = when ? describeWhen(when.at, when.explicitTime, ids.now, ids.timeZone) : 'mañana';
      if (confirm) state.lines.push({ kind: 'a', text: render(def, confirm, { cuando }) });
      state.stage = 'waiting_payment';
      note(when ? `El bot lo toma como la fecha del recordatorio: ${cuando}.` : 'El bot no entendió una fecha: se lo recordaría mañana.');
      return { state, askAi: false };
    }
    const action = intent === 'otro' ? undefined : def.intents[intent];
    if (intent === 'pago_mas_tarde' && action?.reminder && !asksForReminder(text) && input.aiAnswers(state.flow, 'waiting_payment')) {
      if (action.tag && !state.tags.includes(action.tag)) state.tags.push(action.tag);
      note('El bot entendió que pagará más adelante: ya no le envía los seguimientos y responde la IA con tu prompt.');
      return { state, askAi: true };
    }
    if (intent !== 'otro' && action) {
      if (action.tag && !state.tags.includes(action.tag)) state.tags.push(action.tag);
      if (action.end) state.stage = action.end;
      else if (action.reminder) state.stage = 'asking_when';
      if (action.reply) state.lines.push({ kind: 'a', text: render(def, action.reply) });
      note(`El bot entendió que ${INTENT_TEXT[intent]} y siguió el flujo: la IA no responde este mensaje.`);
      return { state, askAi: false };
    }
    return { state, askAi: true };
  }
  return { state, askAi: true };
}

/** Lo que recibe la IA como «situación» en este momento de la prueba. */
export function testSituation(state: TestState, def: FlowDefinition | null, startFlows: FlowDefinition[], render: Render): string {
  const run =
    state.flow && def
      ? {
          status: state.stage as Exclude<AiStage, 'sin_flujo'>,
          current_sequence: def.start,
          current_step: state.stage === 'waiting_reply' ? (def.sequences[def.start]?.steps[firstWait(def)]?.id ?? null) : null,
          definition: def,
        }
      : undefined;
  return describeSituation({ run, startFlows, tags: state.tags, render: (d, k) => render(d, k) });
}

/** La conversación como la ve la IA (sin las notas de la prueba), las últimas 20 líneas. */
export function testHistory(state: TestState, now: Date): ChatLine[] {
  return state.lines
    .filter((l) => l.kind !== 's')
    .slice(-20)
    .map((l) => ({ from: l.kind === 'c' ? 'clienta' : 'negocio', text: l.text, at: now, ...(l.kind === 'a' ? { auto: true } : {}) }));
}

/** El estado viaja en el formulario como `linea` = "c:texto" (y `etiqueta`); se valida al volver. */
export function encodeLines(lines: TestLine[]): string[] {
  return lines.map((l) => `${l.kind}:${l.text}`);
}

export function decodeLines(raw: string[]): TestLine[] {
  return raw
    .map((r) => ({ kind: r.slice(0, 1), text: r.slice(2, 2 + MAX_TEST_TEXT) }))
    .filter((l): l is TestLine => ['c', 'a', 'n', 's'].includes(l.kind) && l.text.length > 0)
    .slice(-MAX_TEST_LINES);
}
