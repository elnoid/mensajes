import path from 'node:path';
import { parseArgs } from 'node:util';
import qrcode from 'qrcode-terminal';
import { authStateDir, ConnectionIdSchema, loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { ConnectionManager } from './connections/manager.js';
import { openDatabase } from './db/database.js';
import { ensureConnection, listEnabledConnections } from './db/repos/connections.js';
import { echoResponder } from './pipeline/echo.js';
import { BaileysAdapter } from './whatsapp/baileys/baileys-adapter.js';

/**
 * Uso:
 *   npm run dev                       → arranca todas las conexiones habilitadas (crea "prueba" si no hay ninguna)
 *   npm run dev -- --connection <id>  → arranca solo esa conexión (la crea si no existe)
 */
async function main(): Promise<void> {
  const { values } = parseArgs({ options: { connection: { type: 'string' } } });
  const config = loadConfig();
  const log = createLogger(config.logLevel);
  const db = openDatabase(path.join(config.dataDir, 'app.db'));

  let ids: string[];
  if (values.connection) {
    const id = ConnectionIdSchema.parse(values.connection);
    ensureConnection(db, id);
    ids = [id];
  } else {
    ids = listEnabledConnections(db).map((c) => c.id);
    if (ids.length === 0) ids = [ensureConnection(db, 'prueba').id];
  }

  const manager = new ConnectionManager({
    db,
    log,
    respond: echoResponder,
    factory: (connectionId) =>
      new BaileysAdapter({ connectionId, authDir: authStateDir(config, connectionId), logger: log }),
    onQr: (connectionId, qr) => {
      log.info({ connectionId }, 'escanea el QR con WhatsApp > Dispositivos vinculados');
      qrcode.generate(qr, { small: true });
    },
  });

  const shutdown = async (signal: string): Promise<void> => {
    log.info({ signal }, 'deteniendo');
    await manager.stopAll();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  for (const id of ids) await manager.start(id);
  log.info({ connections: ids }, 'conexiones iniciadas');
}

main().catch((err: unknown) => {
  process.stderr.write(`Error fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
