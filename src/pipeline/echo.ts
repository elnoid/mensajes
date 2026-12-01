import type { Logger } from '../core/logger.js';
import type { WhatsAppAdapter } from '../whatsapp/adapter.js';

/**
 * Iteración 1: responde "eco: <texto>" a los mensajes de texto entrantes.
 * Se reemplaza por el pipeline real (flujos + IA) en las iteraciones 3 y 4.
 */
export function attachEcho(adapter: WhatsAppAdapter, log: Logger): void {
  adapter.on('message', async (msg) => {
    if (msg.fromMe || msg.type !== 'text' || !msg.text) return;
    log.info({ connectionId: msg.connectionId, chatId: msg.chatId }, 'mensaje recibido, respondiendo eco');
    await adapter.sendText(msg.chatId, `eco: ${msg.text}`);
  });
}
