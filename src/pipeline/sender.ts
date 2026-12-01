import { type ContactRow, toRef } from '../db/repos/contacts.js';
import { insertMessage, type SentBy } from '../db/repos/messages.js';
import { chatJidFor } from '../whatsapp/jid.js';
import type { ConnectionRuntime } from './runtime.js';

/** Envía texto a un contacto y lo registra como mensaje saliente. */
export async function sendToContact(
  rt: ConnectionRuntime,
  contact: ContactRow,
  text: string,
  sentBy: Exclude<SentBy, 'contact' | 'human'>,
): Promise<string> {
  const id = await rt.adapter.sendText(chatJidFor(toRef(contact)), text);
  insertMessage(rt.db, {
    connectionId: rt.connectionId,
    contactId: contact.id,
    waMessageId: id || `local-${Date.now()}`,
    direction: 'out',
    type: 'text',
    body: text,
    sentBy,
    waTimestamp: rt.now(),
  });
  return id;
}
