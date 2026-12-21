import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Avisos de Meta recibidos en este proceso (solo en memoria: sirven para ver en el panel si el webhook funciona). */
export type WebhookStats = {
  /** Meta verificó la URL del webhook (GET con el token correcto). */
  verifiedAt: Date | null;
  /** Último aviso con firma válida. */
  lastDeliveryAt: Date | null;
  /** Avisos rechazados por firma inválida (¿App Secret distinto?). */
  rejected: number;
  lastRejectedAt: Date | null;
};

type FileBody = { app_secret?: string; verify_token?: string };

/**
 * Datos de la app de Meta para el webhook (una app para todo el servidor): el App Secret (para revisar
 * la firma de cada aviso) y el token de verificación (para que Meta acepte la URL). Se toman del .env
 * (`META_APP_SECRET`, `META_VERIFY_TOKEN`) o, si no están ahí, de `data/meta-app.json` (permisos 600),
 * que la administradora completa desde el panel sin tocar el servidor. Nunca van a la base ni a git.
 */
export class MetaAppConfig {
  readonly stats: WebhookStats = { verifiedAt: null, lastDeliveryAt: null, rejected: 0, lastRejectedAt: null };
  private file: FileBody;

  constructor(
    private readonly dataDir: string,
    private readonly env: { appSecret: string | null; verifyToken: string | null } = { appSecret: null, verifyToken: null },
  ) {
    this.file = readBody(this.path());
  }

  path(): string {
    return path.join(this.dataDir, 'meta-app.json');
  }

  appSecret(): string | null {
    return this.env.appSecret || this.file.app_secret || null;
  }

  verifyToken(): string | null {
    return this.env.verifyToken || this.file.verify_token || null;
  }

  /** Qué datos vienen del .env (esos no se cambian desde el panel). */
  fromEnv(): { appSecret: boolean; verifyToken: boolean } {
    return { appSecret: Boolean(this.env.appSecret), verifyToken: Boolean(this.env.verifyToken) };
  }

  /** Crea el token de verificación si no hay ninguno (al arrancar). */
  ensureVerifyToken(): string {
    const current = this.verifyToken();
    if (current) return current;
    return this.newVerifyToken();
  }

  /** Token de verificación nuevo (al azar). Luego hay que pegarlo de nuevo en Meta. */
  newVerifyToken(): string {
    const token = randomBytes(18).toString('base64url');
    this.write({ ...this.file, verify_token: token });
    return token;
  }

  saveAppSecret(secret: string): void {
    this.write({ ...this.file, app_secret: secret });
  }

  private write(body: FileBody): void {
    const file = this.path();
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    this.file = body;
  }
}

/** El App Secret de Meta: 32 caracteres hexadecimales. */
export function validAppSecret(s: string): boolean {
  return /^[0-9a-f]{32}$/i.test(s);
}

function readBody(file: string): FileBody {
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const o = parsed as Record<string, unknown>;
    return {
      ...(typeof o.app_secret === 'string' && o.app_secret ? { app_secret: o.app_secret } : {}),
      ...(typeof o.verify_token === 'string' && o.verify_token ? { verify_token: o.verify_token } : {}),
    };
  } catch {
    return {};
  }
}
