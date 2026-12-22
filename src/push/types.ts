/** Teléfono o navegador que recibe las notificaciones (lo da el navegador al activarlas). */
export type PushTarget = {
  endpoint: string;
  p256dh: string;
  auth: string;
  /** Quién envía, según el estándar (VAPID): la dirección del panel. */
  subject: string;
};

/** Lo que se muestra. Nunca lleva el texto de un mensaje. `tag`: una nueva con el mismo reemplaza a la anterior. */
export type PushMessage = { title: string; body: string; url: string; tag: string };

/**
 * - `ok`: entregada al servicio de notificaciones.
 * - `gone`: ese teléfono ya no las recibe (se borra).
 * - `rejected`: el servicio no la acepta; reintentar no sirve.
 * - `retry`: falla pasajera.
 */
export type PushResult = 'ok' | 'gone' | 'rejected' | 'retry';

export interface PushSender {
  /** Clave pública con la que el navegador se suscribe. */
  readonly publicKey: string;
  send(target: PushTarget, message: PushMessage): Promise<PushResult>;
}

/** Para tests y panel:demo: guarda lo enviado, no sale a internet. */
export class FakePushSender implements PushSender {
  // Clave pública de ejemplo (formato válido, sin clave privada).
  readonly publicKey = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
  readonly sent: { endpoint: string; message: PushMessage }[] = [];
  result: PushResult = 'ok';

  async send(target: PushTarget, message: PushMessage): Promise<PushResult> {
    this.sent.push({ endpoint: target.endpoint, message });
    return this.result;
  }
}
