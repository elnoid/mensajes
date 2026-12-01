import { parseArgs } from 'node:util';
import qrcode from 'qrcode-terminal';
import { authStateDir, ConnectionIdSchema, loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { attachCallRejection } from './pipeline/calls.js';
import { attachEcho } from './pipeline/echo.js';
import { BaileysAdapter } from './whatsapp/baileys/baileys-adapter.js';

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { connection: { type: 'string', default: 'prueba' } } });
  const connectionId = ConnectionIdSchema.parse(values.connection);
  const config = loadConfig();
  const log = createLogger(config.logLevel);

  const adapter = new BaileysAdapter({
    connectionId,
    authDir: authStateDir(config, connectionId),
    logger: log,
  });

  adapter.on('qr', (qr) => {
    log.info({ connectionId }, 'escanea el QR con WhatsApp > Dispositivos vinculados');
    qrcode.generate(qr, { small: true });
  });
  adapter.on('status', (status) => log.info({ connectionId, status }, 'estado de conexión'));
  adapter.on('message', (msg) =>
    log.debug(
      { connectionId, chatId: msg.chatId, chatIdAlt: msg.chatIdAlt, fromMe: msg.fromMe, type: msg.type },
      'diagnóstico: mensaje normalizado',
    ),
  );
  attachCallRejection(adapter, { message: config.callRejectMessage }, log);
  attachEcho(adapter, log);

  const shutdown = async (signal: string): Promise<void> => {
    log.info({ signal }, 'deteniendo');
    await adapter.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await adapter.start();
}

main().catch((err: unknown) => {
  process.stderr.write(`Error fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
