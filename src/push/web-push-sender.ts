import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { generateVAPIDKeys, sendNotification, WebPushError } from 'web-push';
import { z } from 'zod';
import type { Logger } from '../core/logger.js';
import type { PushMessage, PushResult, PushSender, PushTarget } from './types.js';

const KeysSchema = z.object({ publicKey: z.string().min(80), privateKey: z.string().min(40) });

/** Una notificación que no se pudo entregar en 4 h ya no interesa. */
const TTL_S = 4 * 3600;

/**
 * Claves del servidor para notificar (`data/push.json`, permisos 600): se crean solas la primera vez. Si se
 * pierden, cada teléfono se vuelve a suscribir al abrir la app.
 */
export function loadPushKeys(dataDir: string): { publicKey: string; privateKey: string } {
  const file = path.join(dataDir, 'push.json');
  if (existsSync(file)) return KeysSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const keys = generateVAPIDKeys();
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return keys;
}

/** Envía por el servicio de notificaciones del navegador (Apple, Google, Mozilla o Microsoft), cifrado de punta a punta. */
export class WebPushSender implements PushSender {
  readonly publicKey: string;
  private readonly privateKey: string;

  constructor(dataDir: string, private readonly log: Logger) {
    const keys = loadPushKeys(dataDir);
    this.publicKey = keys.publicKey;
    this.privateKey = keys.privateKey;
  }

  async send(t: PushTarget, message: PushMessage): Promise<PushResult> {
    try {
      await sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, JSON.stringify(message), {
        vapidDetails: { subject: t.subject, publicKey: this.publicKey, privateKey: this.privateKey },
        TTL: TTL_S,
        timeout: 10_000,
        urgency: 'high',
      });
      return 'ok';
    } catch (err) {
      const status = err instanceof WebPushError ? err.statusCode : null;
      if (status === 404 || status === 410) return 'gone';
      // Sin el error completo: trae la dirección privada del teléfono.
      this.log.warn({ status, servicio: new URL(t.endpoint).host, motivo: (err as Error).message }, 'no se pudo enviar la notificación');
      return status !== null && status >= 400 && status < 500 && status !== 429 ? 'rejected' : 'retry';
    }
  }
}
