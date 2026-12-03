import { type ContactRow, toRef } from '../db/repos/contacts.js';
import { logFlowEvent } from '../db/repos/events.js';
import type { FlowRunRow } from '../db/repos/runs.js';
import { findWaLabel } from '../db/repos/wa-labels.js';
import type { ConnectionRuntime } from '../pipeline/runtime.js';
import { chatJidFor } from '../whatsapp/jid.js';

/** Resultado de poner una etiqueta de WhatsApp (queda en flow_events como `wa_label`). */
export type WaLabelResult = 'ok' | 'no_business' | 'no_existe' | 'error';

export type WaLabelerOptions = {
  /** Espera antes del único reintento (ms). */
  retryDelayMs?: number;
  /** Tiempo máximo de cada intento (ms). */
  timeoutMs?: number;
};

/**
 * Pone etiquetas de WhatsApp Business en los chats, en segundo plano. Es un extra visual:
 * la etiqueta interna ya quedó guardada antes, y ningún error de aquí corta el flujo.
 */
export class WaLabeler {
  private readonly pending = new Set<Promise<void>>();
  private warnedNoBusiness = false;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;

  constructor(
    private readonly rt: ConnectionRuntime,
    opts: WaLabelerOptions = {},
  ) {
    this.retryDelayMs = opts.retryDelayMs ?? 2_000;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  /** Encola la etiqueta y vuelve de inmediato. Llamar después de confirmar los cambios en la base. */
  apply(run: FlowRunRow, contact: ContactRow, name: string | undefined): void {
    if (!name) return;
    const p = this.put(run, contact, name)
      .catch((err: unknown) => this.rt.log.error({ err }, 'etiqueta de WhatsApp: error inesperado'))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Espera las etiquetas en curso (tests y apagado ordenado). */
  async settle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  private async put(run: FlowRunRow, contact: ContactRow, name: string): Promise<void> {
    const { adapter, db, connectionId, log } = this.rt;
    const record = (result: WaLabelResult, detail: Record<string, unknown> = {}) =>
      logFlowEvent(db, {
        connectionId,
        contactId: contact.id,
        runId: run.id,
        event: 'wa_label',
        detail: { etiqueta: name, resultado: result, ...detail },
        at: this.rt.now(),
      });

    if (adapter.isBusiness() === false) {
      if (!this.warnedNoBusiness) {
        this.warnedNoBusiness = true;
        log.warn('el flujo pide etiquetas de WhatsApp, pero este número no usa WhatsApp Business: se omiten');
      }
      record('no_business');
      return;
    }
    const label = findWaLabel(db, connectionId, name);
    if (!label) {
      log.warn({ etiqueta: name }, 'la etiqueta de WhatsApp no existe en el teléfono: créala en WhatsApp Business');
      record('no_existe');
      return;
    }

    const chatId = chatJidFor(toRef(contact));
    let lastError = '';
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await withTimeout(adapter.setChatLabel(chatId, label.label_id, true), this.timeoutMs);
        record('ok', { id: label.label_id });
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt === 1 && this.retryDelayMs > 0) await new Promise((r) => setTimeout(r, this.retryDelayMs));
      }
    }
    log.warn({ etiqueta: name, error: lastError }, 'no se pudo poner la etiqueta de WhatsApp (el flujo sigue)');
    record('error', { error: lastError.slice(0, 200) });
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`sin respuesta en ${Math.round(ms / 1000)} s`)), ms);
    timer.unref();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
