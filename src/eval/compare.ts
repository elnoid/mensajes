import type { ChatLine, Intent, IntentClassifier, ReplyWriter, WhenParser } from '../ai/types.js';
import { describeWhen } from '../flows/when-text.js';
import { asksForReminder, isExitWord, matchesTrigger, normalizeText } from '../flows/normalize.js';
import type { FlowDefinition } from '../flows/schema.js';
import { describeSituation } from '../flows/situation.js';
import type { ExportChat } from './whatsapp-export.js';

/**
 * Comparación de la IA con conversaciones reales (exportadas de WhatsApp, atendidas por Sendy o por
 * una persona): en cada punto en que la clienta escribió, qué hizo el negocio y qué haría este bot
 * (iniciar el flujo, entender «ya pagué», o la respuesta de la IA con el prompt del flujo y la situación).
 */

export type Stage = 'sin_flujo' | 'waiting_reply' | 'waiting_payment' | 'asking_when' | 'paid' | 'lost' | 'completed';

export type Line = { from: 'clienta' | 'negocio'; text: string; at: Date; auto: boolean };

export type Turn = {
  chat: string;
  contactName: string;
  /** Mensajes de la clienta de este punto (seguidos, sin respuesta entre medio). */
  client: Line[];
  /** Conversación hasta este punto, incluidos los mensajes de la clienta. */
  history: Line[];
  flow: string | null;
  stage: Stage;
  tags: string[];
  /** Lo que respondió el negocio después (hasta el siguiente mensaje de la clienta). */
  actual: Line[];
};

export type FlowRef = { name: string; def: FlowDefinition };

type Effect =
  | { kind: 'start'; index: number }
  | { kind: 'tag'; tag: string }
  | { kind: 'stage'; stage: Stage }
  | { kind: 'auto' };

/** Texto comparable: sin tildes, emojis ni signos. */
function key(text: string): string {
  return normalizeText(text)
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** El trozo más largo de una plantilla sin variables (para reconocerla aunque {{banco}} cambie). */
function templatePiece(template: string): string {
  return template
    .split(/\{\{[^}]*\}\}/)
    .map(key)
    .sort((a, b) => b.length - a.length)[0]!;
}

type Matcher = { flow: string; piece: string; effect: Effect };

/** Qué textos de cada flujo se reconocen en el chat y qué dicen del momento en que va la clienta. */
export function flowMatchers(flows: FlowRef[]): Matcher[] {
  const out: Matcher[] = [];
  for (const { name, def } of flows) {
    const add = (textKey: string | undefined, effect: Effect) => {
      const t = textKey ? def.texts[textKey] : undefined;
      if (!t) return;
      const piece = templatePiece(t);
      if (piece.length >= 8) out.push({ flow: name, piece, effect });
    };
    const start = def.sequences[def.start]?.steps ?? [];
    start.forEach((st, index) => {
      if ('send' in st && st.send === 'text') add(st.text, { kind: 'start', index });
      if ('send' in st && st.send === 'image' && st.caption) add(st.caption, { kind: 'start', index });
      if ('reminders' in st) st.reminders.forEach((r) => add(r.text, { kind: 'auto' }));
    });
    for (const seq of Object.values(def.sequences)) seq.followups.forEach((f) => add(f.text, { kind: 'auto' }));
    const i = def.intents;
    if (i.ya_pague?.reply) add(i.ya_pague.reply, i.ya_pague.tag ? { kind: 'tag', tag: i.ya_pague.tag } : { kind: 'auto' });
    if (i.pago_mas_tarde?.reply) add(i.pago_mas_tarde.reply, { kind: 'stage', stage: 'asking_when' });
    add(i.pago_mas_tarde?.confirm, { kind: 'stage', stage: 'waiting_payment' });
    add(i.pago_mas_tarde?.reminder, { kind: 'auto' });
    if (i.no_me_interesa?.reply) add(i.no_me_interesa.reply, { kind: 'stage', stage: i.no_me_interesa.end ?? 'lost' });
    if (def.receipt) {
      for (const st of def.sequences[def.receipt.valid.sequence]?.steps ?? []) {
        if ('send' in st && st.send === 'text') add(st.text, { kind: 'stage', stage: 'paid' });
      }
    }
  }
  // Los trozos largos primero: un texto corto ("ahora te enviamos todo") no gana a uno más preciso.
  return out.sort((a, b) => b.piece.length - a.piece.length);
}

function matchFlowText(text: string, matchers: Matcher[]): Matcher | undefined {
  const k = key(text);
  if (k.length < 8) return undefined;
  return matchers.find((m) => k.includes(m.piece) || (m.piece.length > 40 && m.piece.includes(k) && k.length > 30));
}

/**
 * Quién es el negocio en cada chat: `override`, o el remitente que aparece en más chats; con un solo
 * chat, el que envió textos del flujo.
 */
export function businessSender(chats: ExportChat[], matchers: Matcher[], override?: string): string | null {
  if (override) return override;
  const inChats = new Map<string, number>();
  for (const c of chats) for (const s of new Set(c.messages.map((m) => m.sender))) inChats.set(s, (inChats.get(s) ?? 0) + 1);
  const ranked = [...inChats.entries()].sort((a, b) => b[1] - a[1]);
  if (chats.length > 1 && ranked[0] && ranked[0][1] > 1 && ranked[0][1] > (ranked[1]?.[1] ?? 0)) return ranked[0][0];
  const flowSender = chats.flatMap((c) => c.messages).find((m) => matchFlowText(m.text, matchers));
  return flowSender?.sender ?? null;
}

/** Arma los puntos a comparar de un chat (cada grupo de mensajes seguidos de la clienta). */
export function buildTurns(chat: ExportChat, business: string, flows: FlowRef[], matchers = flowMatchers(flows)): Turn[] {
  const contactName = chat.messages.find((m) => m.sender !== business)?.sender ?? 'Clienta';
  const turns: Turn[] = [];
  const history: Line[] = [];
  let flow: string | null = null;
  let stage: Stage = 'sin_flujo';
  let tags: string[] = [];
  let pending: Turn | null = null;

  const waitIndex = (name: string) => {
    const def = flows.find((f) => f.name === name)?.def;
    return def ? (def.sequences[def.start]?.steps ?? []).findIndex((st) => !('send' in st)) : -1;
  };
  const endOf = (name: string): Stage => {
    const def = flows.find((f) => f.name === name)?.def;
    return (def?.sequences[def.start]?.end as Stage | undefined) ?? 'waiting_payment';
  };

  for (const m of chat.messages) {
    if (m.sender !== business) {
      const line: Line = { from: 'clienta', text: m.text, at: m.at, auto: false };
      history.push(line);
      if (!pending || pending.actual.length > 0) {
        pending = { chat: chat.file, contactName, client: [], history: [], flow, stage, tags: [...tags], actual: [] };
        turns.push(pending);
      }
      pending.client.push(line);
      pending.history = [...history];
      continue;
    }
    const hit = matchFlowText(m.text, matchers);
    const media = /^\[(imagen|nota de voz|video|documento|archivo)/.test(m.text);
    const auto = m.auto ?? (Boolean(hit) || (media && flow !== null));
    if (hit) {
      const e = hit.effect;
      if (e.kind === 'start') {
        if (hit.flow !== flow || e.index === 0) {
          if (hit.flow !== flow || stage !== 'waiting_reply') tags = [];
          flow = hit.flow;
        }
        const wait = waitIndex(hit.flow);
        stage = wait >= 0 && e.index < wait ? 'waiting_reply' : endOf(hit.flow);
      } else if (e.kind === 'tag') {
        flow ??= hit.flow;
        if (!tags.includes(e.tag)) tags.push(e.tag);
      } else if (e.kind === 'stage') {
        flow ??= hit.flow;
        stage = e.stage;
      }
    }
    const line: Line = { from: 'negocio', text: m.text, at: m.at, auto };
    history.push(line);
    if (pending) pending.actual.push(line);
  }
  return turns;
}

export type Verdict =
  | { kind: 'inicia_flujo'; flow: string }
  | { kind: 'salida' }
  | { kind: 'intencion'; intent: Exclude<Intent, 'otro'>; reply: string | null }
  | { kind: 'fecha'; cuando: string | null }
  | { kind: 'comprobante' }
  | { kind: 'momento_apagado' }
  | { kind: 'sin_contexto' }
  | { kind: 'ia'; respond: boolean; reply: string; needsHuman: boolean; humanReason: string | null; situation: string; context: string }
  | { kind: 'ia_error'; situation: string };

export type CompareServices = { intents: IntentClassifier; when: WhenParser; replies: ReplyWriter };

export type CompareOptions = {
  flows: FlowRef[];
  /** Flujos que se inician en el número (con su frase). */
  startFlows: FlowRef[];
  services: CompareServices;
  /** Prompt del flujo ya con sus variables (null = sin flujo o el flujo no tiene prompt). */
  contextFor: (flow: string | null) => { text: string; label: string } | null;
  stageOn: (flow: string | null, stage: Stage) => boolean;
  render: (def: FlowDefinition, key: string, extra?: Record<string, string>) => string;
  connectionId: string;
  timeZone: string;
};

function takeWhileAuto(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const l of lines) {
    if (!l.auto) break;
    out.push(l);
  }
  return out;
}

const toChat = (l: Line): ChatLine => ({ from: l.from, text: l.text, at: l.at, ...(l.auto ? { auto: true } : {}) });

/** Qué haría este bot en un punto de la conversación (igual que el motor: flujo primero, después la IA). */
export async function evaluateTurn(turn: Turn, o: CompareOptions): Promise<Verdict> {
  const last = turn.client[turn.client.length - 1]!;
  const now = last.at;
  const def = turn.flow ? (o.flows.find((f) => f.name === turn.flow)?.def ?? null) : null;
  const active = turn.stage === 'waiting_reply' || turn.stage === 'waiting_payment' || turn.stage === 'asking_when';
  if (def && active && turn.client.some((l) => isExitWord(l.text, def.exit_words ?? []))) return { kind: 'salida' };
  const starts = o.startFlows.find((f) => f.def.enabled !== false && turn.client.some((l) => matchesTrigger(l.text, f.def.triggers)));
  if (starts) return { kind: 'inicia_flujo', flow: starts.name };

  const aiAnswers = (s: Stage) => o.stageOn(turn.flow, s) && Boolean(o.contextFor(turn.flow));
  if (def && (turn.stage === 'waiting_payment' || turn.stage === 'asking_when')) {
    if (/^\[(imagen|documento|archivo)/.test(last.text)) return { kind: 'comprobante' };
    const recent = turn.history.slice(0, -1).slice(-8).map(toChat);
    const intent = await o.services.intents.classify({ connectionId: o.connectionId, contactId: null, text: last.text, recent });
    const decisive = intent === 'ya_pague' || intent === 'no_me_interesa';
    if (turn.stage === 'asking_when' && !decisive) {
      const when = await o.services.when.parse({ connectionId: o.connectionId, contactId: null, text: last.text, now, timeZone: o.timeZone });
      if (when || !aiAnswers('asking_when')) {
        return { kind: 'fecha', cuando: when ? describeWhen(when.at, when.explicitTime, now, o.timeZone) : null };
      }
    }
    const action = intent === 'otro' || (turn.stage === 'asking_when' && !decisive) ? undefined : def.intents[intent];
    const laterToAi = intent === 'pago_mas_tarde' && action?.reminder && !asksForReminder(last.text) && aiAnswers('waiting_payment');
    if (intent !== 'otro' && action && !laterToAi) {
      return { kind: 'intencion', intent, reply: action.reply ? o.render(def, action.reply) : null };
    }
  }

  // Esperando respuesta, contestar sigue el flujo y la IA responde al terminar la secuencia.
  const stage: Stage = turn.stage === 'waiting_reply' && def ? ((def.sequences[def.start]?.end as Stage) ?? 'waiting_payment') : turn.stage;
  if (!o.stageOn(turn.flow, stage)) return { kind: 'momento_apagado' };
  const context = o.contextFor(turn.flow);
  if (!context) return { kind: 'sin_contexto' };
  const situation = describeSituation({
    run: def && stage !== 'sin_flujo' ? { status: stage, current_sequence: def.start, current_step: null, definition: def } : undefined,
    startFlows: o.startFlows.map((f) => f.def),
    tags: turn.tags,
    render: (d, k) => o.render(d, k),
  });
  // Lo que el flujo le habría enviado antes de que responda la IA (el resto de la secuencia).
  const sentAfter = turn.stage === 'waiting_reply' ? takeWhileAuto(turn.actual) : [];
  const result = await o.services.replies.write({
    connectionId: o.connectionId,
    contactId: null,
    prompt: context.text,
    contactName: turn.contactName,
    situation,
    history: [...turn.history, ...sentAfter].slice(-20).map(toChat),
    now,
    timeZone: o.timeZone,
  });
  if (!result) return { kind: 'ia_error', situation };
  return { kind: 'ia', ...result, situation, context: context.label };
}
