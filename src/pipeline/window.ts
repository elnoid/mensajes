import { lastIncomingAt } from '../db/repos/messages.js';
import { SERVICE_WINDOW_MS } from '../whatsapp/adapter.js';
import type { ConnectionRuntime } from './runtime.js';

/**
 * Ventana de atención de la API oficial: hasta 24 h después del último mensaje de la clienta se le
 * escribe libremente; después, solo con una plantilla aprobada por Meta. Por QR siempre está abierta.
 */
export type ReplyWindow = {
  official: boolean;
  open: boolean;
  /** Último mensaje de la clienta (null si nunca escribió). */
  lastIncoming: Date | null;
  /** Hasta cuándo se le puede escribir libremente (solo tiene sentido en la API oficial). */
  closesAt: Date | null;
};

export function replyWindow(rt: ConnectionRuntime, contactId: number): ReplyWindow {
  const last = lastIncomingAt(rt.db, rt.connectionId, contactId);
  const lastIncoming = last ? new Date(last) : null;
  const closesAt = lastIncoming ? new Date(lastIncoming.getTime() + SERVICE_WINDOW_MS) : null;
  const official = Boolean(rt.adapter.official);
  return { official, open: !official || (closesAt !== null && rt.now() < closesAt), lastIncoming, closesAt };
}
