import path from 'node:path';
import { parseArgs } from 'node:util';
import qrcode from 'qrcode-terminal';
import { FixedReceiptReader } from './ai/simple.js';
import { authStateDir, ConnectionIdSchema, loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { ConnectionManager, defaultAi } from './connections/manager.js';
import { openDatabase } from './db/database.js';
import { ensureConnection, listEnabledConnections } from './db/repos/connections.js';
import { type ConnectionSetup, FlowConfigError, loadConnectionSetup } from './flows/loader.js';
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

  // Se valida todo antes de conectar: si falta un archivo o el banco, el bot no arranca.
  const setups = new Map<string, ConnectionSetup>();
  for (const id of ids) setups.set(id, loadConnectionSetup(config, id));

  if (config.devTimeScale > 1) {
    log.warn({ escala: config.devTimeScale }, '⚠️  MODO ACELERADO (DEV_ESCALA_TIEMPO): solo para pruebas, nunca en el número de ventas');
  }
  if (config.devReceipt === 'valido') {
    log.warn('⚠️  DEV_COMPROBANTE=valido: toda imagen cuenta como comprobante válido (solo pruebas)');
  }

  const ai = defaultAi();
  ai.receipts = new FixedReceiptReader(config.devReceipt === 'valido' ? 'valid' : 'doubtful');

  const manager = new ConnectionManager({
    db,
    log,
    ai,
    timeScale: config.devTimeScale,
    setup: (id) => setups.get(id)!,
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
  if (err instanceof FlowConfigError) {
    process.stderr.write(`\n❌ ${err.message}\n\nCorrige lo anterior y vuelve a ejecutar el bot.\n`);
  } else {
    process.stderr.write(`Error fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  }
  process.exit(1);
});
