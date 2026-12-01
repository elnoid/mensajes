import { getConnection } from '../db/repos/connections.js';
import { type ContactRow, upsertContact } from '../db/repos/contacts.js';
import { insertMessage } from '../db/repos/messages.js';
import type { IncomingMessage } from '../whatsapp/adapter.js';
import { hasIdentity } from '../whatsapp/jid.js';
import { shouldProcessOffline } from './offline.js';
import type { ConnectionRuntime } from './runtime.js';

/** Lo que responde a un mensaje de una clienta (eco ahora; flujo + IA desde la iteración 3). */
export type Responder = (rt: ConnectionRuntime, contact: ContactRow, msg: IncomingMessage) => Promise<void>;

export type IncomingResult =
  | 'ignored'
  | 'self_chat'
  | 'duplicate'
  | 'human'
  | 'late'
  | 'responded';

/**
 * Procesa un mensaje entrante de una conexión:
 * guardar (idempotente) → chat "Yo" → mensaje manual → atrasado → responder.
 */
export async function handleIncoming(
  rt: ConnectionRuntime,
  msg: IncomingMessage,
  respond: Responder,
): Promise<IncomingResult> {
  if (msg.connectionId !== rt.connectionId || !hasIdentity(msg.contact)) return 'ignored';

  // Los comandos del chat "Yo" llegan en la iteración 3; no se guardan como conversación.
  if (msg.isSelfChat) {
    rt.log.debug({ connectionId: rt.connectionId }, 'mensaje en chat propio (comandos: iteración 3)');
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
    sentBy: msg.fromMe ? 'human' : 'contact',
    offline: msg.offline,
    waTimestamp: msg.timestamp,
  });
  if (!inserted) return 'duplicate';
  if (msg.fromMe) return 'human';

  if (msg.offline) {
    const conn = getConnection(rt.db, rt.connectionId);
    const grace = conn?.late_grace_min ?? 60;
    if (!shouldProcessOffline(msg.timestamp, rt.previousOnlineAt, grace, rt.now())) {
      rt.log.info({ connectionId: rt.connectionId, contactId: contact.id }, 'mensaje atrasado: guardado sin responder');
      return 'late';
    }
  }

  await respond(rt, contact, msg);
  return 'responded';
}
