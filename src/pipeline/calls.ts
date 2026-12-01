import type { Logger } from '../core/logger.js';
import type { WhatsAppAdapter } from '../whatsapp/adapter.js';

export type CallRejectOptions = {
  /** Texto enviado al chat tras rechazar (null = no enviar). */
  message: string | null;
};

/** Rechaza toda llamada entrante (voz o video). El registro en base de datos llega en la iteración 2. */
export function attachCallRejection(adapter: WhatsAppAdapter, opts: CallRejectOptions, log: Logger): void {
  adapter.on('call', async (call) => {
    await adapter.rejectCall(call);
    log.info(
      { connectionId: call.connectionId, from: call.from, isVideo: call.isVideo },
      'llamada rechazada',
    );
    if (opts.message && !call.isGroup) {
      await adapter.sendText(call.from, opts.message);
    }
  });
}
