import type { Responder } from './incoming.js';
import { sendToContact } from './sender.js';

/**
 * Respuesta provisoria: "eco: <texto>" a mensajes de texto.
 * Se reemplaza por el motor de flujo (iteración 3) y la IA (iteración 4).
 */
export const echoResponder: Responder = async (rt, contact, msg) => {
  if (msg.type !== 'text' || !msg.text) return;
  await sendToContact(rt, contact, `eco: ${msg.text}`, 'system');
};
