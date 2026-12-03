import type { FastifyInstance } from 'fastify';
import type { ConnectionManager } from '../connections/manager.js';
import type { ConnectionSetup } from '../flows/loader.js';
import { buildPanel } from './server.js';
import type { PanelLive, PanelOptions } from './types.js';

/** Conecta el panel con el gestor de conexiones que corre en el mismo proceso. */
export function liveFromManager(
  manager: ConnectionManager,
  setups: (connectionId: string) => ConnectionSetup | undefined,
  timeScale = 1,
): PanelLive {
  return {
    status: (id) => manager.status(id),
    qr: (id) => manager.qr(id),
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
    timeScale,
  };
}

/** Arranca el panel y escucha en host:port. */
export async function startPanel(opts: PanelOptions & { host: string; port: number }): Promise<FastifyInstance> {
  const app = await buildPanel(opts);
  await app.listen({ host: opts.host, port: opts.port });
  return app;
}
