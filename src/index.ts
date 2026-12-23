import { HttpFxSource } from './ads/fx.js';
import { GraphMetaAdsClient } from './ads/graph-client.js';
import { GraphMetaLogin } from './ads/login.js';
import { PushWatcher } from './push/watcher.js';
import { WebPushSender } from './push/web-push-sender.js';
import path from 'node:path';
import { parseArgs } from 'node:util';
import qrcode from 'qrcode-terminal';
import { AnthropicClaudeClient, ClaudeService, verifyAnthropicKey } from './ai/claude.js';
import { AiKeys, clientForNumber } from './ai/keys.js';
import { ClaudeIntentClassifier } from './ai/claude-intents.js';
import { ClaudeReceiptReader } from './ai/claude-receipts.js';
import { ClaudeReplyWriter } from './ai/claude-replies.js';
import { FixedReceiptReader } from './ai/simple.js';
import type { AiServices } from './ai/types.js';
import { systemClock } from './core/clock.js';
import { authStateDir, ConnectionIdSchema, loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { ConnectionManager, defaultAi } from './connections/manager.js';
import { openDatabase } from './db/database.js';
import { ensureConnection, listEnabledConnections } from './db/repos/connections.js';
import { type ConnectionSetup, FlowConfigError, loadConnectionSetup } from './flows/loader.js';
import { flowOwnerOf } from './db/repos/flows.js';
import { countPanelUsers } from './db/repos/panel-users.js';
import { liveFromManager, startPanel } from './panel/start.js';
import { GitUpdater } from './updates/git-updater.js';
import { BaileysAdapter } from './whatsapp/baileys/baileys-adapter.js';
import { MetaAppConfig } from './whatsapp/cloud/app-config.js';
import { CloudAdapter, subscribeCloudApp, verifyCloudCredentials } from './whatsapp/cloud/cloud-adapter.js';
import { readCloudCredentials } from './whatsapp/cloud/credentials.js';
import { CloudWebhookHub } from './whatsapp/cloud/webhook.js';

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
  // Los números agregados desde el panel se cargan al encenderlos (si falla, el panel muestra el motivo).
  const setupFor = (id: string): ConnectionSetup => {
    if (!setups.has(id)) setups.set(id, loadConnectionSetup(config, id, flowOwnerOf(db, id)));
    return setups.get(id)!;
  };
  for (const id of ids) setupFor(id);

  if (config.devTimeScale > 1) {
    log.warn({ escala: config.devTimeScale }, '⚠️  MODO ACELERADO (DEV_ESCALA_TIEMPO): solo para pruebas, nunca en el número de ventas');
  }
  if (config.devReceipt === 'valido') {
    log.warn('⚠️  DEV_COMPROBANTE=valido: toda imagen cuenta como comprobante válido (solo pruebas)');
  }

  // Sin IA (números con la IA apagada, o sin clave): palabras clave y comprobantes siempre dudosos.
  const simpleAi = defaultAi();
  simpleAi.receipts = new FixedReceiptReader(config.devReceipt === 'valido' ? 'valid' : 'doubtful');

  // Con IA: Claude Haiku 5.5, con la clave de la dueña de cada número (data/cuentas/<cuenta>/anthropic.json,
  // se conecta en el panel). La del .env (ANTHROPIC_API_KEY) es solo de administradores y números sin dueña.
  const aiKeys = new AiKeys({ db, dataDir: config.dataDir, serverKey: config.anthropicApiKey });
  const service = new ClaudeService({
    db,
    client: clientForNumber(db, aiKeys, (apiKey) => new AnthropicClaudeClient(apiKey ? { apiKey } : {})),
    clock: systemClock,
    log,
  });
  const claudeAi: AiServices = {
    intents: new ClaudeIntentClassifier(service),
    receipts: config.devReceipt === 'valido' ? simpleAi.receipts : new ClaudeReceiptReader(service),
    replies: new ClaudeReplyWriter(service),
  };
  for (const id of ids) if (!aiKeys.readyFor(id)) log.warn({ connectionId: id }, 'sin clave de Anthropic para este número: la IA queda apagada');

  // Avisos del webhook de la API oficial (panel) → adaptador de cada número.
  const cloudHub = new CloudWebhookHub();
  // App Secret y token de verificación del webhook: del .env o de data/meta-app.json (se completan en el panel).
  const metaApp = new MetaAppConfig(config.dataDir, { appSecret: config.meta.appSecret, verifyToken: config.meta.verifyToken });
  metaApp.ensureVerifyToken();

  const manager = new ConnectionManager({
    db,
    log,
    ai: claudeAi,
    aiReady: (id) => aiKeys.readyFor(id),
    basicAi: simpleAi,
    timeScale: config.devTimeScale,
    setup: setupFor,
    // Con data/conexiones/<id>/meta.json el número va por la API oficial de WhatsApp; si no, por QR.
    factory: (connectionId) => {
      const credentials = readCloudCredentials(config.dataDir, connectionId);
      if (credentials) {
        if (!metaApp.appSecret() || config.panel.port === 0) {
          log.warn({ connectionId }, 'número por la API oficial: sin App Secret de Meta o sin panel no llegan los mensajes (webhook)');
        }
        return new CloudAdapter({ connectionId, credentials, hub: cloudHub, logger: log, graphVersion: config.meta.graphVersion });
      }
      return new BaileysAdapter({ connectionId, authDir: authStateDir(config, connectionId), logger: log });
    },
    onQr: (connectionId, qr) => {
      log.info({ connectionId }, 'escanea el QR con WhatsApp > Dispositivos vinculados');
      qrcode.generate(qr, { small: true });
    },
  });

  const live = liveFromManager(manager, (id) => setups.get(id), config.devTimeScale, (id) =>
    loadConnectionSetup(config, id, flowOwnerOf(db, id)),
  );
  const push = config.panel.port > 0 ? new WebPushSender(config.dataDir, log) : null;
  const pushWatcher = push ? new PushWatcher({ db, log, clock: systemClock, sender: push, live }) : null;
  pushWatcher?.start();
  const panel =
    config.panel.port > 0
      ? await startPanel({
          db,
          log,
          clock: systemClock,
          live,
          ...(push ? { push } : {}),
          https: config.panel.https,
          aiKeys,
          aiKeyVerifier: (key) => verifyAnthropicKey(key),
          aiTester: claudeAi,
          dataDir: config.dataDir,
          metaAds: new GraphMetaAdsClient(),
          fx: new HttpFxSource(),
          ...(config.metaLogin ? { metaLogin: new GraphMetaLogin(config.metaLogin) } : {}),
          ...(config.updateBranch ? { updater: new GitUpdater({ repoDir: process.cwd(), dataDir: config.dataDir, branch: config.updateBranch }) } : {}),
          host: config.panel.host,
          port: config.panel.port,
          metaWebhook: { hub: cloudHub, app: metaApp },
          cloudVerifier: (credentials) => verifyCloudCredentials(credentials, { graphVersion: config.meta.graphVersion }),
          cloudSubscriber: (credentials) => subscribeCloudApp(credentials, { graphVersion: config.meta.graphVersion }),
        })
      : null;
  if (panel) {
    log.info({ url: `http://${config.panel.host}:${config.panel.port}` }, 'panel web');
    if (countPanelUsers(db, 'active') === 0) {
      log.warn('el panel no tiene usuarios: crea el tuyo con npm run panel:usuario -- --usuario <usuario> --nombre "<Nombre>" --admin');
    }
  }

  const shutdown = async (signal: string): Promise<void> => {
    log.info({ signal }, 'deteniendo');
    pushWatcher?.stop();
    await panel?.close();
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
