import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const EnvSchema = z.object({
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATA_DIR: z.string().min(1).default('./data'),
  FLOWS_DIR: z.string().min(1).default('./flows'),
  /** Solo desarrollo: divide las esperas largas (30 min → 30 s con 60). */
  DEV_ESCALA_TIEMPO: z.coerce.number().min(1).max(3600).default(1),
  /** Solo desarrollo: veredicto del lector de comprobantes sin IA. */
  DEV_COMPROBANTE: z.enum(['valido', 'dudoso']).default('dudoso'),
  /** Panel web: puerto (0 = sin panel) y dirección. Por defecto solo este computador (127.0.0.1). */
  PANEL_PUERTO: z.coerce.number().int().min(0).max(65535).default(3000),
  PANEL_HOST: z.string().min(1).default('127.0.0.1'),
  /** Producción detrás de Caddy (HTTPS): cookie Secure. */
  PANEL_HTTPS: z.enum(['0', '1', 'true', 'false']).default('0'),
  /** API oficial de WhatsApp (Cloud API): App Secret de la app de Meta (firma del webhook). */
  META_APP_SECRET: z.string().trim().optional(),
  /** Texto que se escribe en Meta al configurar el webhook (lo inventa la dueña). */
  META_VERIFY_TOKEN: z.string().trim().optional(),
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v24.0'),
});

export type Config = {
  logLevel: z.infer<typeof EnvSchema>['LOG_LEVEL'];
  dataDir: string;
  flowsDir: string;
  devTimeScale: number;
  devReceipt: 'valido' | 'dudoso';
  panel: { port: number; host: string; https: boolean };
  /** true si hay ANTHROPIC_API_KEY (el valor nunca se guarda ni se muestra). */
  anthropicApiKey: boolean;
  /** API oficial de WhatsApp (webhook). Los valores nunca se registran ni se muestran. */
  meta: { appSecret: string | null; verifyToken: string | null; graphVersion: string };
};

/** Identificador de conexión: minúsculas, dígitos, guion y guion bajo (se usa en rutas de disco). */
export const ConnectionIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, 'connection_id inválido: usa a-z, 0-9, "-" o "_" (máx. 32)');

export function loadConfig(env: NodeJS.ProcessEnv = process.env, envFile = '.env'): Config {
  if (env === process.env && existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  const parsed = EnvSchema.parse(env);
  return {
    logLevel: parsed.LOG_LEVEL,
    dataDir: path.resolve(parsed.DATA_DIR),
    flowsDir: path.resolve(parsed.FLOWS_DIR),
    devTimeScale: parsed.DEV_ESCALA_TIEMPO,
    devReceipt: parsed.DEV_COMPROBANTE,
    panel: {
      port: parsed.PANEL_PUERTO,
      host: parsed.PANEL_HOST,
      https: parsed.PANEL_HTTPS === '1' || parsed.PANEL_HTTPS === 'true',
    },
    anthropicApiKey: Boolean(env.ANTHROPIC_API_KEY?.trim()),
    meta: {
      appSecret: parsed.META_APP_SECRET || null,
      verifyToken: parsed.META_VERIFY_TOKEN || null,
      graphVersion: parsed.META_GRAPH_VERSION,
    },
  };
}

/** Carpeta de credenciales de sesión de una conexión. Nunca se expone fuera del servidor. */
export function authStateDir(config: Config, connectionId: string): string {
  return path.join(config.dataDir, 'auth_state', ConnectionIdSchema.parse(connectionId));
}
