import { getConnection } from '../db/repos/connections.js';
import { upsertContact } from '../db/repos/contacts.js';
import { insertMessage } from '../db/repos/messages.js';
import type { IncomingCall } from '../whatsapp/adapter.js';
import { hasIdentity } from '../whatsapp/jid.js';
import type { ConnectionRuntime } from './runtime.js';
import { sendToContact } from './sender.js';

/**
 * Rechaza toda llamada entrante (voz o video), la registra en `messages` con type = 'call'
 * y, si la conexión tiene `call_reject_message`, lo envía por chat.
 */
export async function handleCall(rt: ConnectionRuntime, call: IncomingCall): Promise<void> {
  await rt.adapter.rejectCall(call);
  rt.log.info({ connectionId: rt.connectionId, isVideo: call.isVideo }, 'llamada rechazada');
  if (call.isGroup || !hasIdentity(call.contact)) return;

  const contact = upsertContact(rt.db, rt.connectionId, call.contact);
  const inserted = insertMessage(rt.db, {
    connectionId: rt.connectionId,
    contactId: contact.id,
    waMessageId: `call:${call.id}`,
    direction: 'in',
    type: 'call',
    body: call.isVideo ? 'videollamada' : 'llamada de voz',
    sentBy: 'contact',
    waTimestamp: call.date,
  });
  if (!inserted) return;

  const message = getConnection(rt.db, rt.connectionId)?.call_reject_message;
  if (message) await sendToContact(rt, contact, message, 'system');
}
