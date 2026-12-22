import { FixedReceiptReader, KeywordIntentClassifier, NoReplyWriter, SimpleWhenParser } from '../ai/simple.js';
import type { AiServices } from '../ai/types.js';
import { type Clock, systemClock } from '../core/clock.js';
import type { Logger } from '../core/logger.js';
import type { DB } from '../db/database.js';
import {
  clearConnectionSelf,
  getConnection,
  setConnectionSelf,
  setConnectionStatus,
  touchConnectionOnline,
} from '../db/repos/connections.js';
import { setMessageStatus } from '../db/repos/messages.js';
import { FlowEngine } from '../flows/engine.js';
import type { ConnectionSetup } from '../flows/loader.js';
import { handleCall } from '../pipeline/calls.js';
import { handleSelfCommand } from '../pipeline/commands.js';
import { handleIncoming } from '../pipeline/incoming.js';
import { keepIncomingMedia } from '../pipeline/media.js';
import type { ConnectionRuntime } from '../pipeline/runtime.js';
import type { ConnectionStatus, WhatsAppAdapter } from '../whatsapp/adapter.js';

export type AdapterFactory = (connectionId: string) => WhatsAppAdapter;

export type ManagerOptions = {
  db: DB;
  log: Logger;
  factory: AdapterFactory;
  /** Flujos y configuración local validados de cada conexión. Sin esto, ninguna corre flujos. */
  setup?: (connectionId: string) => ConnectionSetup;
  /**
   * Servicios con IA (Claude; falsos en tests). Se usan en los números donde la IA está encendida
   * (ver aiStatusFor) y hay clave (`aiReady`). Sin esto la IA queda apagada en todos.
   */
  ai?: AiServices;
  /** ¿Tiene clave de la API la dueña de este número? Se consulta en cada mensaje. Sin esto, siempre sí. */
  aiReady?: (connectionId: string) => boolean;
  /** Servicios sin IA (por defecto, defaultAi()). */
  basicAi?: AiServices;
  clock?: Clock;
  /** Azar para las pausas humanizadas (inyectable en tests). */
  random?: () => number;
  /** Solo desarrollo: acelera esperas largas (ver core/time-scale.ts). */
  timeScale?: number;
  /** Cada cuánto se marca la conexión como viva (last_online_at). */
  heartbeatMs?: number;
  /** Cada cuánto revisa el programador los jobs vencidos. 0 = sin bucle (tests). */
  schedulerIntervalMs?: number;
  onQr?: (connectionId: string, qr: string) => void;
};

type Running = {
  rt: ConnectionRuntime;
  engine: FlowEngine;
  status: ConnectionStatus;
  timer: NodeJS.Timeout;
  /** Último QR por escanear (solo en memoria, para mostrarlo en el panel). */
  qr: { qr: string; at: Date } | null;
  /** Código para vincular sin QR (solo en memoria); vale mientras el estado siga en 'qr'. */
  pairing: PairingCode | null;
};

export type PairingCode = { code: string; phone: string };

export function defaultAi(): AiServices {
  return {
    intents: new KeywordIntentClassifier(),
    receipts: new FixedReceiptReader('doubtful'),
    when: new SimpleWhenParser(),
    replies: new NoReplyWriter(),
  };
}

/** Arranca y detiene conexiones. Cada una tiene su adaptador, runtime y motor, aislados por connection_id. */
export class ConnectionManager {
  private readonly running = new Map<string, Running>();
  private readonly clock: Clock;
  private readonly basicAi: AiServices;

  constructor(private readonly opts: ManagerOptions) {
    this.clock = opts.clock ?? systemClock;
    this.basicAi = opts.basicAi ?? defaultAi();
  }

  runtime(connectionId: string): ConnectionRuntime | undefined {
    return this.running.get(connectionId)?.rt;
  }

  engine(connectionId: string): FlowEngine | undefined {
    return this.running.get(connectionId)?.engine;
  }

  async start(connectionId: string): Promise<ConnectionRuntime> {
    if (this.running.has(connectionId)) throw new Error(`La conexión ${connectionId} ya está corriendo`);
    const row = getConnection(this.opts.db, connectionId);
    if (!row) throw new Error(`No existe la conexión ${connectionId}`);

    const adapter = this.opts.factory(connectionId);
    const rt: ConnectionRuntime = {
      connectionId,
      db: this.opts.db,
      adapter,
      log: this.opts.log.child({ connectionId }),
      clock: this.clock,
      now: () => this.clock.now(),
      previousOnlineAt: row.last_online_at ? new Date(row.last_online_at) : null,
    };
    const setup: ConnectionSetup = this.opts.setup?.(connectionId) ?? {
      connectionId,
      flows: [],
      quiet: undefined,
      variables: {},
      mediaDir: '',
      accountDir: '',
      receivedDir: '',
      configured: false,
      ai: null,
    };
    const timeScale = this.opts.timeScale ?? 1;
    const engine = new FlowEngine({
      rt,
      setup,
      ai: this.opts.ai ?? null,
      ...(this.opts.aiReady ? { aiReady: () => this.opts.aiReady!(connectionId) } : {}),
      basicAi: this.basicAi,
      timeScale,
      ...(this.opts.random ? { random: this.opts.random } : {}),
      canRun: () => this.running.get(connectionId)?.status === 'open',
    });
    engine.init();
    if (!setup.configured) rt.log.warn('sin data/conexiones/<id>/config.json: esta conexión no corre flujos');
    else rt.log.info({ flujos: engine.flowNames }, 'flujos cargados');

    const timer = setInterval(() => this.heartbeat(connectionId), this.opts.heartbeatMs ?? 60_000);
    timer.unref();
    const entry: Running = { rt, engine, status: 'stopped', timer, qr: null, pairing: null };
    this.running.set(connectionId, entry);

    adapter.on('status', async (status) => {
      entry.status = status;
      if (status === 'open' || status === 'stopped') entry.qr = null;
      if (status !== 'qr') entry.pairing = null;
      setConnectionStatus(this.opts.db, connectionId, status);
      rt.log.info({ status }, 'estado de conexión');
      if (status === 'open') {
        const self = adapter.self();
        if (self) setConnectionSelf(this.opts.db, connectionId, self);
        this.heartbeat(connectionId);
        await engine.scheduler.runDue();
      }
    });
    adapter.on('qr', (qr) => {
      entry.qr = { qr, at: this.clock.now() };
      this.opts.onQr?.(connectionId, qr);
    });
    adapter.on('message', async (msg) => {
      try {
        const result = await handleIncoming(rt, msg, {
          respond: async (_rt, contact, m) => {
            const outcome = await engine.onMessage(contact, m);
            rt.log.debug({ outcome, contactId: contact.id }, 'flujo');
          },
          paused: (contact, m) => engine.exitIfAsked(contact, m),
          command: (_rt, text) => handleSelfCommand(rt, text, { timeScale }),
        });
        rt.log.debug({ result, type: msg.type, offline: msg.offline }, 'mensaje procesado');
      } finally {
        await keepIncomingMedia(rt, setup.receivedDir, msg);
      }
    });
    adapter.on('delivery', (d) => setMessageStatus(this.opts.db, connectionId, d.id, d.status, d.detail));
    adapter.on('call', (call) => handleCall(rt, call));

    const interval = this.opts.schedulerIntervalMs ?? 250;
    if (interval > 0) engine.scheduler.start(interval);
    await adapter.start();
    return rt;
  }

  /** Ejecuta los jobs vencidos de una conexión (el bucle lo hace solo; útil en tests). */
  async runDue(connectionId: string): Promise<number> {
    return (await this.running.get(connectionId)?.engine.scheduler.runDue()) ?? 0;
  }

  /** Próximo job pendiente entre todas las conexiones corriendo. */
  nextRunAt(): Date | null {
    let next: Date | null = null;
    for (const { engine } of this.running.values()) {
      const t = engine.scheduler.nextRunAt();
      if (t && (!next || t < next)) next = t;
    }
    return next;
  }

  /** Estado en vivo de una conexión corriendo en este proceso (null si no corre). */
  status(connectionId: string): ConnectionStatus | null {
    return this.running.get(connectionId)?.status ?? null;
  }

  /** QR pendiente de escanear, si lo hay. */
  qr(connectionId: string): { qr: string; at: Date } | null {
    return this.running.get(connectionId)?.qr ?? null;
  }

  /** Código de vinculación vigente, si se pidió uno. */
  pairing(connectionId: string): PairingCode | null {
    return this.running.get(connectionId)?.pairing ?? null;
  }

  /** Pide un código para vincular `phone` sin escanear. false: WhatsApp no espera una vinculación o no lo dio. */
  async requestPairing(connectionId: string, phone: string): Promise<boolean> {
    const entry = this.running.get(connectionId);
    const adapter = entry?.rt.adapter;
    if (!entry || !adapter?.requestPairingCode || entry.status !== 'qr') return false;
    try {
      const code = await adapter.requestPairingCode(phone);
      // Mientras se pedía pudo cortarse la conexión: ese código ya no sirve.
      if (this.status(connectionId) !== 'qr') return false;
      entry.pairing = { code, phone };
      return true;
    } catch (err) {
      entry.rt.log.warn({ err }, 'WhatsApp no dio el código de vinculación');
      return false;
    }
  }

  connectionIds(): string[] {
    return [...this.running.keys()];
  }

  /** Marca la conexión como viva si está abierta. */
  heartbeat(connectionId: string): void {
    const entry = this.running.get(connectionId);
    if (entry?.status === 'open') touchConnectionOnline(this.opts.db, connectionId, this.clock.now());
  }

  async stop(connectionId: string): Promise<void> {
    const entry = this.running.get(connectionId);
    if (!entry) return;
    clearInterval(entry.timer);
    await entry.engine.scheduler.stop();
    this.heartbeat(connectionId);
    await entry.rt.adapter.stop();
    this.running.delete(connectionId);
  }

  /** true si la conexión corre en este proceso. */
  isRunning(connectionId: string): boolean {
    return this.running.has(connectionId);
  }

  /**
   * Desvincula el número: cierra la sesión de WhatsApp, borra sus credenciales y lo detiene. Funciona
   * aunque no esté corriendo (p. ej. tras cerrarse la sesión desde el teléfono). Los datos quedan.
   */
  async unlink(connectionId: string): Promise<void> {
    const entry = this.running.get(connectionId);
    if (entry) {
      clearInterval(entry.timer);
      await entry.engine.scheduler.stop();
      this.heartbeat(connectionId);
      await entry.rt.adapter.logout();
      this.running.delete(connectionId);
    } else {
      await this.opts.factory(connectionId).logout();
    }
    setConnectionStatus(this.opts.db, connectionId, 'stopped');
    // Al vincular otro teléfono se parte de cero: identidad nueva y sin responder mensajes atrasados.
    clearConnectionSelf(this.opts.db, connectionId);
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.running.keys()]) await this.stop(id);
  }
}
