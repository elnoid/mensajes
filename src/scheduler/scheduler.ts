import type { Clock } from '../core/clock.js';
import type { Logger } from '../core/logger.js';
import type { DB } from '../db/database.js';
import {
  claimJob,
  finishJob,
  getJob,
  type JobRow,
  listDueJobs,
  nextPendingRunAt,
  resetStuckJobs,
  retryJob,
} from '../db/repos/jobs.js';

/**
 * Ejecuta el job. Debe dejarlo en un estado final (done/cancelled/discarded/expired) dentro de la
 * misma transacción en que agenda lo siguiente; si vuelve sin hacerlo, se marca done.
 * Si lanza un error, el programador reintenta y, al agotar intentos, lo marca failed.
 */
export type JobHandler = (job: JobRow) => Promise<void>;

export type SchedulerOptions = {
  db: DB;
  connectionId: string;
  clock: Clock;
  log: Logger;
  handler: JobHandler;
  /** Se llama cuando un job agota sus intentos. */
  onFailed?: (job: JobRow, err: unknown) => Promise<void> | void;
  /** Si devuelve false, no se ejecuta nada (p. ej. conexión caída): los jobs esperan. */
  canRun?: () => boolean;
  maxAttempts?: number;
  retryDelayMs?: number;
};

/**
 * Programador de una conexión. Los jobs viven en scheduled_jobs (nada solo en memoria):
 * un reinicio del proceso retoma los pendientes. Idempotente: cada job se toma con un UPDATE
 * condicional, así que dos ejecuciones simultáneas nunca envían lo mismo.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private loop: Promise<number> | null = null;
  private again = false;

  constructor(private readonly opts: SchedulerOptions) {}

  /** Tras un reinicio: los jobs que quedaron a medias vuelven a pendiente. */
  recover(): number {
    const n = resetStuckJobs(this.opts.db, this.opts.connectionId, this.opts.clock.now());
    if (n > 0) this.opts.log.warn({ jobs: n }, 'jobs interrumpidos por un reinicio: se reintentan');
    return n;
  }

  start(intervalMs = 250): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runDue(), intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.loop;
  }

  nextRunAt(): Date | null {
    return nextPendingRunAt(this.opts.db, this.opts.connectionId);
  }

  /**
   * Ejecuta todos los jobs vencidos, incluidos los que se agenden con hora pasada mientras corre.
   * Si ya hay una pasada en curso, la marca para repetir y espera a que termine.
   */
  runDue(): Promise<number> {
    if (this.loop) {
      this.again = true;
      return this.loop;
    }
    this.loop = this.drain().finally(() => {
      this.loop = null;
    });
    return this.loop;
  }

  private async drain(): Promise<number> {
    let count = 0;
    do {
      this.again = false;
      for (;;) {
        if (this.opts.canRun && !this.opts.canRun()) return count;
        const due = listDueJobs(this.opts.db, this.opts.connectionId, this.opts.clock.now(), 20);
        if (due.length === 0) break;
        for (const job of due) {
          if (await this.execute(job)) count += 1;
        }
      }
    } while (this.again);
    return count;
  }

  private async execute(job: JobRow): Promise<boolean> {
    const { db, connectionId, clock, log } = this.opts;
    if (!claimJob(db, connectionId, job.id, clock.now())) return false;
    const claimed = getJob(db, connectionId, job.id)!;
    try {
      await this.opts.handler(claimed);
      if (getJob(db, connectionId, job.id)?.status === 'running') {
        finishJob(db, connectionId, job.id, 'done', clock.now());
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const max = this.opts.maxAttempts ?? 3;
      if (claimed.attempts < max) {
        const delay = (this.opts.retryDelayMs ?? 15_000) * claimed.attempts;
        log.warn({ err, jobId: job.id, kind: job.kind, attempt: claimed.attempts }, 'job falló, se reintenta');
        retryJob(db, connectionId, job.id, new Date(clock.now().getTime() + delay), message, clock.now());
      } else {
        log.error({ err, jobId: job.id, kind: job.kind }, 'job falló definitivamente');
        finishJob(db, connectionId, job.id, 'failed', clock.now(), message);
        await this.opts.onFailed?.(claimed, err);
      }
    }
    return true;
  }
}
