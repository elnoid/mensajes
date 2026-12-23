import { randomUUID } from 'node:crypto';
import { type ContactRow, toRef } from '../db/repos/contacts.js';
import { insertMessage, type SentBy } from '../db/repos/messages.js';
import type { MessageType, OutgoingMedia, OutgoingTemplate, QuotedMessage } from '../whatsapp/adapter.js';
import { chatJidFor } from '../whatsapp/jid.js';
import type { ConnectionRuntime } from './runtime.js';

/** Quién envía: el bot (flujo, IA, sistema) o la dueña desde el panel (`human`). */
type BotSender = Exclude<SentBy, 'contact'>;

function record(
  rt: ConnectionRuntime,
  contact: ContactRow,
  id: string,
  type: MessageType,
  body: string | null,
  mediaPath: string | null,
  sentBy: BotSender,
): void {
  insertMessage(rt.db, {
    connectionId: rt.connectionId,
    contactId: contact.id,
    waMessageId: id || `local-${randomUUID()}`,
    direction: 'out',
    type,
    body,
    mediaPath,
    sentBy,
    waTimestamp: rt.now(),
  });
}

/** Envía texto a un contacto (citando un mensaje suyo si se indica) y lo registra como mensaje saliente. */
export async function sendToContact(
  rt: ConnectionRuntime,
  contact: ContactRow,
  text: string,
  sentBy: BotSender,
  quote?: QuotedMessage,
): Promise<string> {
  const id = await rt.adapter.sendText(chatJidFor(toRef(contact)), text, quote);
  record(rt, contact, id, 'text', text, null, sentBy);
  return id;
}

const MEDIA_TYPE: Record<OutgoingMedia['kind'], MessageType> = { voice: 'audio', image: 'image', document: 'document' };

/** Envía nota de voz, imagen o documento y lo registra (body = nombre visible o texto de la imagen). */
export async function sendMediaToContact(
  rt: ConnectionRuntime,
  contact: ContactRow,
  media: OutgoingMedia,
  sentBy: BotSender,
): Promise<string> {
  const id = await rt.adapter.sendMedia(chatJidFor(toRef(contact)), media);
  const body = media.kind === 'document' ? media.fileName : media.kind === 'image' ? (media.caption ?? null) : null;
  record(rt, contact, id, MEDIA_TYPE[media.kind], body, media.path, sentBy);
  return id;
}

/**
 * Envía una plantilla aprobada por Meta (API oficial, fuera de la ventana de 24 h) y la registra; en el
 * chat del panel se ve como «Plantilla «nombre»» con sus valores.
 */
export async function sendTemplateToContact(
  rt: ConnectionRuntime,
  contact: ContactRow,
  template: OutgoingTemplate,
  sentBy: BotSender,
): Promise<string> {
  if (!rt.adapter.sendTemplate) throw new Error('Este número no envía plantillas (solo la API oficial)');
  const id = await rt.adapter.sendTemplate(chatJidFor(toRef(contact)), template);
  const values = template.params.length ? `: ${template.params.join(' · ')}` : '';
  record(rt, contact, id, 'text', `📋 Plantilla «${template.name}»${values}`, null, sentBy);
  return id;
}
