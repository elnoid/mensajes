import type { FastifyInstance } from 'fastify';
import type { ConnectionManager } from '../connections/manager.js';
import { getContact } from '../db/repos/contacts.js';
import type { ConnectionSetup } from '../flows/loader.js';
import { sendManual } from '../pipeline/manual.js';
import { replyWindow } from '../pipeline/window.js';
import { buildPanel } from './server.js';
import type { PanelLive, PanelOptions } from './types.js';

/** Conecta el panel con el gestor de conexiones que corre en el mismo proceso. */
export function liveFromManager(
  manager: ConnectionManager,
  setups: (connectionId: string) => ConnectionSetup | undefined,
  timeScale = 1,
  /** Vuelve a leer la configuración de un número (sin guardarla), p. ej. tras cambiar de dueña. */
  reload?: (connectionId: string) => ConnectionSetup,
): PanelLive {
  return {
    status: (id) => manager.status(id),
    qr: (id) => manager.qr(id),
    pairing: (id) => manager.pairing(id),
    requestPairing: (id, phone) => manager.requestPairing(id, phone),
    setup: setups,
    reloadFlows: (id) => manager.engine(id)?.reloadFlows(),
    start: async (id) => {
      if (manager.isRunning(id)) {
        if (manager.status(id) !== 'logged_out') return;
        await manager.unlink(id); // la sesión se cerró desde el teléfono: credenciales nuevas
      }
      await manager.start(id);
    },
    unlink: (id) => manager.unlink(id),
    ownerChanged: (id) => {
      const current = setups(id);
      if (current && reload) {
        try {
          const fresh = reload(id);
          Object.assign(current, { variables: fresh.variables, mediaDir: fresh.mediaDir, accountDir: fresh.accountDir, ai: fresh.ai });
        } catch {
          // Falta algo en la cuenta nueva (p. ej. el banco): sigue con lo anterior hasta reiniciar.
        }
      }
      manager.engine(id)?.reloadFlows();
    },
    replyWindow: (id, contactId) => {
      const rt = manager.runtime(id);
      return rt ? replyWindow(rt, contactId) : null;
    },
    sendManual: async (id, contactId, msg) => {
      const rt = manager.runtime(id);
      if (!rt || manager.status(id) !== 'open') return { ok: false, reason: 'El número no está conectado: revisa su estado en «Resumen».' };
      const contact = getContact(rt.db, id, contactId);
      if (!contact) return { ok: false, reason: 'No existe ese chat.' };
      return sendManual(rt, contact, msg);
    },
    official: (id) => Boolean(manager.runtime(id)?.adapter.official),
    approveReceipt: async (id, contactId, waMessageId, amount, by) => {
      const rt = manager.runtime(id);
      const engine = manager.engine(id);
      if (!rt || !engine || manager.status(id) !== 'open') return { ok: false, reason: 'El número no está conectado: revisa su estado en «Resumen».' };
      const contact = getContact(rt.db, id, contactId);
      if (!contact) return { ok: false, reason: 'No existe ese chat.' };
      return engine.approveReceipt(contact, waMessageId, amount, by);
    },
    startableFlows: (id) => (manager.status(id) === 'open' ? (manager.engine(id)?.startableFlows ?? []) : []),
    startFlow: async (id, contactId, flowName, by) => {
      const rt = manager.runtime(id);
      const engine = manager.engine(id);
      if (!rt || !engine || manager.status(id) !== 'open') return { ok: false, reason: 'El número no está conectado: revisa su estado en «Resumen».' };
      const contact = getContact(rt.db, id, contactId);
      if (!contact) return { ok: false, reason: 'No existe ese chat.' };
      return engine.startManually(contact, flowName, by);
    },
    timeScale,
  };
}

/** Arranca el panel y escucha en host:port. */
export async function startPanel(opts: PanelOptions & { host: string; port: number }): Promise<FastifyInstance> {
  const app = await buildPanel(opts);
  await app.listen({ host: opts.host, port: opts.port });
  return app;
}
