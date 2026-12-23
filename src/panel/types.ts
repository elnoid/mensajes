import type { AiKeys, AiKeyVerifier } from '../ai/keys.js';
import type { FxSource } from '../ads/fx.js';
import type { MetaAdsClient, MetaLogin } from '../ads/types.js';
import type { PairingCode } from '../connections/manager.js';
import type { Clock } from '../core/clock.js';
import type { AiTester } from './ai-test.js';
import type { Logger } from '../core/logger.js';
import type { DB } from '../db/database.js';
import type { PanelSessionRow } from '../db/repos/panel-auth.js';
import type { PanelUserRow } from '../db/repos/panel-users.js';
import type { ApproveResult, StartFlowResult } from '../flows/engine.js';
import type { ConnectionSetup } from '../flows/loader.js';
import type { ManualMessage, ManualResult } from '../pipeline/manual.js';
import type { PushSender } from '../push/types.js';
import type { Updater } from '../updates/types.js';
import type { ReplyWindow } from '../pipeline/window.js';
import type { ConnectionStatus } from '../whatsapp/adapter.js';
import type { CloudCheck, CloudSubscribe } from '../whatsapp/cloud/cloud-adapter.js';
import type { CloudCredentials } from '../whatsapp/cloud/credentials.js';
import type { MetaWebhookOptions } from './routes/meta-webhook.js';

/**
 * Lo que el panel necesita del bot que corre en el mismo proceso. En los tests y en
 * `panel:demo` se implementa con el gestor de conexiones sobre el WhatsApp falso.
 */
export interface PanelLive {
  /** Estado en vivo; null si la conexión no está corriendo en este proceso. */
  status(connectionId: string): ConnectionStatus | null;
  /** Último QR pendiente de escanear (vive solo en memoria, nunca se guarda). */
  qr(connectionId: string): { qr: string; at: Date } | null;
  /** Código vigente para vincular sin escanear (solo en memoria). */
  pairing(connectionId: string): PairingCode | null;
  /** Pide un código para vincular ese teléfono; false si WhatsApp no lo dio. */
  requestPairing(connectionId: string, phone: string): Promise<boolean>;
  /** Configuración local validada (variables y carpeta de media) para revisar un flujo editado. */
  setup(connectionId: string): ConnectionSetup | undefined;
  /** El motor vuelve a leer la versión activa de sus flujos. */
  reloadFlows(connectionId: string): void;
  /** Enciende el número en este proceso (si ya corre, no hace nada). Un número nuevo muestra su QR. */
  start(connectionId: string): Promise<void>;
  /** Desvincula: cierra la sesión de WhatsApp, borra sus credenciales y lo detiene. */
  unlink(connectionId: string): Promise<void>;
  /** El número cambió de dueña: usa el banco, los archivos y los flujos de la cuenta nueva. */
  ownerChanged(connectionId: string): void;
  /** Ventana de 24 h de la clienta (null si el número no está corriendo en este proceso). */
  replyWindow(connectionId: string, contactId: number): ReplyWindow | null;
  /** Envía lo que la dueña escribió en el panel (solo con el número conectado). */
  sendManual(connectionId: string, contactId: number, msg: ManualMessage): Promise<ManualResult>;
  /** true si el número va por la API oficial de Meta (ventana de 24 h). */
  official(connectionId: string): boolean;
  /** Aprueba a mano un comprobante (mensaje `waMessageId`) y sigue con la secuencia de «pagó». */
  approveReceipt(connectionId: string, contactId: number, waMessageId: string, amount: number | null, by: string): Promise<ApproveResult>;
  /** Flujos encendidos en el número, para iniciar uno a mano (vacío si no está conectado). */
  startableFlows(connectionId: string): string[];
  /** Inicia un flujo a mano en un chat que no va en ninguno. */
  startFlow(connectionId: string, contactId: number, flowName: string, by: string): Promise<StartFlowResult>;
  /** Solo en panel:demo: simula que se escaneó el QR. */
  simulateScan?: (connectionId: string) => Promise<void>;
  /** Solo desarrollo: acelera la duración de las pausas, igual que #pausa. */
  timeScale?: number;
}

export type PanelOptions = {
  db: DB;
  log: Logger;
  clock: Clock;
  live: PanelLive;
  /** Producción (HTTPS detrás de Caddy): cookie Secure con prefijo __Host- y confianza en el proxy local. */
  https?: boolean;
  /** Carpeta de datos (para mostrar rutas de config.json y variables en los avisos del editor). */
  dataDir?: string;
  /** Claves de Anthropic: la de cada cuenta y si hay una del servidor. */
  aiKeys?: AiKeys;
  /** Revisa una clave con Anthropic antes de guardarla; sin esto no se ofrece «Clave de la IA». */
  aiKeyVerifier?: AiKeyVerifier;
  /** IA para «Probar la IA» (en el bot, Claude con la clave de la cuenta). */
  aiTester?: AiTester;
  /** Meta Ads (gasto en anuncios para el Resumen). Sin cliente, el panel no ofrece conectarlo. */
  metaAds?: MetaAdsClient;
  /** Valor del dólar (u otra moneda) para pasar a pesos el gasto de Meta Ads. */
  fx?: FxSource;
  /** «Conectar con Facebook» (app de Meta configurada en .env). Sin esto, solo se puede pegar un token. */
  metaLogin?: MetaLogin;
  /** Notificaciones en el teléfono; sin esto, el panel no las ofrece. */
  push?: PushSender;
  /** Actualizar el programa desde el MCP de administradores; sin esto, no se ofrece. */
  updater?: Updater;
  /** Muestra un aviso de "datos de demostración" en todas las páginas. */
  demo?: boolean;
  /** Webhook de la API oficial de WhatsApp (`/meta/webhook`); sin esto la ruta no existe. */
  metaWebhook?: MetaWebhookOptions;
  /** Revisa con Meta un número de la API oficial antes de guardarlo; sin esto no se ofrece la API en el panel. */
  cloudVerifier?: (credentials: CloudCredentials) => Promise<CloudCheck>;
  /** Suscribe la app de Meta a la cuenta de WhatsApp Business del número (para que lleguen los mensajes). */
  cloudSubscriber?: (credentials: CloudCredentials) => Promise<CloudSubscribe>;
};

declare module 'fastify' {
  interface FastifyRequest {
    user: PanelUserRow | null;
    session: PanelSessionRow | null;
  }
}
