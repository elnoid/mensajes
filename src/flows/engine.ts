import path from 'node:path';
import type { AiServices, ChatLine, Intent } from '../ai/types.js';
import { localDayAt } from '../core/time.js';
import { SHORT_PAUSE_MS, scaleDelay } from '../core/time-scale.js';
import { clearPause, getChatState, isPaused, markChatHandled } from '../db/repos/chat-state.js';
import { getConnection, setConnectionAiPrompt, setQuietHours } from '../db/repos/connections.js';
import {
  aiContextHash,
  effectiveAiContext,
  getActiveAiContext,
  lastFileAiContextHash,
  syncAiContextFromFile,
} from '../db/repos/ai-contexts.js';
import {
  type AiStage,
  aiConfigImported,
  aiStageOn,
  type AiStatus,
  aiStatusFor,
  getAiSettings,
  markAiConfigImported,
  setAiSettings,
} from '../db/repos/ai-settings.js';
import { type ContactRow, getContact, toRef } from '../db/repos/contacts.js';
import { lastEventSince, logFlowEvent } from '../db/repos/events.js';
import { countAiCalls } from '../db/repos/ai-calls.js';
import { getMessageByWaId, hasIncomingAfter, incomingTextsAfter, listMessages, type MessageRow } from '../db/repos/messages.js';
import { approvePayment, findOperationUsedByOther, insertPayment, listPayments } from '../db/repos/payments.js';
import {
  activeFlowsForConnection,
  type FlowRow,
  flowOwnerOf,
  getActiveFlow,
  getFlowById,
  syncFlowFromFile,
} from '../db/repos/flows.js';
import {
  cancelJob,
  cancelRunJobs,
  finishJob,
  insertJob,
  type JobKind,
  type JobRow,
  listJobs,
  listPendingForContact,
  moveJob,
  rescheduleJob,
} from '../db/repos/jobs.js';
import {
  createRun,
  endRun,
  type FinalRunStatus,
  type FlowRunRow,
  getActiveRun,
  getRun,
  lastRun,
  isActiveStatus,
  reopenRun,
  updateRun,
} from '../db/repos/runs.js';
import { addPanelNotice } from '../db/repos/panel-notices.js';
import { addTag, listContactTags, removeTag } from '../db/repos/tags.js';
import { describeSituation } from './situation.js';
import { describeContact } from '../pipeline/format.js';
import { saveIncomingMedia } from '../pipeline/media.js';
import type { ConnectionRuntime } from '../pipeline/runtime.js';
import { sendMediaToContact, sendTemplateToContact, sendToContact } from '../pipeline/sender.js';
import { replyWindow } from '../pipeline/window.js';
import { applyQuiet, isQuiet, type QuietHours, quietEnd } from '../scheduler/quiet.js';
import { Scheduler } from '../scheduler/scheduler.js';
import type { ChatPresence, IncomingMessage, OutgoingMedia } from '../whatsapp/adapter.js';
import { chatJidFor, selfChatJid } from '../whatsapp/jid.js';
import { type ConnectionSetup, flowVariables, parseFlowDefinition } from './loader.js';
import { asksForReminder, isClearNo, isExitWord, matchesTrigger, mightBeNo } from './normalize.js';
import { describeWhen } from './when-text.js';
import { type FlowDefinition, type IntentActionDef, isWaitStep, renderText, type SendStepDef } from './schema.js';

export type EngineOptions = {
  rt: ConnectionRuntime;
  setup: ConnectionSetup;
  /** Servicios con IA (Claude). null: la IA queda apagada. */
  ai: AiServices | null;
  /** ¿Hay clave de la API para este número (la de su dueña)? Sin esto, sí. */
  aiReady?: () => boolean;
  /** Servicios sin IA (palabras clave, comprobantes dudosos, sin respuestas libres). */
  basicAi: AiServices;
  /** Azar inyectable (0..1) para las pausas humanizadas. */
  random?: () => number;
  /**
   * Solo desarrollo: divide por este factor las esperas mayores de 60 s
   * (seguimiento de 30 min → 30 s con 60). 1 = tiempo real.
   */
  timeScale?: number;
  /** Variación de las pausas cortas: 0,3 = ±30 %. */
  jitter?: number;
  /** Si devuelve false (conexión caída), los jobs esperan. */
  canRun?: () => boolean;
};

/** Qué pasó con un mensaje entrante (para registro y tests). */
export type MessageOutcome =
  | 'stored'
  | 'started'
  | 'restarted'
  | 'reply_continues'
  | 'reply_no'
  | 'exit'
  | 'deferred'
  | `intent:${Exclude<Intent, 'otro'>}`
  | 'when_scheduled'
  | 'receipt_valid'
  | 'receipt_doubtful'
  | 'receipt_not_receipt';

type StepPayload = { sequence: string; index: number };
/** `waitStep`: recordatorio de una espera (solo vale mientras se sigue esperando en ese paso). */
type TextPayload = { text: string; waitStep?: string };
type PresenceHint = { contact: ContactRow; presence: ChatPresence } | null;

/** Espera con "escribiendo…" antes de respuestas, seguimientos y recordatorios. */
const TYPING_MS = 2_000;
/** La IA espera este silencio de la clienta antes de responder (agrupa mensajes seguidos). */
export const DEBOUNCE_MS = 8_000;
/** Al terminar la secuencia, la respuesta pendiente sale a los pocos segundos. */
const AFTER_SEQUENCE_MS = 3_000;
/** Respaldo: si la secuencia sigue en curso, se vuelve a mirar en este plazo. */
const SEQUENCE_RECHECK_MS = 30_000;
/** Mensajes de la conversación que recibe la IA como contexto. */
const HISTORY_LINES = 20;
/** Resultados tras los que la IA puede responder (lo demás ya lo respondió el flujo). */
const REPLYABLE = new Set<MessageOutcome>(['stored', 'deferred', 'reply_continues', 'receipt_not_receipt']);

/** Resultado de aprobar un comprobante a mano (`sequence`: el bot le está enviando la secuencia de «pagó»). */
export type ApproveResult = { ok: true; sequence: boolean } | { ok: false; reason: string };

/**
 * Motor de flujo de una conexión. Cada paso y cada espera es un job en scheduled_jobs;
 * el estado de cada clienta vive en flow_runs. Nada depende de la memoria del proceso.
 */
export class FlowEngine {
  readonly scheduler: Scheduler;
  private readonly rt: ConnectionRuntime;
  private readonly random: () => number;
  private readonly timeScale: number;
  private readonly jitter: number;
  private readonly definitions = new Map<number, FlowDefinition>();
  private activeFlows: FlowRow[] = [];
  /** Etiquetas de WhatsApp a poner al terminar la transacción en curso (ver applyPendingLabels). */
  private readonly pendingLabels: { run: FlowRunRow; contact: ContactRow; label: string }[] = [];

  constructor(private readonly opts: EngineOptions) {
    this.rt = opts.rt;
    this.random = opts.random ?? Math.random;
    this.timeScale = Math.max(1, opts.timeScale ?? 1);
    this.jitter = opts.jitter ?? 0.3;
    this.scheduler = new Scheduler({
      db: opts.rt.db,
      connectionId: opts.rt.connectionId,
      clock: opts.rt.clock,
      log: opts.rt.log,
      handler: (job) => this.handleJob(job),
      onFailed: (job, err) => this.onJobFailed(job, err),
      ...(opts.canRun ? { canRun: opts.canRun } : {}),
    });
  }

  /** Guarda los flujos (versionados) y el horario de silencio; recupera jobs interrumpidos. */
  init(): void {
    const { db, connectionId } = this.rt;
    const { setup } = this.opts;
    if (setup.quiet !== undefined) setQuietHours(db, connectionId, setup.quiet?.start ?? null, setup.quiet?.end ?? null);
    if (setup.configured) setConnectionAiPrompt(db, connectionId, setup.ai?.promptName ?? null);
    // Flujos de archivo que lista config.json: se importan a la cuenta dueña del número y quedan marcados en él.
    const owner = flowOwnerOf(db, connectionId);
    for (const f of setup.flows) {
      const off = parseFlowDefinition({ ...f.definition, enabled: false }).flow;
      const { row, replacedPanel, keptOff } = syncFlowFromFile(db, owner, connectionId, f.definition.name, f.json, f.hash, off);
      if (keptOff) this.rt.log.warn({ flujo: row.name, version: row.version }, 'flows/<nombre>.json cambió: versión nueva, pero sigue apagado');
      if (replacedPanel) {
        this.rt.log.warn({ flujo: row.name, version: row.version }, 'flows/<nombre>.json cambió: reemplaza la versión editada en el panel');
      }
      if (row.hash === f.hash) this.definitions.set(row.id, f.definition);
    }
    this.reloadFlows();
    this.importConfigAi();
    this.scheduler.recover();
  }

  /**
   * Vuelve a leer qué flujos corren en este número: los de su dueña marcados para él, cada uno en su
   * versión activa (tras editar, cambiar de versión o cambiar "Dónde funciona" en el panel).
   */
  /**
   * Compatibilidad con el "ia" de config.json: el texto de prompts/<nombre>.md es el prompt del flujo
   * con ese nombre (o, si no hay uno, de cada flujo de este número). Entra tal cual como versión nueva
   * solo si el archivo cambió (como flows/*.json); lo demás se maneja en la IA de cada flujo. La primera
   * vez, el límite pasa a la cuenta si no tenía uno.
   */
  private importConfigAi(): void {
    const { db, connectionId, log } = this.rt;
    const ai = this.opts.setup.ai;
    if (!ai) return;
    const owner = flowOwnerOf(db, connectionId);
    const now = this.rt.now();
    const names = this.activeFlows.map((f) => f.name);
    const targets = names.includes(ai.promptName) ? [ai.promptName] : names;
    // El archivo que antes se importó como contexto general ya está copiado en los flujos (migración 10):
    // si no cambió desde entonces, no reemplaza lo que se editó en el panel.
    const importedAsGeneral = lastFileAiContextHash(db, owner, null) === aiContextHash(ai.template);
    db.transaction(() => {
      for (const flow of targets) {
        if (importedAsGeneral && getActiveAiContext(db, owner, flow) && !lastFileAiContextHash(db, owner, flow)) continue;
        const { row, replacedPanel } = syncAiContextFromFile(db, owner, flow, ai.template);
        if (replacedPanel) {
          log.warn({ prompt: ai.promptName, flujo: flow, version: row.version }, 'prompts/<nombre>.md cambió: reemplaza el prompt editado en el panel');
        }
      }
      if (aiConfigImported(db, connectionId)) return;
      if (!getAiSettings(db, owner).saved) setAiSettings(db, owner, { dailyLimit: ai.dailyLimit }, null, now);
      markAiConfigImported(db, connectionId, now);
      log.info({ prompt: ai.promptName, flujos: targets }, '"ia" de config.json importado como prompt de la IA del flujo');
    })();
  }

  /** Permiso de la cuenta (aiStatusFor) más la clave de la API de su dueña. */
  private aiStatus(): AiStatus | { active: false; owner: AiStatus['owner']; reason: 'sin_clave' } {
    const status = aiStatusFor(this.rt.db, this.rt.connectionId);
    return status.active && this.opts.aiReady?.() === false ? { active: false, owner: status.owner, reason: 'sin_clave' } : status;
  }

  /** Servicios para este momento: con IA si el número puede usarla (y hay clave), si no, sin IA. */
  private services(): AiServices {
    return this.opts.ai && this.aiStatus().active ? this.opts.ai : this.opts.basicAi;
  }

  reloadFlows(): void {
    this.activeFlows = activeFlowsForConnection(this.rt.db, this.rt.connectionId);
  }

  get flowNames(): string[] {
    return this.activeFlows.map((f) => f.name);
  }

  // ───────────────────────────── mensajes entrantes ─────────────────────────────

  async onMessage(contact: ContactRow, msg: IncomingMessage): Promise<MessageOutcome> {
    const outcome = await this.route(contact, msg);
    if (REPLYABLE.has(outcome) && this.opts.ai && this.aiStatus().active) this.scheduleAiReply(contact);
    return outcome;
  }

  private async route(contact: ContactRow, msg: IncomingMessage): Promise<MessageOutcome> {
    if (this.exitIfAsked(contact, msg)) return 'exit';
    for (const flow of this.activeFlows) {
      const def = this.definition(flow.id);
      if (def.enabled !== false && matchesTrigger(msg.text, def.triggers)) return this.startRun(contact, flow, msg);
    }

    const run = getActiveRun(this.rt.db, this.rt.connectionId, contact.id);
    if (!run) return 'stored';
    const def = this.definition(run.flow_id);

    switch (run.status) {
      case 'waiting_reply':
        return this.continueAfterReply(run, def, contact, msg);
      case 'waiting_payment':
      case 'asking_when': {
        if (isReceiptCandidate(msg)) return this.handleReceipt(run, def, contact, msg);
        if (!msg.text) return 'stored';
        const intent = await this.services().intents.classify({
          connectionId: this.rt.connectionId,
          contactId: contact.id,
          text: msg.text,
          recent: this.history(contact, 8, msg.id),
        });
        const decisive = intent === 'ya_pague' || intent === 'no_me_interesa';
        if (run.status === 'asking_when' && !decisive) return this.handleWhen(run, def, contact, msg.text);
        const action = intent === 'otro' ? undefined : def.intents[intent];
        if (intent === 'pago_mas_tarde' && action?.reminder && !asksForReminder(msg.text) && this.aiAnswers(def, 'waiting_payment')) {
          return this.leaveLaterToAi(run, contact, action);
        }
        if (intent !== 'otro' && action) return this.applyIntent(run, def, contact, intent, action);
        return 'stored';
      }
      case 'running':
        // Durante la secuencia no se interrumpe: la respuesta de la IA queda pendiente hasta el final.
        return 'deferred';
      default:
        return 'stored';
    }
  }

  /**
   * Si escribió una palabra de salida, termina su flujo sin nada pendiente (tampoco una respuesta de la IA).
   * También vale con el bot pausado: si no, al volver le llegarían los seguimientos.
   */
  exitIfAsked(contact: ContactRow, msg: IncomingMessage): boolean {
    const { db, connectionId } = this.rt;
    const run = getActiveRun(db, connectionId, contact.id);
    if (!run || msg.type !== 'text' || !isExitWord(msg.text, this.definition(run.flow_id).exit_words ?? [])) return false;
    db.transaction(() => {
      this.event(run, null, 'exit_word', { messageId: msg.id });
      this.stopRun(run, 'cancelled', 'salida');
      for (const job of listPendingForContact(db, connectionId, contact.id, 'ai_reply')) cancelJob(db, connectionId, job.id, this.rt.now());
    })();
    return true;
  }

  private async startRun(contact: ContactRow, flow: FlowRow, msg: IncomingMessage): Promise<MessageOutcome> {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const def = this.definition(flow.id);
    let restarted = false;
    const hint = db.transaction((): PresenceHint => {
      const previous = getActiveRun(db, connectionId, contact.id);
      if (previous) {
        restarted = true;
        cancelRunJobs(db, connectionId, previous.id, now);
        endRun(db, connectionId, previous.id, 'cancelled', 'reinicio', now);
        this.event(previous, null, 'run_restarted');
      }
      const run = createRun(db, {
        connectionId,
        contactId: contact.id,
        flowId: flow.id,
        flowVersion: flow.version,
        sequence: def.start,
        at: now,
      });
      this.event(run, null, 'run_started', { trigger: msg.text, messageId: msg.id });
      return this.advance(run, def, contact, def.start, 0);
    })();
    await this.afterAdvance(hint);
    return restarted ? 'restarted' : 'started';
  }

  private async continueAfterReply(
    run: FlowRunRow,
    def: FlowDefinition,
    contact: ContactRow,
    msg: IncomingMessage,
  ): Promise<MessageOutcome> {
    const { db, connectionId } = this.rt;
    const pending = listJobs(db, connectionId, { runId: run.id, status: 'pending' }).find((j) => j.kind === 'wait_timeout');
    if (!pending) return 'stored';
    const { sequence, index } = JSON.parse(pending.payload_json) as StepPayload;
    const step = def.sequences[sequence]?.steps[index];
    const onNo = step && isWaitStep(step) ? step.on_no : undefined;
    const saidNo = onNo ? await this.saidNo(contact, msg) : false;
    const now = this.rt.now();
    // Si el job ya se estaba ejecutando (venció justo ahora), gana él: no se avanza dos veces.
    const wait = listJobs(db, connectionId, { runId: run.id, status: 'pending' }).find((j) => j.id === pending.id);
    if (!wait || !cancelJob(db, connectionId, wait.id, now)) return 'stored';
    if (saidNo && onNo) {
      db.transaction(() => {
        this.event(run, wait.step_id, 'reply_no', { messageId: msg.id });
        if (onNo.tag) addTag(db, connectionId, contact.id, onNo.tag, now);
        this.stopRun(run, 'lost', 'dijo_que_no');
      })();
      return 'reply_no';
    }
    const hint = db.transaction((): PresenceHint => {
      updateRun(db, connectionId, run.id, { status: 'running' });
      cancelRunJobs(db, connectionId, run.id, now, ['followup']); // recordatorios de la espera
      this.event(run, wait.step_id, 'reply_received');
      return this.advance(run, def, contact, sequence, index + 1);
    })();
    await this.afterAdvance(hint);
    return 'reply_continues';
  }

  /** La respuesta es un «no»: claro por las palabras o, si empieza con «no» y no es claro, según la IA. */
  private async saidNo(contact: ContactRow, msg: IncomingMessage): Promise<boolean> {
    if (isClearNo(msg.text)) return true;
    if (!mightBeNo(msg.text)) return false;
    const intent = await this.services()
      .intents.classify({ connectionId: this.rt.connectionId, contactId: contact.id, text: msg.text!, recent: this.history(contact, 8, msg.id) })
      .catch(() => 'otro' as const);
    return intent === 'no_me_interesa';
  }

  /** La IA responde a quien va en este flujo y momento (permiso y clave, prompt del flujo y momento marcado). */
  private aiAnswers(def: FlowDefinition, stage: AiStage): boolean {
    const { db } = this.rt;
    const status = this.aiStatus();
    return Boolean(
      this.opts.ai && status.active && aiStageOn(db, status.owner, def.name, stage) && effectiveAiContext(db, status.owner, def.name),
    );
  }

  /**
   * Dijo que pagará más tarde sin pedir un recordatorio: no se le insiste con los seguimientos y contesta
   * la IA con el prompt del flujo, en vez del texto fijo que pregunta cuándo recordárselo.
   */
  private leaveLaterToAi(run: FlowRunRow, contact: ContactRow, action: IntentActionDef): MessageOutcome {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    db.transaction(() => {
      if (action.cancel_followups) cancelRunJobs(db, connectionId, run.id, now, ['followup']);
      if (action.tag) addTag(db, connectionId, contact.id, action.tag, now);
      this.event(run, null, 'intent:pago_mas_tarde', { responde: 'ia' });
    })();
    return 'stored';
  }

  private async applyIntent(
    run: FlowRunRow,
    def: FlowDefinition,
    contact: ContactRow,
    intent: Exclude<Intent, 'otro'>,
    action: IntentActionDef,
  ): Promise<MessageOutcome> {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const applied = db.transaction((): boolean => {
      const current = getRun(db, connectionId, run.id);
      if (!current || !isActiveStatus(current.status)) return false;
      if (action.cancel_followups) cancelRunJobs(db, connectionId, run.id, now, ['followup', 'reminder']);
      if (action.tag) addTag(db, connectionId, contact.id, action.tag, now);
      if (action.end) {
        cancelRunJobs(db, connectionId, run.id, now);
        endRun(db, connectionId, run.id, action.end, intent, now);
      } else if (action.reminder) {
        updateRun(db, connectionId, run.id, { status: 'asking_when' });
      }
      this.event(run, null, `intent:${intent}`);
      return true;
    })();
    if (!applied) return 'stored';
    if (action.reply) await this.reply(contact, def, action.reply);
    return `intent:${intent}`;
  }

  private async handleWhen(run: FlowRunRow, def: FlowDefinition, contact: ContactRow, text: string): Promise<MessageOutcome> {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const quiet = this.quietHours();
    const timeZone = quiet?.timeZone ?? this.timeZone();
    const parsed = await this.services().when.parse({
      connectionId,
      contactId: contact.id,
      text,
      now,
      timeZone,
    });
    const reminderText = def.intents.pago_mas_tarde?.reminder;
    if (!reminderText) return 'stored';

    // No dijo cuándo (p. ej. preguntó otra cosa): contesta la IA y se sigue esperando la fecha.
    if (!parsed && this.aiAnswers(def, 'asking_when')) return 'stored';
    // Sin IA y sin fecha entendible: se recuerda al día siguiente a las 10:00.
    const when = parsed ?? { at: localDayAt(now, 1, 10, 0, timeZone), explicitTime: false };
    const policy = when.explicitTime ? 'exact' : 'defer';
    const asked = when.at.getTime() > now.getTime() ? when.at : new Date(now.getTime() + 60_000);
    // La confirmación dice la hora real; el job usa la hora acelerada si DEV_ESCALA_TIEMPO está activo.
    const intended = applyQuiet(asked, policy, quiet);
    const at = applyQuiet(this.scaleAbsolute(now, asked), policy, quiet);

    const ok = db.transaction((): boolean => {
      const current = getRun(db, connectionId, run.id);
      if (current?.status !== 'asking_when') return false;
      cancelRunJobs(db, connectionId, run.id, now, ['reminder']);
      insertJob(db, {
        connectionId,
        contactId: contact.id,
        flowRunId: run.id,
        kind: 'reminder',
        stepId: 'recordatorio',
        runAt: at,
        quietPolicy: policy,
        payload: { text: reminderText } satisfies TextPayload,
        dedupeKey: `run:${run.id}:reminder:${now.getTime()}`,
      });
      updateRun(db, connectionId, run.id, { status: 'waiting_payment' });
      this.event(run, 'recordatorio', parsed ? 'reminder_scheduled' : 'reminder_default', {
        text,
        at: at.toISOString(),
        explicitTime: when.explicitTime,
      });
      return true;
    })();
    if (!ok) return 'stored';
    const confirm = def.intents.pago_mas_tarde?.confirm;
    if (confirm) {
      await this.reply(contact, def, confirm, { cuando: describeWhen(intended, when.explicitTime, now, timeZone) });
    }
    return 'when_scheduled';
  }

  private async handleReceipt(
    run: FlowRunRow,
    def: FlowDefinition,
    contact: ContactRow,
    msg: IncomingMessage,
  ): Promise<MessageOutcome> {
    if (!def.receipt) return 'stored';
    const { db, connectionId } = this.rt;
    const media = await saveIncomingMedia(this.rt, this.opts.setup.receivedDir, msg);
    let verdict = await this.services().receipts.read({
      connectionId,
      contactId: contact.id,
      messageId: msg.id,
      ...(msg.text ? { caption: msg.text } : {}),
      ...(media ? { media } : {}),
      account: this.flowVars(def.name).banco ?? '',
    });
    // Un comprobante ya usado por otra clienta no vale dos veces.
    const op = verdict.operationNumber?.trim();
    if (verdict.status === 'valid' && op && findOperationUsedByOther(db, connectionId, op, contact.id)) {
      verdict = { ...verdict, status: 'doubtful', reason: `número de operación ${op} ya usado por otra clienta` };
    }
    const now = this.rt.now();
    const receipt = def.receipt;
    const payment = {
      connectionId,
      contactId: contact.id,
      flowRunId: run.id,
      waMessageId: msg.id,
      amount: verdict.amount ?? null,
      recipientRut: verdict.data?.recipientRut ?? null,
      recipientName: verdict.data?.recipientName ?? null,
      bank: verdict.data?.recipientBank ?? null,
      operationNumber: op || null,
      receiptDate: verdict.data?.date ?? null,
      recipientMatch: verdict.recipientMatch ?? null,
      status: verdict.status,
      reason: verdict.reason ?? null,
      raw: verdict.data,
      at: now,
    };

    if (verdict.status === 'valid') {
      const hint = db.transaction((): PresenceHint | false => {
        insertPayment(db, payment);
        const current = getRun(db, connectionId, run.id);
        if (!current || !isActiveStatus(current.status) || current.status === 'running') return false;
        cancelRunJobs(db, connectionId, run.id, now);
        if (receipt.valid.tag) addTag(db, connectionId, contact.id, receipt.valid.tag, now);
        updateRun(db, connectionId, run.id, { status: 'running', sequence: receipt.valid.sequence, step: null });
        this.event(run, null, 'receipt_valid', { amount: verdict.amount, match: verdict.recipientMatch });
        return this.advance(run, def, contact, receipt.valid.sequence, 0);
      })();
      if (hint === false) return 'stored';
      await this.afterAdvance(hint);
      return 'receipt_valid';
    }

    if (verdict.status === 'doubtful') {
      db.transaction(() => {
        insertPayment(db, payment);
        if (receipt.doubtful.tag) addTag(db, connectionId, contact.id, receipt.doubtful.tag, now);
        // Ya mandó algo parecido a un comprobante: no se le insiste con el seguimiento.
        cancelRunJobs(db, connectionId, run.id, now, ['followup']);
        this.event(run, null, 'receipt_doubtful', { reason: verdict.reason, amount: verdict.amount });
      })();
      if (receipt.doubtful.notify_self) {
        const lines = [`⚠️ Comprobante por revisar: ${describeContact(contact)}`];
        if (verdict.reason) lines.push(`Motivo: ${verdict.reason}`);
        if (verdict.amount) lines.push(`Monto: ${formatClp(verdict.amount)}`);
        await this.notifySelf(lines.join('\n'));
      }
      return 'receipt_doubtful';
    }

    insertPayment(db, payment);
    this.event(run, null, 'receipt_not_receipt');
    return 'receipt_not_receipt';
  }

  /**
   * Aprobación a mano desde el panel de un comprobante (dudoso, o que llegó con el bot en pausa): lo deja
   * válido y, si la clienta aún no recibe la secuencia de «pagó», reactiva el bot en el chat y se la envía.
   */
  async approveReceipt(contact: ContactRow, waMessageId: string, amount: number | null, by: string): Promise<ApproveResult> {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const payment = listPayments(db, connectionId, contact.id).find((p) => p.wa_message_id === waMessageId);
    if (payment?.status === 'valid') return { ok: false, reason: 'Ese comprobante ya estaba aprobado.' };
    // Cuenta en las ventas del día en que llegó, como los que aprueba la IA.
    const message = getMessageByWaId(db, connectionId, waMessageId);
    const arrived = message ? new Date(message.wa_timestamp) : now;
    const run = lastRun(db, connectionId, contact.id);
    if (run?.status === 'running') {
      return { ok: false, reason: 'El bot le está enviando mensajes en este momento: espera a que termine y apruébalo.' };
    }
    const def = run ? this.definition(run.flow_id) : undefined;
    const receipt = def?.receipt;
    // Ya pagó, o la secuencia de «pagó» ya había partido: no se le manda dos veces.
    const sends = Boolean(run && receipt && run.status !== 'paid' && run.current_sequence !== receipt.valid.sequence);
    if (sends && !this.windowOpen(contact)) {
      return {
        ok: false,
        reason: 'Pasaron más de 24 horas desde su último mensaje y el bot no podría enviarle lo de quien pagó. Escríbele con una plantilla y, cuando te conteste, aprueba el comprobante.',
      };
    }
    const hint = db.transaction((): PresenceHint | false => {
      const reason = `aprobado a mano por ${by}`;
      if (payment) approvePayment(db, connectionId, payment.id, amount, reason);
      else insertPayment(db, { connectionId, contactId: contact.id, flowRunId: run?.id ?? null, waMessageId, amount, status: 'valid', reason, at: arrived });
      if (receipt?.doubtful.tag) removeTag(db, connectionId, contact.id, receipt.doubtful.tag);
      markChatHandled(db, connectionId, contact.id, now);
      if (!run || !def || !receipt) return false;
      if (receipt.valid.tag) addTag(db, connectionId, contact.id, receipt.valid.tag, now);
      this.event(run, null, 'receipt_valid', { amount: amount ?? payment?.amount, manual: by });
      if (!sends) return false;
      if (!isActiveStatus(run.status) && !reopenRun(db, connectionId, run.id)) return false;
      cancelRunJobs(db, connectionId, run.id, now);
      clearPause(db, connectionId, contact.id, now);
      updateRun(db, connectionId, run.id, { status: 'running', sequence: receipt.valid.sequence, step: null });
      return this.advance(getRun(db, connectionId, run.id)!, def, contact, receipt.valid.sequence, 0);
    })();
    if (hint === false) return { ok: true, sequence: false };
    await this.afterAdvance(hint);
    return { ok: true, sequence: true };
  }

  // ───────────────────────────── jobs ─────────────────────────────

  private async handleJob(job: JobRow): Promise<void> {
    if (job.kind === 'ai_reply') return this.runAiReply(job);
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const run = job.flow_run_id ? getRun(db, connectionId, job.flow_run_id) : undefined;
    const contact = getContact(db, connectionId, job.contact_id);
    if (!run || !contact || !isActiveStatus(run.status)) {
      finishJob(db, connectionId, job.id, 'cancelled', now);
      return;
    }
    const breaksSequence = job.kind === 'step' || job.kind === 'wait_timeout';

    // Pausa del chat: lo que vence durante la pausa se descarta.
    if (isPaused(db, connectionId, contact.id, now)) {
      db.transaction(() => {
        finishJob(db, connectionId, job.id, 'discarded', now);
        this.event(run, job.step_id, 'job_discarded_pause', { kind: job.kind, pausedBy: getChatState(db, connectionId, contact.id)?.paused_by });
        if (breaksSequence) this.stopRun(run, 'cancelled', 'pausa');
      })();
      return;
    }

    // Atraso (proceso caído o sin conexión): se ejecuta solo dentro de late_grace_min.
    const graceMs = (getConnection(db, connectionId)?.late_grace_min ?? 60) * 60_000;
    const lateMs = now.getTime() - new Date(job.run_at).getTime();
    if (lateMs > graceMs) {
      db.transaction(() => {
        finishJob(db, connectionId, job.id, 'expired', now);
        this.event(run, job.step_id, 'job_expired', { kind: job.kind, lateMin: Math.round(lateMs / 60_000) });
        if (breaksSequence) this.stopRun(run, 'cancelled', 'atraso');
      })();
      this.rt.log.warn({ jobId: job.id, kind: job.kind, lateMs }, 'job vencido fuera de margen: cancelado');
      return;
    }

    // Horario de silencio revisado también al ejecutar (p. ej. tras una caída).
    const quiet = this.quietHours();
    if (job.quiet_policy === 'defer' && quiet && isQuiet(now, quiet)) {
      rescheduleJob(db, connectionId, job.id, quietEnd(now, quiet), now);
      return;
    }

    const def = this.definition(run.flow_id);
    switch (job.kind) {
      case 'step':
        return this.runStep(job, run, def, contact);
      case 'wait_timeout':
        return this.runWaitTimeout(job, run, def, contact);
      case 'followup':
      case 'reminder':
        return this.runTextJob(job, run, def, contact);
    }
  }

  private async runStep(job: JobRow, run: FlowRunRow, def: FlowDefinition, contact: ContactRow): Promise<void> {
    const { db, connectionId } = this.rt;
    const { sequence, index } = JSON.parse(job.payload_json) as StepPayload;
    const step = def.sequences[sequence]?.steps[index];
    if (!step || isWaitStep(step) || run.current_sequence !== sequence) {
      finishJob(db, connectionId, job.id, 'cancelled', this.rt.now());
      return;
    }
    if (!this.windowOpen(contact)) {
      // API oficial, más de 24 h sin que la clienta escriba: solo un mensaje con plantilla puede seguir.
      const key = step.send === 'text' ? step.text : null;
      if (!(await this.sendOutsideWindow(run, def, contact, key, step.id))) {
        db.transaction(() => {
          finishJob(db, connectionId, job.id, 'cancelled', this.rt.now());
          this.stopRun(run, 'cancelled', 'fuera_de_ventana');
        })();
        return;
      }
    } else await this.sendStep(def, contact, step);
    const now = this.rt.now();
    const hint = db.transaction((): PresenceHint => {
      finishJob(db, connectionId, job.id, 'done', now);
      const current = getRun(db, connectionId, run.id);
      // Si la ejecución se canceló mientras se enviaba (reinicio, pausa), no se agenda lo siguiente.
      if (!current || !isActiveStatus(current.status) || current.current_sequence !== sequence) return null;
      updateRun(db, connectionId, run.id, { step: step.id });
      this.event(run, step.id, 'step_sent');
      return this.advance(current, def, contact, sequence, index + 1);
    })();
    await this.afterAdvance(hint, true);
  }

  private async runWaitTimeout(job: JobRow, run: FlowRunRow, def: FlowDefinition, contact: ContactRow): Promise<void> {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const { sequence, index } = JSON.parse(job.payload_json) as StepPayload;
    const hint = db.transaction((): PresenceHint => {
      if (run.status !== 'waiting_reply' || run.current_step !== job.step_id) {
        finishJob(db, connectionId, job.id, 'cancelled', now);
        return null;
      }
      finishJob(db, connectionId, job.id, 'done', now);
      this.event(run, job.step_id, 'wait_timeout');
      const step = def.sequences[sequence]?.steps[index];
      if (step && isWaitStep(step) && step.on_timeout === 'end') {
        // Sin respuesta: se cierra en silencio (nada llega a la clienta).
        if (step.timeout_tag) addTag(db, connectionId, contact.id, step.timeout_tag, now);
        this.stopRun(run, 'cancelled', 'sin_respuesta');
        return null;
      }
      updateRun(db, connectionId, run.id, { status: 'running' });
      return this.advance(run, def, contact, sequence, index + 1);
    })();
    await this.afterAdvance(hint, true);
  }

  private async runTextJob(job: JobRow, run: FlowRunRow, def: FlowDefinition, contact: ContactRow): Promise<void> {
    const { db, connectionId } = this.rt;
    const { text, waitStep } = JSON.parse(job.payload_json) as TextPayload;
    const allowed = waitStep
      ? run.status === 'waiting_reply' && run.current_step === waitStep
      : (job.kind === 'followup' ? ['waiting_payment'] : ['waiting_payment', 'asking_when']).includes(run.status);
    if (!allowed) {
      finishJob(db, connectionId, job.id, 'cancelled', this.rt.now());
      return;
    }
    let sent = true;
    if (this.windowOpen(contact)) await this.reply(contact, def, text);
    else sent = await this.sendOutsideWindow(run, def, contact, text, job.step_id);
    const now = this.rt.now();
    db.transaction(() => {
      finishJob(db, connectionId, job.id, 'done', now);
      if (job.kind === 'reminder') updateRun(db, connectionId, run.id, { status: 'waiting_payment' });
      if (sent) this.event(run, job.step_id, `${job.kind}_sent`);
    })();
  }

  private async onJobFailed(job: JobRow, err: unknown): Promise<void> {
    const { db, connectionId } = this.rt;
    const run = job.flow_run_id ? getRun(db, connectionId, job.flow_run_id) : undefined;
    if (run) {
      db.transaction(() => {
        this.event(run, job.step_id, 'job_failed', { kind: job.kind, error: String(err) });
        if (job.kind === 'step' || job.kind === 'wait_timeout') this.stopRun(run, 'cancelled', 'error');
      })();
    }
    const contact = getContact(db, connectionId, job.contact_id);
    const who = contact ? describeContact(contact) : `contacto ${job.contact_id}`;
    await this.notifySelf(`⚠️ No pude enviar "${job.step_id ?? job.kind}" a ${who}. Revisa la conexión.`);
  }

  // ───────────────────────────── respuestas de la IA ─────────────────────────────

  /**
   * Agenda (o retrasa) la respuesta de la IA: si la clienta manda varios mensajes seguidos,
   * se responde una sola vez, DEBOUNCE_MS después del último.
   */
  private scheduleAiReply(contact: ContactRow): void {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const runAt = new Date(now.getTime() + DEBOUNCE_MS);
    db.transaction(() => {
      const pending = listPendingForContact(db, connectionId, contact.id, 'ai_reply');
      if (pending.length > 0) {
        for (const job of pending) moveJob(db, connectionId, job.id, runAt, now);
        return;
      }
      insertJob(db, {
        connectionId,
        contactId: contact.id,
        flowRunId: getActiveRun(db, connectionId, contact.id)?.id ?? null,
        kind: 'ai_reply',
        runAt,
        quietPolicy: 'always',
        dedupeKey: `ai:${contact.id}:${now.getTime()}`,
      });
    })();
  }

  private async runAiReply(job: JobRow): Promise<void> {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const services = this.opts.ai;
    const status = this.aiStatus();
    const contact = getContact(db, connectionId, job.contact_id);
    // La IA se apagó (en la cuenta o en el número) entre el mensaje y la respuesta.
    if (!services || !status.active || !contact) {
      finishJob(db, connectionId, job.id, 'cancelled', now);
      return;
    }
    if (isPaused(db, connectionId, contact.id, now)) {
      finishJob(db, connectionId, job.id, 'discarded', now);
      this.contactEvent(contact.id, null, 'ai_reply_discarded_pause');
      return;
    }
    const graceMs = (getConnection(db, connectionId)?.late_grace_min ?? 60) * 60_000;
    if (now.getTime() - new Date(job.run_at).getTime() > graceMs) {
      finishJob(db, connectionId, job.id, 'expired', now);
      this.contactEvent(contact.id, null, 'ai_reply_expired');
      return;
    }
    const run = getActiveRun(db, connectionId, contact.id);
    if (run?.status === 'running') {
      // La secuencia se está enviando (dura segundos): se responde al terminar (advance la adelanta).
      // Durante la espera de la respuesta a la pregunta del flujo (p. ej. 10 min) no se pospone: responde la IA.
      rescheduleJob(db, connectionId, job.id, new Date(now.getTime() + SEQUENCE_RECHECK_MS), now);
      return;
    }

    // Flujo y momento en que va la clienta (la ejecución activa o, si terminó, la última).
    const flowRun = run ?? lastRun(db, connectionId, contact.id);
    const flowName = flowRun ? (getFlowById(db, flowRun.flow_id)?.name ?? null) : null;
    const stage: AiStage = flowRun ? (flowRun.status as AiStage) : 'sin_flujo';
    if (!aiStageOn(db, status.owner, flowName, stage)) {
      finishJob(db, connectionId, job.id, 'cancelled', now);
      this.contactEvent(contact.id, run?.id ?? null, 'ai_reply_stage_off', { flujo: flowName, momento: stage });
      return;
    }
    // Prompt: el del flujo en que va la clienta (sin flujo o sin prompt, la IA no responde).
    const context = effectiveAiContext(db, status.owner, flowName);
    let prompt: string | null = null;
    try {
      prompt = context ? renderText(context.row.text, this.flowVars(flowName)) : null;
    } catch (err) {
      this.rt.log.warn({ err: (err as Error).message }, 'el contexto de la IA usa una variable que falta');
    }
    if (!context || prompt === null) {
      finishJob(db, connectionId, job.id, 'cancelled', now);
      this.contactEvent(contact.id, run?.id ?? null, 'ai_reply_no_context', { flujo: flowName });
      return;
    }

    const since = new Date(now.getTime() - 24 * 3600_000);
    if (countAiCalls(db, connectionId, contact.id, 'reply', since) >= status.dailyLimit) {
      finishJob(db, connectionId, job.id, 'cancelled', now);
      if (!lastEventSince(db, connectionId, 'ai_limit_reached', since, contact.id)) {
        this.contactEvent(contact.id, run?.id ?? null, 'ai_limit_reached');
        await this.notifySelf(
          `🔇 ${describeContact(contact)} superó ${status.dailyLimit} respuestas automáticas en 24 h. La IA no le responde hasta mañana; revisa el chat.`,
        );
      }
      return;
    }

    const history = this.history(contact, HISTORY_LINES);
    const result = await services.replies.write({
      connectionId,
      contactId: contact.id,
      prompt,
      contactName: contact.name,
      situation: this.situation(contact, flowRun),
      history,
      now,
      timeZone: this.timeZone(),
    });

    if (!result) {
      finishJob(db, connectionId, job.id, 'done', now);
      this.contactEvent(contact.id, run?.id ?? null, 'ai_reply_unavailable');
      if (!lastEventSince(db, connectionId, 'ai_error_notified', new Date(now.getTime() - 3600_000))) {
        this.contactEvent(contact.id, run?.id ?? null, 'ai_error_notified');
        await this.notifySelf(`⚠️ La IA no pudo responder a ${describeContact(contact)}. Revisa el chat (y la clave o el saldo de la API).`);
      }
      return;
    }

    if (result.respond && !this.windowOpen(contact)) {
      // Raro (respuesta muy atrasada): fuera de la ventana de 24 h la API oficial no deja escribir.
      finishJob(db, connectionId, job.id, 'done', this.rt.now());
      this.contactEvent(contact.id, run?.id ?? null, 'ai_reply_outside_window');
      return;
    }
    if (result.respond) {
      await this.rt.adapter.sendPresence(chatJidFor(toRef(contact)), 'composing').catch(() => {});
      await this.rt.clock.sleep(this.humanize(typingMs(result.reply)));
      await sendToContact(this.rt, contact, result.reply, 'ai');
    }
    finishJob(db, connectionId, job.id, 'done', this.rt.now());
    this.contactEvent(contact.id, run?.id ?? null, 'ai_reply', {
      respond: result.respond,
      needsHuman: result.needsHuman,
      contexto: { de: context.from, flujo: context.row.flow_name, version: context.row.version },
    });
    if (result.needsHuman) {
      const last = [...history].reverse().find((l) => l.from === 'clienta');
      const lines = [`🙋 ${describeContact(contact)} necesita respuesta tuya.`];
      if (last) lines.push(`Último mensaje: «${last.text.slice(0, 300)}»`);
      if (result.humanReason) lines.push(`Motivo: ${result.humanReason}`);
      await this.notifySelf(lines.join('\n'));
    }
  }

  /** En qué parte del flujo está la clienta, para la IA (ver describeSituation). */
  private situation(contact: ContactRow, run: FlowRunRow | undefined): string {
    return describeSituation({
      run: run ? { ...run, definition: this.definition(run.flow_id) } : undefined,
      startFlows: this.activeFlows.map((f) => this.definition(f.id)),
      tags: listContactTags(this.rt.db, this.rt.connectionId, contact.id),
      render: (def, key) => this.text(def, key),
    });
  }

  private contactEvent(contactId: number, runId: number | null, event: string, detail?: unknown): void {
    logFlowEvent(this.rt.db, { connectionId: this.rt.connectionId, contactId, runId, event, detail, at: this.rt.now() });
  }

  // ───────────────────────────── secuencias ─────────────────────────────

  /**
   * Agenda el paso `index` de la secuencia (o la cierra si no quedan pasos).
   * Debe llamarse dentro de una transacción. Devuelve la presencia a mostrar durante la pausa.
   */
  private advance(
    run: FlowRunRow,
    def: FlowDefinition,
    contact: ContactRow,
    sequence: string,
    index: number,
  ): PresenceHint {
    const { db, connectionId } = this.rt;
    const now = this.rt.now();
    const seq = def.sequences[sequence]!;
    const step = seq.steps[index];

    if (!step) {
      if (seq.end === 'waiting_payment') {
        updateRun(db, connectionId, run.id, { status: 'waiting_payment' });
        const quiet = this.quietHours();
        for (const f of seq.followups) {
          const runAt = applyQuiet(new Date(now.getTime() + this.scale(f.delay_min * 60_000)), 'defer', quiet);
          this.schedule(run, contact, 'followup', f.id, runAt, 'defer', { text: f.text } satisfies TextPayload);
        }
      } else {
        this.stopRun(run, seq.end, 'secuencia_terminada');
        // Pagó y ya se le envió todo: se marca también en WhatsApp Business (al salir de la transacción).
        if (seq.end === 'paid') this.pendingLabels.push({ run, contact, label: def.receipt?.valid.tag ?? 'Pagado' });
      }
      this.event(run, null, 'sequence_end', { sequence });
      for (const job of listPendingForContact(db, connectionId, contact.id, 'ai_reply')) {
        moveJob(db, connectionId, job.id, new Date(now.getTime() + AFTER_SEQUENCE_MS), now);
      }
      return null;
    }

    const payload: StepPayload = { sequence, index };
    if (isWaitStep(step)) {
      // Si ya escribió algo durante la secuencia (p. ej. una pregunta), cuenta como respuesta.
      if (hasIncomingAfter(db, connectionId, contact.id, run.started_at)) {
        // …salvo que haya dicho que no (y la espera lo pida): entonces se corta ahí.
        if (step.on_no && incomingTextsAfter(db, connectionId, contact.id, run.started_at).some((t) => isClearNo(t))) {
          this.event(run, step.id, 'reply_no');
          if (step.on_no.tag) addTag(db, connectionId, contact.id, step.on_no.tag, now);
          this.stopRun(run, 'lost', 'dijo_que_no');
          return null;
        }
        updateRun(db, connectionId, run.id, { step: step.id });
        this.event(run, step.id, 'reply_before_wait');
        return this.advance(run, def, contact, sequence, index + 1);
      }
      updateRun(db, connectionId, run.id, { status: 'waiting_reply', step: step.id });
      const runAt = new Date(now.getTime() + this.scale(step.wait_reply_s * 1000));
      this.schedule(run, contact, 'wait_timeout', step.id, runAt, 'always', payload);
      const quiet = this.quietHours();
      for (const r of step.reminders) {
        const at = applyQuiet(new Date(now.getTime() + this.scale(r.delay_min * 60_000)), 'defer', quiet);
        this.schedule(run, contact, 'followup', r.id, at, 'defer', { text: r.text, waitStep: step.id } satisfies TextPayload);
      }
      return null;
    }

    const pause = this.humanize(step.pause_s * 1000);
    this.schedule(run, contact, 'step', step.id, new Date(now.getTime() + pause), 'always', payload);
    if (pause < 500) return null;
    return { contact, presence: step.send === 'voice' ? 'recording' : 'composing' };
  }

  private schedule(
    run: FlowRunRow,
    contact: ContactRow,
    kind: JobKind,
    stepId: string,
    runAt: Date,
    quietPolicy: 'always' | 'defer',
    payload: unknown,
  ): void {
    insertJob(this.rt.db, {
      connectionId: this.rt.connectionId,
      contactId: contact.id,
      flowRunId: run.id,
      kind,
      stepId,
      runAt,
      quietPolicy,
      payload,
      dedupeKey: `run:${run.id}:${stepId}${kind === 'wait_timeout' ? ':timeout' : ''}`,
    });
  }

  /** Cierra la ejecución y cancela todo lo pendiente (dentro de una transacción). */
  private stopRun(run: FlowRunRow, status: FinalRunStatus, reason: string): void {
    const now = this.rt.now();
    cancelRunJobs(this.rt.db, this.rt.connectionId, run.id, now);
    if (endRun(this.rt.db, this.rt.connectionId, run.id, status, reason, now)) {
      this.event(run, null, `run_${status}`, { reason });
    }
  }

  /**
   * Tras agendar: muestra presencia y ejecuta lo que ya venció (pasos sin pausa).
   * Desde un job no se llama a runDue: el bucle del programador vuelve a consultar al terminar
   * cada job (esperarlo desde adentro sería un bloqueo circular).
   */
  private async afterAdvance(hint: PresenceHint, fromJob = false): Promise<void> {
    await this.applyPendingLabels();
    if (hint) await this.rt.adapter.sendPresence(chatJidFor(toRef(hint.contact)), hint.presence).catch(() => {});
    if (!fromJob) await this.scheduler.runDue();
  }

  /** Pone en WhatsApp las etiquetas pendientes (p. ej. «Pagado»). Un error no corta nada: queda anotado. */
  private async applyPendingLabels(): Promise<void> {
    const list = this.pendingLabels.splice(0);
    for (const { run, contact, label } of list) {
      const r = await this.rt.adapter.labelChat(chatJidFor(toRef(contact)), label).catch((err: unknown) => ({
        ok: false as const,
        reason: (err as Error).message,
      }));
      if (r.ok) this.event(run, null, 'wa_label', { etiqueta: label, creada: r.created });
      else this.event(run, null, 'wa_label_failed', { etiqueta: label, motivo: r.reason });
    }
  }

  // ───────────────────────────── envíos ─────────────────────────────

  private async sendStep(def: FlowDefinition, contact: ContactRow, step: SendStepDef): Promise<void> {
    const setup = this.opts.setup;
    if (step.send === 'text') {
      await sendToContact(this.rt, contact, this.text(def, step.text), 'flow');
      return;
    }
    const file = path.join(setup.mediaDir, step.file);
    let media: OutgoingMedia;
    if (step.send === 'voice') media = { kind: 'voice', path: file };
    else if (step.send === 'image') {
      const caption = step.caption ? this.text(def, step.caption) : undefined;
      media = { kind: 'image', path: file, ...(caption ? { caption } : {}) };
    } else media = { kind: 'document', path: file, fileName: step.filename };
    await sendMediaToContact(this.rt, contact, media, 'flow');
  }

  /** Respuesta con "escribiendo…" y una pausa corta antes de enviar. */
  private async reply(
    contact: ContactRow,
    def: FlowDefinition,
    key: string,
    extra: Record<string, string> = {},
  ): Promise<void> {
    const text = this.text(def, key, extra);
    await this.rt.adapter.sendPresence(chatJidFor(toRef(contact)), 'composing').catch(() => {});
    await this.rt.clock.sleep(this.humanize(TYPING_MS));
    await sendToContact(this.rt, contact, text, 'flow');
  }

  /**
   * Aviso para la dueña: queda en el panel («Resumen» y «Chats») y, en números por QR, también llega al
   * chat «Yo» (la API oficial no tiene ese chat). Nunca corta el flujo si falla.
   */
  async notifySelf(text: string): Promise<void> {
    try {
      addPanelNotice(this.rt.db, this.rt.connectionId, text, this.rt.now());
    } catch (err) {
      this.rt.log.error({ err }, 'no se pudo guardar el aviso del panel');
    }
    if (this.rt.adapter.official) return;
    const self = this.rt.adapter.self();
    if (!self) return;
    try {
      await this.rt.adapter.sendText(selfChatJid(self), text);
    } catch (err) {
      this.rt.log.error({ err }, 'no se pudo avisar al chat "Yo"');
    }
  }

  /** API oficial: true mientras se puede escribir libremente (menos de 24 h desde el último mensaje de la clienta). */
  private windowOpen(contact: ContactRow): boolean {
    return replyWindow(this.rt, contact.id).open;
  }

  /**
   * Fuera de la ventana de 24 h: envía la plantilla de Meta que el flujo tiene para ese texto. Sin
   * plantilla (o si es una nota de voz, imagen o PDF: `key` null) no envía nada, lo anota
   * (`fuera_de_ventana`) y avisa en el panel. Devuelve true si se envió la plantilla.
   */
  private async sendOutsideWindow(
    run: FlowRunRow,
    def: FlowDefinition,
    contact: ContactRow,
    key: string | null,
    stepId: string | null,
  ): Promise<boolean> {
    const template = key ? def.templates?.[key] : undefined;
    if (template && this.rt.adapter.sendTemplate) {
      const vars = this.flowVars(def.name);
      const params = template.params.map((p) => renderText(p, vars));
      await sendTemplateToContact(this.rt, contact, { name: template.name, language: template.language, params }, 'flow');
      this.event(run, stepId, 'template_sent', { plantilla: template.name, idioma: template.language });
      return true;
    }
    this.event(run, stepId, 'fuera_de_ventana', { texto: key });
    const what = key && def.texts[key] ? `«${firstLine(def.texts[key])}»` : 'un mensaje del flujo';
    await this.notifySelf(
      `⏰ No le envié ${what} a ${describeContact(contact)}: pasaron más de 24 horas desde su último mensaje y ` +
        `la API oficial solo deja escribirle con una plantilla aprobada por Meta.` +
        (key ? ` Puedes ponerle una plantilla a ese mensaje en el flujo «${def.name}» o escribirle tú.` : ' Escríbele tú si hace falta.'),
    );
    return false;
  }

  // ───────────────────────────── utilidades ─────────────────────────────

  /** Últimos mensajes del chat como líneas de conversación (sin `excludeId`, el mensaje que se está analizando). */
  history(contact: ContactRow, limit: number, excludeId?: string): ChatLine[] {
    const rows = listMessages(this.rt.db, this.rt.connectionId, contact.id)
      .filter((m) => m.wa_message_id !== excludeId && m.type !== 'call')
      .slice(-limit);
    return rows.map((m) => ({
      from: m.direction === 'in' ? 'clienta' : 'negocio',
      text: describeMessage(m),
      at: new Date(m.wa_timestamp),
      ...(m.sent_by === 'flow' ? { auto: true } : {}),
    }));
  }

  private text(def: FlowDefinition, key: string, extra: Record<string, string> = {}): string {
    const raw = def.texts[key];
    if (raw === undefined) throw new Error(`El flujo ${def.name} no tiene el texto "${key}"`);
    return renderText(raw, { ...this.flowVars(def.name), ...extra });
  }

  /** Variables de la cuenta, con los datos bancarios propios del flujo si los tiene (se leen al momento). */
  private flowVars(flowName: string | null): Record<string, string> {
    const { accountDir, variables } = this.opts.setup;
    return flowVariables(accountDir, variables, flowName);
  }

  private definition(flowId: number): FlowDefinition {
    let def = this.definitions.get(flowId);
    if (!def) {
      const row = getFlowById(this.rt.db, flowId);
      if (!row) throw new Error(`No existe el flujo ${flowId}`);
      def = JSON.parse(row.definition_json) as FlowDefinition;
      this.definitions.set(flowId, def);
    }
    return def;
  }

  activeFlow(name: string): FlowRow | undefined {
    return getActiveFlow(this.rt.db, flowOwnerOf(this.rt.db, this.rt.connectionId), name);
  }

  private quietHours(): QuietHours | null {
    const c = getConnection(this.rt.db, this.rt.connectionId);
    if (!c?.quiet_start || !c.quiet_end) return null;
    return { start: c.quiet_start, end: c.quiet_end, timeZone: c.timezone };
  }

  private timeZone(): string {
    return getConnection(this.rt.db, this.rt.connectionId)?.timezone ?? 'America/Santiago';
  }

  /** Pausa corta humanizada (base ±30 %); las esperas largas no se alteran. */
  private humanize(ms: number): number {
    if (ms <= 0 || ms > SHORT_PAUSE_MS) return this.scale(ms);
    return Math.round(ms * (1 + (this.random() * 2 - 1) * this.jitter));
  }

  /** Modo acelerado (solo desarrollo): acorta esperas mayores de 60 s. */
  scale(ms: number): number {
    return scaleDelay(ms, this.timeScale);
  }

  private scaleAbsolute(now: Date, at: Date): Date {
    return new Date(now.getTime() + this.scale(at.getTime() - now.getTime()));
  }

  private event(run: FlowRunRow, stepId: string | null, event: string, detail?: unknown): void {
    logFlowEvent(this.rt.db, {
      connectionId: this.rt.connectionId,
      contactId: run.contact_id,
      runId: run.id,
      stepId,
      event,
      detail,
      at: this.rt.now(),
    });
  }
}

/** Texto de un mensaje para dar contexto a la IA (los archivos se describen entre corchetes). */
export function describeMessage(m: MessageRow): string {
  const body = m.body?.trim();
  switch (m.type) {
    case 'text':
      return body ?? '';
    case 'image':
      return body ? `[imagen] ${body}` : '[imagen]';
    case 'audio':
      return m.direction === 'out' ? '[nota de voz de bienvenida]' : '[nota de voz]';
    case 'document':
      return body ? `[documento: ${body}]` : '[documento]';
    default:
      return `[${m.type}]`;
  }
}

/** Imagen, o documento PDF: lo que puede ser un comprobante. */
export function isReceiptCandidate(msg: IncomingMessage): boolean {
  return msg.type === 'image' || (msg.type === 'document' && (msg.mimetype ?? '').includes('pdf'));
}

/** 15000 → "$15.000". */
export function formatClp(amount: number): string {
  return `$${Math.round(amount).toLocaleString('es-CL')}`;
}

/** "Escribiendo…" proporcional al largo de la respuesta: entre 2 y 6 segundos. */
function typingMs(text: string): number {
  return Math.min(6_000, Math.max(2_000, 1_000 + text.length * 30));
}

/** Primera línea de un texto, acortada (para avisos). */
function firstLine(text: string, max = 60): string {
  const line = text.split('\n')[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
