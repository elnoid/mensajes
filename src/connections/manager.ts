import type { Logger } from '../core/logger.js';
import type { DB } from '../db/database.js';
import {
  getConnection,
  setConnectionSelf,
  setConnectionStatus,
  touchConnectionOnline,
} from '../db/repos/connections.js';
import { handleCall } from '../pipeline/calls.js';
import { handleIncoming, type Responder } from '../pipeline/incoming.js';
import type { ConnectionRuntime } from '../pipeline/runtime.js';
import type { ConnectionStatus, WhatsAppAdapter } from '../whatsapp/adapter.js';

export type AdapterFactory = (connectionId: string) => WhatsAppAdapter;

export type ManagerOptions = {
  db: DB;
  log: Logger;
  factory: AdapterFactory;
  respond: Responder;
  now?: () => Date;
  /** Cada cuánto se marca la conexión como viva (last_online_at). */
  heartbeatMs?: number;
  onQr?: (connectionId: string, qr: string) => void;
};

type Running = { rt: ConnectionRuntime; status: ConnectionStatus; timer: NodeJS.Timeout };

/** Arranca y detiene conexiones. Cada una tiene su adaptador y su runtime, aislados por connection_id. */
export class ConnectionManager {
  private readonly running = new Map<string, Running>();
  private readonly now: () => Date;

  constructor(private readonly opts: ManagerOptions) {
    this.now = opts.now ?? (() => new Date());
  }

  runtime(connectionId: string): ConnectionRuntime | undefined {
    return this.running.get(connectionId)?.rt;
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
      now: this.now,
      previousOnlineAt: row.last_online_at ? new Date(row.last_online_at) : null,
    };
    const timer = setInterval(() => this.heartbeat(connectionId), this.opts.heartbeatMs ?? 60_000);
    timer.unref();
    const entry: Running = { rt, status: 'stopped', timer };
    this.running.set(connectionId, entry);

    adapter.on('status', (status) => {
      entry.status = status;
      setConnectionStatus(this.opts.db, connectionId, status);
      rt.log.info({ status }, 'estado de conexión');
      if (status === 'open') {
        const self = adapter.self();
        if (self) setConnectionSelf(this.opts.db, connectionId, self);
        this.heartbeat(connectionId);
      }
    });
    adapter.on('qr', (qr) => this.opts.onQr?.(connectionId, qr));
    adapter.on('message', async (msg) => {
      const result = await handleIncoming(rt, msg, this.opts.respond);
      rt.log.debug({ result, type: msg.type, offline: msg.offline }, 'mensaje procesado');
    });
    adapter.on('call', (call) => handleCall(rt, call));

    await adapter.start();
    return rt;
  }

  /** Marca la conexión como viva si está abierta. */
  heartbeat(connectionId: string): void {
    const entry = this.running.get(connectionId);
    if (entry?.status === 'open') touchConnectionOnline(this.opts.db, connectionId, this.now());
  }

  async stop(connectionId: string): Promise<void> {
    const entry = this.running.get(connectionId);
    if (!entry) return;
    clearInterval(entry.timer);
    this.heartbeat(connectionId);
    await entry.rt.adapter.stop();
    this.running.delete(connectionId);
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.running.keys()]) await this.stop(id);
  }
}
