import type { ContactRow } from '../db/repos/contacts.js';
import type { OutgoingMedia, OutgoingTemplate } from '../whatsapp/adapter.js';
import type { ConnectionRuntime } from './runtime.js';
import { sendMediaToContact, sendTemplateToContact, sendToContact } from './sender.js';
import { replyWindow } from './window.js';

/** Mensaje que la dueña escribe desde el panel («Chats» → un chat → Responder). */
export type ManualMessage =
  | { kind: 'text'; text: string }
  | { kind: 'template'; template: OutgoingTemplate }
  /** Archivos (imagen, PDF o nota de voz) y, si viene, un texto después. */
  | { kind: 'files'; media: OutgoingMedia[]; text?: string };
/** `sent`: con un error a mitad de camino, cuántos mensajes sí alcanzaron a salir. */
export type ManualResult = { ok: true } | { ok: false; reason: string; sent?: number };

/** Largo máximo de un texto de WhatsApp. */
export const MAX_MANUAL_TEXT = 4096;

/**
 * Envía a la clienta lo que la dueña escribió en el panel y lo guarda como suyo (`sent_by = 'human'`,
 * igual que lo que escribe desde el teléfono). No pausa el bot: eso lo hace el panel si la dueña lo deja marcado.
 */
export async function sendManual(rt: ConnectionRuntime, contact: ContactRow, msg: ManualMessage): Promise<ManualResult> {
  const window = replyWindow(rt, contact.id);
  if (msg.kind !== 'template' && !window.open) {
    return {
      ok: false,
      reason: 'Pasaron más de 24 horas desde su último mensaje: por la API oficial solo se le puede escribir con una plantilla aprobada por Meta.',
    };
  }
  if (msg.kind === 'template' && !rt.adapter.sendTemplate) return { ok: false, reason: 'Las plantillas de Meta son solo para números por la API oficial.' };
  let sent = 0;
  try {
    if (msg.kind === 'files') {
      for (const media of msg.media) {
        await sendMediaToContact(rt, contact, media, 'human');
        sent += 1;
      }
      if (msg.text) await sendToContact(rt, contact, msg.text, 'human');
    } else if (msg.kind === 'text') await sendToContact(rt, contact, msg.text, 'human');
    else await sendTemplateToContact(rt, contact, msg.template, 'human');
    return { ok: true };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    rt.log.warn({ err: reason, contactId: contact.id }, 'no se pudo enviar el mensaje escrito en el panel');
    return { ok: false, reason: `WhatsApp no aceptó el mensaje: ${reason}`, ...(sent ? { sent } : {}) };
  }
}
