import { createLogger } from '../src/core/logger.js';
import { ConnectionManager } from '../src/connections/manager.js';
import { type DB, openDatabase } from '../src/db/database.js';
import { echoResponder } from '../src/pipeline/echo.js';
import type { Responder } from '../src/pipeline/incoming.js';
import { FakeAdapter } from '../src/whatsapp/fake/fake-adapter.js';

export const silentLog = createLogger('silent');

/** Base en memoria + gestor con adaptadores falsos. `adapters` se llena al arrancar cada conexión. */
export function setup(opts: { db?: DB; now?: () => Date; respond?: Responder } = {}) {
  const db = opts.db ?? openDatabase(':memory:');
  const adapters = new Map<string, FakeAdapter>();
  const manager = new ConnectionManager({
    db,
    log: silentLog,
    respond: opts.respond ?? echoResponder,
    ...(opts.now ? { now: opts.now } : {}),
    factory: (id) => {
      const a = new FakeAdapter(id, { lid: `9${id.length}0000000001`, phone: `5690000000${id.length}` });
      adapters.set(id, a);
      return a;
    },
  });
  return { db, manager, adapters, adapter: (id: string) => adapters.get(id)! };
}

export const CLIENTA = { lid: '176400000000001', phone: '56911111111' };
export const CLIENTA2 = { lid: '176400000000002', phone: '56922222222' };
