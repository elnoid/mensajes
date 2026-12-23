import { insertAdReferral } from '../db/repos/ad-referrals.js';
import { isPaused } from '../db/repos/chat-state.js';
import { getConnection } from '../db/repos/connections.js';
import { type ContactRow, upsertContact } from '../db/repos/contacts.js';
import { insertMessage } from '../db/repos/messages.js';
import type { IncomingMessage } from '../whatsapp/adapter.js';
import { hasIdentity } from '../whatsapp/jid.js';
import { shouldProcessOffline } from './offline.js';
import type { ConnectionRuntime } from './runtime.js';

/** Lo que responde a un mensaje de una clienta (motor de flujo; IA desde la iteración 4). */
export type Responder = (rt: ConnectionRuntime, contact: ContactRow, msg: IncomingMessage) => Promise<unknown>;

export type IncomingHooks = {
  respond: Responder;
  /** Mensaje con el bot pausado: no se responde, pero la palabra de salida igual termina el flujo. */
  paused?: (contact: ContactRow, msg: IncomingMessage) => unknown;
  /** Mensajes del chat "Yo" (comandos y respuestas a sus listas). */
  command?: (rt: ConnectionRuntime, text: string) => Promise<unknown>;
};

export type IncomingResult =
  | 'ignored'
  | 'self_chat'
  | 'duplicate'
  | 'human'
  | 'late'
  | 'paused'
  | 'responded';

/**
 * Procesa un mensaje entrante de una conexión:
 * chat "Yo" (comandos) → guardar (idempotente) → mensaje manual → atrasado → pausa → responder.
 */
export async function handleIncoming(
  rt: ConnectionRuntime,
  msg: IncomingMessage,
  hooks: IncomingHooks,
): Promise<IncomingResult> {
  if (msg.connectionId !== rt.connectionId || !hasIdentity(msg.contact)) return 'ignored';

  // El chat "Yo" es el canal de comandos y avisos: no se guarda como conversación.
  // Los atrasados (offline) no se ejecutan: un comando viejo no debe pausar a nadie.
  if (msg.isSelfChat) {
    if (msg.text && !msg.offline && hooks.command) await hooks.command(rt, msg.text);
    return 'self_chat';
  }

  const contact = upsertContact(rt.db, rt.connectionId, msg.contact, msg.fromMe ? undefined : msg.pushName);
  const inserted = insertMessage(rt.db, {
    connectionId: rt.connectionId,
    contactId: contact.id,
    waMessageId: msg.id,
    direction: msg.fromMe ? 'out' : 'in',
    type: msg.type,
    body: msg.text ?? null,
    fileName: msg.fileName ?? null,
    sentBy: msg.fromMe ? 'human' : 'contact',
    offline: msg.offline,
    waTimestamp: msg.timestamp,
  });
  if (!inserted) return 'duplicate';
  if (msg.fromMe) return 'human';
  if (msg.ad) {
    insertAdReferral(rt.db, { connectionId: rt.connectionId, contactId: contact.id, waMessageId: msg.id, ad: msg.ad, at: msg.timestamp });
  }

  if (msg.offline) {
    const conn = getConnection(rt.db, rt.connectionId);
    const grace = conn?.late_grace_min ?? 60;
    if (!shouldProcessOffline(msg.timestamp, rt.previousOnlineAt, grace, rt.now())) {
      rt.log.info({ connectionId: rt.connectionId, contactId: contact.id }, 'mensaje atrasado: guardado sin responder');
      return 'late';
    }
  }

  if (isPaused(rt.db, rt.connectionId, contact.id, rt.now())) {
    hooks.paused?.(contact, msg);
    return 'paused';
  }

  await hooks.respond(rt, contact, msg);
  return 'responded';
}
